import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, CheckCircle2, Circle, Compass, X } from 'lucide-react';
import type { ChapterMeta } from '../types';

type ChapterFilter = 'all' | 'unread' | 'read';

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
  const activeItemRef = useRef<HTMLLIElement>(null);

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
    if (filter === 'read') {
      return chapters.filter((ch) => readSet.has(ch.index));
    }
    if (filter === 'unread') {
      return chapters.filter((ch) => !readSet.has(ch.index));
    }
    return chapters;
  }, [chapters, filter, readSet]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      activeItemRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open]);

  return (
    <div
      className={`fixed inset-0 z-50 transition-opacity duration-200 ${
        open ? 'opacity-100 pointer-events-auto bg-black/70 backdrop-blur-xs' : 'opacity-0 pointer-events-none bg-black/0'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className={`fixed top-0 bottom-0 right-0 w-[88%] max-w-[390px] bg-[#12101E]/95 backdrop-blur-xl border-l border-[#2A2442] flex flex-col shadow-2xl pt-[var(--safe-top)] pb-[var(--safe-bottom)] transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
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
        <div className="px-4 py-3 border-b border-[#2A2442] space-y-3 shrink-0 bg-[#0D0B16]/85">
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

          <div
            className="grid grid-cols-3 gap-1 p-1 bg-[#09080E] border border-[#2A2442]/80 rounded-xl"
            role="tablist"
            aria-label="Bölüm filtresi"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'all'}
              onClick={() => setFilter('all')}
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
              onClick={() => setFilter('unread')}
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
              onClick={() => setFilter('read')}
              className={`min-h-[36px] px-2 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                filter === 'read'
                  ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                  : 'border border-transparent text-[#94A3B8] hover:text-emerald-300'
              }`}
            >
              Okunan ({readCount})
            </button>
          </div>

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

        {/* Chapters List */}
        <ul className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredChapters.length === 0 ? (
            <li className="py-12 px-4 text-center text-sm text-[#94A3B8]">
              {filter === 'read'
                ? 'Henüz okundu olarak işaretlenmiş bölüm yok.'
                : 'Tüm bölümler okunmuş görünüyor.'}
            </li>
          ) : (
            filteredChapters.map((ch) => {
              const isCurrent = ch.index === currentChapterIndex;
              const isRead = readSet.has(ch.index);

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
                    className="flex-1 min-w-0 min-h-[48px] px-3 py-2.5 flex items-center gap-3 text-left"
                  >
                    <span className={`text-xs min-w-[28px] tabular-nums ${indexClasses}`}>
                      {ch.index + 1}
                    </span>

                    <span className="flex-1 truncate text-sm">{ch.title}</span>

                    {isCurrent && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#C4B5FD] shrink-0">
                        <BookOpen className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                        <span>Okunuyor</span>
                      </span>
                    )}
                    {!isCurrent && isRead && (
                      <span className="text-[11px] font-medium text-emerald-400/90 shrink-0">
                        Okundu
                      </span>
                    )}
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
            })
          )}
        </ul>

        {/* Footer Quick Actions */}
        <div className="px-3 py-2.5 border-t border-[#2A2442] bg-[#0D0B16]/90 flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setFilter('all');
              window.setTimeout(() => {
                activeItemRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
              }, 30);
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
