import { useEffect, useMemo, useRef } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Languages,
  StickyNote,
  X
} from 'lucide-react';
import { generateAutoCoverDataUrl } from '../services/coverGenerator';
import type { Book, ChapterMeta, ReadingShelfStatus } from '../types';
import { LibraryThemeRatingBadge } from './SealRating';

interface ReaderBookInfoDrawerProps {
  open: boolean;
  book: Book;
  coverUrl: string | null;
  chaptersList: ChapterMeta[];
  currentChapterIndex: number;
  scrollProgress: number;
  readChapters: number[];
  onClose: () => void;
  onOpenBookDetail: () => void;
}

const SHELF_LABELS: Record<ReadingShelfStatus, string> = {
  reading: 'Okunuyor',
  awaiting_update: 'Askıda',
  completed: 'Bitti'
};

const SHELF_BADGE_CLASSES: Record<ReadingShelfStatus, string> = {
  reading:
    'bg-[#8B5CF6]/18 border-[#8B5CF6]/45 text-[#C4B5FD] cream:bg-[#7C3AED]/12 cream:border-[#7C3AED]/35 cream:text-[#6D28D9]',
  awaiting_update:
    'bg-amber-500/15 border-amber-500/40 text-amber-300 cream:bg-amber-500/12 cream:border-amber-600/35 cream:text-amber-700',
  completed:
    'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 cream:bg-emerald-500/12 cream:border-emerald-600/35 cream:text-emerald-700'
};

export function ReaderBookInfoDrawer({
  open,
  book,
  coverUrl,
  chaptersList,
  currentChapterIndex,
  scrollProgress,
  readChapters,
  onClose,
  onOpenBookDetail
}: ReaderBookInfoDrawerProps) {
  const asideRef = useRef<HTMLElement>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  const fallbackCover = useMemo(() => {
    if (coverUrl) return null;
    return generateAutoCoverDataUrl(book.title, book.author || 'Bilinmeyen Yazar');
  }, [book.author, book.title, coverUrl]);

  const coverSrc = coverUrl || fallbackCover;
  const shelfStatus: ReadingShelfStatus = book.shelfStatus || 'reading';

  const totalChapters = Math.max(1, chaptersList.length || book.totalChapters || 1);
  const currentChapterNo = Math.min(totalChapters, Math.max(1, currentChapterIndex + 1));
  const readCount = readChapters.length;
  const readingPct = Math.min(
    100,
    Math.max(0, Math.round(((currentChapterIndex + (scrollProgress || 0)) / totalChapters) * 100))
  );

  const translatedCount = useMemo(() => {
    let count = 0;
    for (const ch of chaptersList) {
      if (ch.status === 'translated' || ch.translationStatus === 'translated' || ch.isTranslated) {
        count++;
      }
    }
    return count;
  }, [chaptersList]);

  const translationPct =
    totalChapters > 0 ? Math.min(100, Math.round((translatedCount / totalChapters) * 100)) : 0;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  // Passive swipe-left-to-close gesture on the drawer
  useEffect(() => {
    const el = asideRef.current;
    if (!el || !open) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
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
      if (dx <= -60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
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

  const trimmedNotes = (book.notes || '').trim();

  return (
    <div
      className={`fixed inset-0 z-50 transition-opacity duration-250 ${
        open
          ? 'opacity-100 pointer-events-auto bg-black/65 backdrop-blur-xs'
          : 'opacity-0 pointer-events-none bg-black/0'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="reader-book-info-title"
      aria-hidden={!open}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={asideRef}
        className={`fixed top-0 bottom-0 left-0 w-[82%] max-w-[360px] bg-[#12101E]/96 cream:bg-[#FBF7F0]/98 backdrop-blur-xl border-r border-[#2A2442] cream:border-[#E2D8C8] flex flex-col shadow-2xl pt-[var(--safe-top)] pb-[var(--safe-bottom)] transition-transform duration-250 ease-out ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Drawer Header */}
        <div className="h-14 px-4 flex items-center justify-between border-b border-[#2A2442] cream:border-[#E2D8C8] shrink-0">
          <div className="inline-flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] shrink-0" aria-hidden="true" />
            <h2
              id="reader-book-info-title"
              className="font-brand-gothic text-base font-bold text-[#E2E8F0] cream:text-[#241E1A] truncate"
            >
              Kitap Bilgisi
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Kitap bilgisi çekmecesini kapat"
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-full flex items-center justify-center text-[#94A3B8] cream:text-[#6B6056] hover:text-[#E2E8F0] cream:hover:text-[#241E1A] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Cover + Title + Shelf + Seal Rating */}
          <div className="flex items-start gap-3.5">
            <div className="w-[82px] aspect-[2/3] rounded-xl bg-[#0D0B16] cream:bg-[#EFE7D9] border border-[#2A2442] cream:border-[#E2D8C8] overflow-hidden shadow-md shrink-0 flex items-center justify-center">
              {coverSrc ? (
                <img
                  src={coverSrc}
                  alt={book.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <BookOpen className="w-8 h-8 text-[#8B5CF6]/60" aria-hidden="true" />
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-1.5">
              <h3 className="font-brand-gothic text-sm font-bold text-[#E2E8F0] cream:text-[#241E1A] leading-snug line-clamp-3">
                {book.title}
              </h3>

              {book.author && (
                <p className="text-xs text-[#94A3B8] cream:text-[#6B6056] truncate">
                  {book.author}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span
                  className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${SHELF_BADGE_CLASSES[shelfStatus]}`}
                >
                  {SHELF_LABELS[shelfStatus]}
                </span>

                {book.rating > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-[#0D0B16]/85 cream:bg-[#FFFFFF] border border-[#2A2442] cream:border-[#E2D8C8] inline-flex items-center text-[11px]">
                    <LibraryThemeRatingBadge rating={book.rating} />
                    <span className="text-[10px] text-[#94A3B8] cream:text-[#6B6056] ml-0.5">
                      /10
                    </span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Reading & Translation Progress Summary */}
          <div className="rounded-xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] border border-[#2A2442] cream:border-[#E2D8C8] p-3.5 space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs tabular-nums">
                <span className="text-[#94A3B8] cream:text-[#6B6056] font-medium">
                  Okuma İlerlemesi
                </span>
                <span className="text-[#C4B5FD] cream:text-[#6D28D9] font-semibold">
                  Bölüm {currentChapterNo}/{totalChapters} · %{readingPct}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#E7DEC9] border border-[#2A2442]/60 cream:border-[#E2D8C8] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] rounded-full transition-all duration-300"
                  style={{ width: `${Math.max(2, readingPct)}%` }}
                />
              </div>
              <div className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] tabular-nums">
                {readCount} / {totalChapters} bölüm okundu olarak işaretli
              </div>
            </div>

            <div className="pt-2.5 border-t border-[#2A2442]/70 cream:border-[#E2D8C8] space-y-1.5">
              <div className="flex items-center justify-between text-xs tabular-nums">
                <span className="inline-flex items-center gap-1.5 text-[#94A3B8] cream:text-[#6B6056] font-medium">
                  <Languages className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED]" aria-hidden="true" />
                  <span>Türkçe Çeviri</span>
                </span>
                <span className="text-emerald-300 cream:text-emerald-700 font-semibold">
                  {translatedCount}/{totalChapters} · %{translationPct}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#E7DEC9] border border-[#2A2442]/60 cream:border-[#E2D8C8] overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-300"
                  style={{ width: `${translationPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Book Notes (if present) */}
          {trimmedNotes && (
            <div className="rounded-xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] border border-[#2A2442] cream:border-[#E2D8C8] p-3.5 space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#94A3B8] cream:text-[#6B6056]">
                <StickyNote className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED]" aria-hidden="true" />
                <span>Kitap Notlarım</span>
              </div>
              <p className="text-xs text-[#CBD5E1] cream:text-[#3D332B] leading-relaxed whitespace-pre-line break-words">
                {trimmedNotes}
              </p>
            </div>
          )}
        </div>

        {/* Footer Action */}
        <div className="p-3.5 border-t border-[#2A2442] cream:border-[#E2D8C8] bg-[#0D0B16]/90 cream:bg-[#F3EDE2] shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenBookDetail();
            }}
            className="min-h-[46px] w-full px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] active:scale-[0.99] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.35)] transition-all"
          >
            <span>Kitap Detaylarına Git</span>
            <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </aside>
    </div>
  );
}
