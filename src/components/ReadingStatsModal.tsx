import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Calendar,
  Clock,
  Flame,
  Headphones,
  Library,
  RotateCcw,
  X
} from 'lucide-react';
import {
  formatDurationTr,
  formatTurkishDateLabel,
  getStatsSummary,
  resetReadingStats,
  subscribeReadingStats,
  type HeatmapDayCell
} from '../services/readingStats';
import type { Book } from '../types';
import { useAppTheme, type AppTheme } from '../utils/theme';

interface ReadingStatsModalProps {
  open: boolean;
  books: Book[];
  onClose: () => void;
  onShowToast?: (message: string, isError?: boolean) => void;
}

const DAY_LABELS: Array<{ idx: number; label: string }> = [
  { idx: 0, label: 'Pzt' },
  { idx: 2, label: 'Çar' },
  { idx: 4, label: 'Cum' },
  { idx: 6, label: 'Paz' }
];

const HEATMAP_PALETTES: Record<AppTheme, [string, string, string, string, string]> = {
  oblivion: ['#1B172F', '#4C1D95', '#6D28D9', '#8B5CF6', '#C084FC'],
  oled: ['#14121F', '#4C1D95', '#6D28D9', '#8B5CF6', '#C084FC'],
  cream: ['#E6DEC9', '#DDD6FE', '#C4B5FD', '#8B5CF6', '#6D28D9'],
  'neon-green': ['#13201A', '#0A462B', '#0F7A46', '#00C864', '#00E676']
};

export function ReadingStatsModal({
  open,
  books,
  onClose,
  onShowToast
}: ReadingStatsModalProps) {
  const [theme] = useAppTheme();
  const [statsTick, setStatsTick] = useState(0);
  const [selectedDay, setSelectedDay] = useState<HeatmapDayCell | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const heatmapScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setConfirmReset(false);
      return;
    }
    setStatsTick((t) => t + 1);
    const unsub = subscribeReadingStats(() => {
      setStatsTick((t) => t + 1);
    });
    return unsub;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const summary = useMemo(() => {
    void statsTick;
    return getStatsSummary(16);
  }, [statsTick]);

  // Select today's cell by default when opening
  useEffect(() => {
    if (!open) return;
    let todayCell: HeatmapDayCell | null = null;
    for (const col of summary.weeks) {
      for (const cell of col) {
        if (cell.date === summary.todayKey) {
          todayCell = cell;
          break;
        }
      }
      if (todayCell) break;
    }
    setSelectedDay((prev) => {
      if (prev) {
        for (const col of summary.weeks) {
          const match = col.find((c) => c.date === prev.date);
          if (match) return match;
        }
      }
      return todayCell;
    });
  }, [open, summary]);

  // Scroll heatmap to the latest (rightmost) weeks automatically on open
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      const el = heatmapScrollRef.current;
      if (el) {
        el.scrollLeft = el.scrollWidth;
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  const libraryOverview = useMemo(() => {
    let readingCount = 0;
    let pausedCount = 0;
    let completedCount = 0;
    let totalReadChapters = 0;

    for (const book of books) {
      const shelf = book.shelfStatus || 'reading';
      if (shelf === 'completed') completedCount++;
      else if (shelf === 'awaiting_update') pausedCount++;
      else readingCount++;

      const readLen = Array.isArray(book.readChapters) ? book.readChapters.length : 0;
      const inferredCurrent =
        readLen === 0 && (book.currentChapterIndex || 0) > 0
          ? book.currentChapterIndex
          : readLen;
      totalReadChapters += Math.max(readLen, inferredCurrent);
    }

    return {
      totalBooks: books.length,
      readingCount,
      pausedCount,
      completedCount,
      totalReadChapters
    };
  }, [books]);

  if (!open) return null;

  const palette = HEATMAP_PALETTES[theme] || HEATMAP_PALETTES.oblivion;
  const monthLabelByWeek = new Map<number, string>();
  for (const m of summary.monthLabels) {
    monthLabelByWeek.set(m.weekIndex, m.label);
  }

  const handleConfirmReset = () => {
    resetReadingStats();
    setConfirmReset(false);
    onShowToast?.('Okuma istatistikleri sıfırlandı.');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reading-stats-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-xl max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-[#12101E] cream:bg-[#FBF7F0] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 shadow-[0_20px_60px_rgba(0,0,0,0.65)] overflow-hidden pb-[var(--safe-bottom)]">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 bg-[#0D0B16]/90 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#8B5CF6]/18 cream:bg-[#7C3AED]/12 neon-green:bg-[#00E676]/15 border border-[#8B5CF6]/35 cream:border-[#7C3AED]/30 neon-green:border-[#00E676]/35 flex items-center justify-center shrink-0">
              <BarChart3
                className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]"
                aria-hidden="true"
              />
            </div>
            <div className="min-w-0">
              <h2
                id="reading-stats-title"
                className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate"
              >
                Okuma İstatistikleri
              </h2>
              <p className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] truncate">
                Günlük aktivite, seri ve dinleme özeti
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="min-h-[40px] min-w-[40px] rounded-full flex items-center justify-center text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] hover:text-[#E2E8F0] cream:hover:text-[#241E1A] neon-green:hover:text-[#E8F3EC] hover:bg-[#1A172B] cream:hover:bg-[#E7DEC9] neon-green:hover:bg-[#13201A] transition-colors shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {/* 2x2 Summary Cards */}
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
            {/* Current Streak */}
            <div className="rounded-2xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 p-3.5 space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  Güncel Seri
                </span>
                <Flame
                  className="w-4 h-4 text-amber-400 cream:text-amber-600 neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
              </div>
              <div className="text-xl sm:text-2xl font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
                {summary.currentStreak} Gün
              </div>
              <div className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] tabular-nums">
                En uzun: {summary.longestStreak} gün
              </div>
            </div>

            {/* This Week */}
            <div className="rounded-2xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 p-3.5 space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  Bu Hafta
                </span>
                <BookOpen
                  className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#2DD4BF] shrink-0"
                  aria-hidden="true"
                />
              </div>
              <div className="text-xl sm:text-2xl font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
                {summary.thisWeek.chaptersRead} Bölüm
              </div>
              <div className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] tabular-nums">
                Bugün: {summary.today.chaptersRead} bölüm
              </div>
            </div>

            {/* Reading Time */}
            <div className="rounded-2xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 p-3.5 space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  Okuma Süresi
                </span>
                <Clock
                  className="w-4 h-4 text-[#C4B5FD] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
              </div>
              <div className="text-xl sm:text-2xl font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
                {formatDurationTr(summary.totals.readingSeconds)}
              </div>
              <div className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] tabular-nums">
                Bu hafta: {formatDurationTr(summary.thisWeek.readingSeconds)}
              </div>
            </div>

            {/* Listening Time (TTS) */}
            <div className="rounded-2xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 p-3.5 space-y-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  Dinleme Süresi
                </span>
                <Headphones
                  className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#2DD4BF] shrink-0"
                  aria-hidden="true"
                />
              </div>
              <div className="text-xl sm:text-2xl font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
                {formatDurationTr(summary.totals.listeningSeconds)}
              </div>
              <div className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] tabular-nums">
                Bu hafta: {formatDurationTr(summary.thisWeek.listeningSeconds)}
              </div>
            </div>
          </div>

          {/* Activity Heatmap Calendar */}
          <div className="rounded-2xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 p-3.5 sm:p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                <Calendar
                  className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
                <span>Aktivite Takvimi</span>
                <span className="text-[11px] font-normal text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  (Son 16 Hafta)
                </span>
              </div>

              <div className="flex items-center gap-1 text-[10px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                <span>Az</span>
                {palette.map((color, idx) => (
                  <span
                    key={idx}
                    className="w-2.5 h-2.5 rounded-[3px] inline-block"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                ))}
                <span>Çok</span>
              </div>
            </div>

            <div className="flex items-start gap-2">
              {/* Day of week labels */}
              <div className="grid grid-rows-7 gap-1 pt-5 shrink-0 select-none">
                {Array.from({ length: 7 }, (_, rowIdx) => {
                  const found = DAY_LABELS.find((d) => d.idx === rowIdx);
                  return (
                    <div
                      key={rowIdx}
                      className="h-3.5 sm:h-4 flex items-center text-[10px] leading-none text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] pr-0.5"
                    >
                      {found ? found.label : ''}
                    </div>
                  );
                })}
              </div>

              {/* Scrollable Weekly Columns */}
              <div
                ref={heatmapScrollRef}
                data-swipe-ignore="true"
                className="flex-1 overflow-x-auto pb-1"
              >
                <div className="inline-flex flex-col gap-1 min-w-max">
                  {/* Month Labels Row */}
                  <div className="flex items-center gap-1 h-4">
                    {summary.weeks.map((_col, wIdx) => (
                      <div
                        key={wIdx}
                        className="w-3.5 sm:w-4 text-[10px] leading-none text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] whitespace-nowrap overflow-visible"
                      >
                        {monthLabelByWeek.get(wIdx) || ''}
                      </div>
                    ))}
                  </div>

                  {/* 7x16 Grid */}
                  <div className="flex items-start gap-1">
                    {summary.weeks.map((weekCol, wIdx) => (
                      <div key={wIdx} className="grid grid-rows-7 gap-1">
                        {weekCol.map((cell) => {
                          const isSelected = selectedDay?.date === cell.date;
                          const isToday = cell.date === summary.todayKey;
                          if (cell.isFuture) {
                            return (
                              <span
                                key={cell.date}
                                className="w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-[4px] opacity-20"
                                style={{ backgroundColor: palette[0] }}
                                aria-hidden="true"
                              />
                            );
                          }
                          return (
                            <button
                              key={cell.date}
                              type="button"
                              onClick={() => setSelectedDay(cell)}
                              aria-label={`${formatTurkishDateLabel(cell.date)}: ${cell.chaptersRead} bölüm`}
                              className={`w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-[4px] transition-transform focus:outline-none ${
                                isSelected
                                  ? 'ring-2 ring-offset-1 ring-[#E2E8F0] ring-offset-[#0D0B16] cream:ring-[#241E1A] cream:ring-offset-[#F3EDE2] neon-green:ring-[#E8F3EC] neon-green:ring-offset-[#0A110E] scale-110 z-10'
                                  : isToday
                                  ? 'ring-1 ring-[#A855F7] cream:ring-[#7C3AED] neon-green:ring-[#00E676]'
                                  : 'hover:scale-110'
                              }`}
                              style={{ backgroundColor: palette[cell.level] }}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Selected Day Info Strip */}
            {selectedDay && (
              <div className="rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                  {formatTurkishDateLabel(selectedDay.date)}
                  {selectedDay.date === summary.todayKey ? ' (Bugün)' : ''}
                </span>
                <span className="text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#CCE0D4] tabular-nums">
                  {selectedDay.chaptersRead > 0 ||
                  selectedDay.readingSeconds >= 30 ||
                  selectedDay.listeningSeconds >= 30
                    ? `${selectedDay.chaptersRead} bölüm · ${formatDurationTr(
                        selectedDay.readingSeconds
                      )} okuma · ${formatDurationTr(selectedDay.listeningSeconds)} dinleme`
                    : 'Kayıtlı aktivite yok'}
                </span>
              </div>
            )}
          </div>

          {/* Library Breakdown Card (Always populated from existing books) */}
          <div className="rounded-2xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 p-3.5 sm:p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                <Library
                  className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                  aria-hidden="true"
                />
                <span>Kütüphane Dağılımı</span>
              </div>
              <span className="text-[11px] font-medium text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] tabular-nums">
                {libraryOverview.totalBooks} kitap
              </span>
            </div>

            <div className="rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/18 px-3 py-2 text-xs text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#CCE0D4] tabular-nums">
              Kütüphane Toplamı:{' '}
              <strong className="text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                {libraryOverview.totalReadChapters} bölüm okundu
              </strong>{' '}
              ·{' '}
              <strong className="text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                {libraryOverview.completedCount} kitap bitti
              </strong>
            </div>

            {/* Stacked distribution bar */}
            {libraryOverview.totalBooks > 0 && (
              <div className="h-2.5 w-full rounded-full overflow-hidden bg-[#1B172F] cream:bg-[#E6DEC9] neon-green:bg-[#13201A] flex">
                {libraryOverview.readingCount > 0 && (
                  <div
                    className="h-full bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]"
                    style={{
                      width: `${(libraryOverview.readingCount / libraryOverview.totalBooks) * 100}%`
                    }}
                  />
                )}
                {libraryOverview.pausedCount > 0 && (
                  <div
                    className="h-full bg-amber-400 cream:bg-amber-500 neon-green:bg-amber-400"
                    style={{
                      width: `${(libraryOverview.pausedCount / libraryOverview.totalBooks) * 100}%`
                    }}
                  />
                )}
                {libraryOverview.completedCount > 0 && (
                  <div
                    className="h-full bg-emerald-400 cream:bg-emerald-600 neon-green:bg-[#2DD4BF]"
                    style={{
                      width: `${(libraryOverview.completedCount / libraryOverview.totalBooks) * 100}%`
                    }}
                  />
                )}
              </div>
            )}

            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/18 px-2.5 py-2 text-center">
                <div className="text-base font-bold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] tabular-nums">
                  {libraryOverview.readingCount}
                </div>
                <div className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  Okunuyor
                </div>
              </div>
              <div className="rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/18 px-2.5 py-2 text-center">
                <div className="text-base font-bold text-amber-300 cream:text-amber-700 neon-green:text-amber-300 tabular-nums">
                  {libraryOverview.pausedCount}
                </div>
                <div className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  Askıda
                </div>
              </div>
              <div className="rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/18 px-2.5 py-2 text-center">
                <div className="text-base font-bold text-emerald-300 cream:text-emerald-700 neon-green:text-[#2DD4BF] tabular-nums">
                  {libraryOverview.completedCount}
                </div>
                <div className="text-[11px] text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696]">
                  Bitti
                </div>
              </div>
            </div>
          </div>

          {/* Optional confirmed reset */}
          <div className="pt-1 flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#64748B] cream:text-[#8C7F73] neon-green:text-[#6B8878]">
              Veriler yalnızca bu cihazda çevrimdışı saklanır.
            </span>

            {!confirmReset ? (
              <button
                type="button"
                onClick={() => setConfirmReset(true)}
                className="text-xs font-medium text-[#94A3B8] cream:text-[#6B5E53] neon-green:text-[#8AA696] hover:text-red-400 cream:hover:text-red-700 neon-green:hover:text-red-400 inline-flex items-center gap-1 transition-colors shrink-0"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>İstatistikleri Sıfırla</span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="px-2.5 py-1 rounded-lg bg-[#1A172B] cream:bg-[#E7DEC9] neon-green:bg-[#13201A] text-[11px] font-medium text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#CCE0D4]"
                >
                  Vazgeç
                </button>
                <button
                  type="button"
                  onClick={handleConfirmReset}
                  className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-500 text-[11px] font-semibold text-white"
                >
                  Onayla
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
