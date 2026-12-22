import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Compass,
  Search,
  X
} from 'lucide-react';
import type { ChapterMeta } from '../types';

type ChapterFilter = 'all' | 'unread' | 'read';

const DRAWER_CHAPTERS_PER_PAGE = 100;

interface ChaptersDrawerProps {
  open: boolean;
  chapters: ChapterMeta[];
  currentChapterIndex: number;
  readChapters: number[];
  onClose: () => void;
  onSelectChapter: (index: number) => void;
  onToggleChapterRead: (index: number, nextRead: boolean) => void;
  onMarkPreviousRead: (upToIndex: number) => void;
}

export function ChaptersDrawer({
  open,
  chapters,
  currentChapterIndex,
  readChapters,
  onClose,
  onSelectChapter,
  onToggleChapterRead,
  onMarkPreviousRead
}: ChaptersDrawerProps) {
  const [filter, setFilter] = useState<ChapterFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [pageIndex, setPageIndex] = useState<number>(() =>
    Math.floor(Math.max(0, currentChapterIndex) / DRAWER_CHAPTERS_PER_PAGE)
  );
  const [searchVisibleLimit, setSearchVisibleLimit] = useState<number>(DRAWER_CHAPTERS_PER_PAGE);
  const activeItemRef = useRef<HTMLLIElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const readSet = useMemo(() => new Set(readChapters), [readChapters]);
  const readCount = readSet.size;
  const totalCount = chapters.length;
  const readPct = totalCount > 0 ? Math.round((readCount / totalCount) * 100) : 0;

  const hasUnreadPrevious = useMemo(() => {
    for (let i = 0; i < currentChapterIndex; i++) {
      if (!readSet.has(i)) return true;
    }
    return false;
  }, [currentChapterIndex, readSet]);

  const filteredChapters = useMemo(() => {
    if (!open) return [] as ChapterMeta[];
    const base =
      filter === 'read'
        ? chapters.filter((ch) => readSet.has(ch.index))
        : filter === 'unread'
        ? chapters.filter((ch) => !readSet.has(ch.index))
        : chapters;

    const trimmed = searchQuery.trim().toLocaleLowerCase('tr');
    if (!trimmed) return base;
    const numericQuery = trimmed.replace(/^#/, '');
    return base.filter((ch) => {
      const displayNo = String(ch.index + 1);
      const titleLower = (ch.title || '').toLocaleLowerCase('tr');
      return displayNo.includes(numericQuery) || titleLower.includes(trimmed);
    });
  }, [chapters, filter, open, readSet, searchQuery]);

  const isSearchActive = searchQuery.trim().length > 0;
  const totalPages = Math.max(1, Math.ceil(filteredChapters.length / DRAWER_CHAPTERS_PER_PAGE));
  const safePageIndex = Math.max(0, Math.min(pageIndex, totalPages - 1));

  const activePosInFiltered = useMemo(() => {
    if (!open) return -1;
    return filteredChapters.findIndex((ch) => ch.index === currentChapterIndex);
  }, [currentChapterIndex, filteredChapters, open]);

  const activePageInFiltered =
    activePosInFiltered >= 0
      ? Math.floor(activePosInFiltered / DRAWER_CHAPTERS_PER_PAGE)
      : -1;

  const visibleChapters = useMemo(() => {
    if (!open) return [] as ChapterMeta[];
    if (isSearchActive) {
      return filteredChapters.slice(0, searchVisibleLimit);
    }
    const start = safePageIndex * DRAWER_CHAPTERS_PER_PAGE;
    return filteredChapters.slice(start, start + DRAWER_CHAPTERS_PER_PAGE);
  }, [filteredChapters, isSearchActive, open, safePageIndex, searchVisibleLimit]);

  useEffect(() => {
    setSearchVisibleLimit(DRAWER_CHAPTERS_PER_PAGE);
  }, [searchQuery, filter]);

  useEffect(() => {
    if (!open) return;
    if (!isSearchActive && activePosInFiltered >= 0) {
      setPageIndex(Math.floor(activePosInFiltered / DRAWER_CHAPTERS_PER_PAGE));
    } else if (!isSearchActive) {
      setPageIndex(0);
    }
    const timer = window.setTimeout(() => {
      activeItemRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 90);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleChangePage = (nextPage: number) => {
    const clamped = Math.max(0, Math.min(totalPages - 1, nextPage));
    setPageIndex(clamped);
    listRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  };

  // Passive swipe-right-to-close gesture on the drawer
  useEffect(() => {
    const el = asideRef.current;
    if (!el || !open) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        swipeStartRef.current = null;
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && target.closest('input, textarea, select')) {
        swipeStartRef.current = null;
        return;
      }
      const t = e.touches[0];
      swipeStartRef.current = { x: t.clientX, y: t.clientY };
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const start = swipeStartRef.current;
      swipeStartRef.current = null;
      if (!start || e.changedTouches.length === 0) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (dx >= 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        onClose();
      }
    };

    const handleTouchCancel = () => {
      swipeStartRef.current = null;
    };

    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchend', handleTouchEnd, { passive: true });
    el.addEventListener('touchcancel', handleTouchCancel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchend', handleTouchEnd);
      el.removeEventListener('touchcancel', handleTouchCancel);
    };
  }, [onClose, open]);

  return (
    <div
      className={`fixed inset-0 z-50 transition-opacity duration-250 ${
        open ? 'opacity-100 pointer-events-auto bg-black/70 backdrop-blur-xs' : 'opacity-0 pointer-events-none bg-black/0'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-title"
      aria-hidden={!open}
      inert={!open}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={asideRef}
        className={`fixed top-0 bottom-0 right-0 w-[86%] max-w-[380px] bg-[#12101E]/96 cream:bg-[#FBF7F0]/98 neon-green:bg-[#0B120F]/98 backdrop-blur-xl border-l border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 flex flex-col shadow-2xl pt-[var(--safe-top)] pb-[var(--safe-bottom)] transition-transform duration-250 ease-out ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* Header */}
        <div className="h-14 px-4 flex items-center justify-between border-b border-[#2A2442] shrink-0">
          <div className="flex items-center gap-2.5">
            <h2 id="drawer-title" className="font-brand-gothic text-base font-bold text-[#E2E8F0]">
              Bölümler
            </h2>
            <span className="text-xs text-[#94A3B8] tabular-nums">
              {readCount}/{totalCount} okundu
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Çekmeceyi kapat"
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Progress & Filter Controls */}
        <div className="px-4 py-3 border-b border-[#2A2442] space-y-2.5 shrink-0 bg-[#0D0B16]/85">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] tabular-nums">
              <span>Okuma İlerlemesi</span>
              <span className="text-[#C4B5FD] font-semibold">%{readPct}</span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[#09080E] border border-[#2A2442]/60 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] rounded-full shadow-[0_0_10px_rgba(168,85,247,0.6)] transition-all duration-300"
                style={{ width: `${readPct}%` }}
              />
            </div>
          </div>

          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-[#64748B] cream:text-[#8C7F73] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Bölüm no veya başlık ara..."
              aria-label="Bölüm listesinde ara"
              className="w-full min-h-[36px] bg-[#09080E] cream:bg-[#FFFFFF] text-[#E2E8F0] cream:text-[#241E1A] placeholder:text-[#64748B] cream:placeholder:text-[#8C7F73] border border-[#2A2442] cream:border-[#E2D8C8] focus:border-[#8B5CF6] rounded-lg pl-8 pr-8 py-1.5 text-xs outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Bölüm aramasını temizle"
                className="w-7 h-7 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] absolute right-1 top-1/2 -translate-y-1/2 transition-colors"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            className="grid grid-cols-3 gap-1 p-1 bg-[#09080E] border border-[#2A2442]/80 rounded-xl"
            role="tablist"
            aria-label="Bölüm filtresi"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'all'}
              onClick={() => {
                setFilter('all');
                setPageIndex(Math.floor(Math.max(0, currentChapterIndex) / DRAWER_CHAPTERS_PER_PAGE));
              }}
              className={`min-h-[36px] px-2 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                filter === 'all'
                  ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/45 text-[#E2E8F0]'
                  : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              Tümü ({totalCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'unread'}
              onClick={() => {
                setFilter('unread');
                setPageIndex(0);
              }}
              className={`min-h-[36px] px-2 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                filter === 'unread'
                  ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/45 text-[#E2E8F0]'
                  : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              Okunmamış ({Math.max(0, totalCount - readCount)})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'read'}
              onClick={() => {
                setFilter('read');
                setPageIndex(0);
              }}
              className={`min-h-[36px] px-2 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                filter === 'read'
                  ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                  : 'border border-transparent text-[#94A3B8] hover:text-emerald-300'
              }`}
            >
              Okunan ({readCount})
            </button>
          </div>

          {open && !isSearchActive && totalPages > 1 && (
            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                disabled={safePageIndex <= 0}
                onClick={() => handleChangePage(safePageIndex - 1)}
                aria-label="Önceki bölüm sayfası"
                className="min-h-[32px] px-2 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] disabled:opacity-35 border border-[#2A2442] text-[11px] font-semibold text-[#E2E8F0] inline-flex items-center gap-0.5 shrink-0"
              >
                <ChevronLeft className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                <span>Önceki</span>
              </button>

              <select
                aria-label="Bölüm aralığı seçin"
                value={safePageIndex}
                onChange={(e) => handleChangePage(Number(e.target.value))}
                className="min-h-[32px] flex-1 min-w-0 px-2 rounded-lg bg-[#09080E] border border-[#2A2442] text-[11px] font-semibold text-[#E2E8F0] text-center tabular-nums outline-none"
              >
                {Array.from({ length: totalPages }, (_, idx) => {
                  const firstCh = filteredChapters[idx * DRAWER_CHAPTERS_PER_PAGE];
                  const lastCh =
                    filteredChapters[
                      Math.min(filteredChapters.length - 1, (idx + 1) * DRAWER_CHAPTERS_PER_PAGE - 1)
                    ];
                  const fromNo = firstCh ? firstCh.index + 1 : idx * DRAWER_CHAPTERS_PER_PAGE + 1;
                  const toNo = lastCh
                    ? lastCh.index + 1
                    : Math.min(filteredChapters.length, (idx + 1) * DRAWER_CHAPTERS_PER_PAGE);
                  return (
                    <option key={idx} value={idx}>
                      {fromNo}–{toNo}
                      {idx === activePageInFiltered ? ' ★' : ''}
                    </option>
                  );
                })}
              </select>

              <button
                type="button"
                disabled={safePageIndex >= totalPages - 1}
                onClick={() => handleChangePage(safePageIndex + 1)}
                aria-label="Sonraki bölüm sayfası"
                className="min-h-[32px] px-2 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] disabled:opacity-35 border border-[#2A2442] text-[11px] font-semibold text-[#E2E8F0] inline-flex items-center gap-0.5 shrink-0"
              >
                <span>Sonraki</span>
                <ChevronRight className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
            <span className="inline-flex items-center gap-1.5 text-[#C4B5FD]">
              <BookOpen className="w-3 h-3" aria-hidden="true" />
              Okunuyor
            </span>
            <span className="inline-flex items-center gap-1.5 text-emerald-400">
              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
              Okundu
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
              <Circle className="w-3 h-3" aria-hidden="true" />
              Okunmamış
            </span>
          </div>
        </div>

        {/* Chapters List (Capped to 100 rows per page for 10,000+ chapter speed; unmounted while closed) */}
        <ul ref={listRef} className="flex-1 overflow-y-auto p-2 space-y-1">
          {!open ? null : visibleChapters.length === 0 ? (
            <li className="py-12 px-4 text-center text-sm text-[#94A3B8]">
              {isSearchActive
                ? `"${searchQuery.trim()}" ile eşleşen bölüm bulunamadı.`
                : filter === 'read'
                ? 'Henüz okundu olarak işaretlenmiş bölüm yok.'
                : 'Tüm bölümler okunmuş görünüyor.'}
            </li>
          ) : (
            <>
              {visibleChapters.map((ch) => {
                const isCurrent = ch.index === currentChapterIndex;
                const isRead = readSet.has(ch.index);
                const isTranslated =
                  ch.status === 'translated' ||
                  ch.translationStatus === 'translated' ||
                  Boolean(ch.isTranslated);

                let rowClasses =
                  'bg-transparent hover:bg-[#1A172B]/80 border-transparent text-[#CBD5E1]';
                let indexClasses = 'text-[#64748B]';

                if (isCurrent) {
                  rowClasses =
                    'bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/25 border-[#8B5CF6]/55 text-[#E2E8F0] font-semibold shadow-[0_0_14px_rgba(139,92,246,0.2)]';
                  indexClasses = 'text-[#C4B5FD] font-semibold';
                } else if (isRead) {
                  rowClasses =
                    'bg-emerald-500/10 hover:bg-emerald-500/16 border-emerald-500/20 text-emerald-300 font-medium';
                  indexClasses = 'text-emerald-400 font-semibold';
                }

                return (
                  <li
                    key={ch.index}
                    ref={isCurrent ? activeItemRef : undefined}
                    className={`rounded-xl border transition-colors flex items-center gap-1 min-h-[48px] ${rowClasses}`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        if (!isCurrent) {
                          onSelectChapter(ch.index);
                        }
                      }}
                      className="flex-1 min-w-0 min-h-[48px] px-3 py-2.5 flex items-center gap-2.5 text-left"
                    >
                      <span className={`text-xs min-w-[28px] tabular-nums ${indexClasses}`}>
                        {ch.index + 1}
                      </span>

                      <span className="flex-1 truncate text-sm">{ch.title}</span>

                      <span className="inline-flex items-center gap-1.5 shrink-0">
                        {isTranslated && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/12 border border-emerald-500/35 text-[10px] font-semibold text-emerald-300">
                            TR
                          </span>
                        )}
                        {isCurrent && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#C4B5FD]">
                            <BookOpen className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                            <span>Okunuyor</span>
                          </span>
                        )}
                        {!isCurrent && isRead && (
                          <span className="text-[11px] font-medium text-emerald-400/90">
                            Okundu
                          </span>
                        )}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleChapterRead(ch.index, !isRead);
                      }}
                      title={isRead ? 'Okunmadı olarak işaretle' : 'Okundu olarak işaretle'}
                      aria-label={
                        isRead
                          ? `${ch.title} bölümünü okunmadı olarak işaretle`
                          : `${ch.title} bölümünü okundu olarak işaretle`
                      }
                      className={`min-h-[44px] min-w-[44px] mr-0.5 rounded-lg flex items-center justify-center transition-colors shrink-0 ${
                        isRead
                          ? 'text-emerald-400 hover:bg-emerald-500/20'
                          : 'text-[#64748B] hover:text-emerald-400 hover:bg-[#1A172B]'
                      }`}
                    >
                      {isRead ? (
                        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Circle className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </li>
                );
              })}

              {isSearchActive && filteredChapters.length > visibleChapters.length && (
                <li className="pt-2 pb-1 text-center">
                  <button
                    type="button"
                    onClick={() =>
                      setSearchVisibleLimit((prev) => prev + DRAWER_CHAPTERS_PER_PAGE)
                    }
                    className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 border border-[#8B5CF6]/45 text-xs font-semibold text-[#E2E8F0] tabular-nums"
                  >
                    Daha fazla göster (+{DRAWER_CHAPTERS_PER_PAGE} · Kalan{' '}
                    {(filteredChapters.length - visibleChapters.length).toLocaleString('tr-TR')})
                  </button>
                </li>
              )}
            </>
          )}
        </ul>

        {/* Footer Quick Actions */}
        <div className="px-3 py-2.5 border-t border-[#2A2442] bg-[#0D0B16]/90 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setFilter('all');
              setSearchQuery('');
              const targetIdx = chapters.findIndex((c) => c.index === currentChapterIndex);
              if (targetIdx >= 0) {
                setPageIndex(Math.floor(targetIdx / DRAWER_CHAPTERS_PER_PAGE));
              }
              window.setTimeout(() => {
                activeItemRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }, 45);
            }}
            className="min-h-[40px] flex-1 px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <Compass className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
            <span>Aktif Bölüme Git</span>
          </button>

          {hasUnreadPrevious && (
            <button
              type="button"
              onClick={() => onMarkPreviousRead(currentChapterIndex - 1)}
              className="min-h-[40px] flex-1 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/25 text-xs font-medium text-emerald-300 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Öncekileri Okundu Yap</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
