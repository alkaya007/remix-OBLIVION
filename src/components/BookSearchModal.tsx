import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Loader2, Search, X } from 'lucide-react';
import {
  searchBookFullText,
  type BookSearchProgress,
  type BookSearchSummary
} from '../services/bookSearch';

interface BookSearchModalProps {
  open: boolean;
  bookId: string;
  bookTitle: string;
  totalChapters: number;
  onClose: () => void;
  onJumpToMatch: (chapterIndex: number, paragraphIndex: number) => void;
}

function HighlightedSnippet({
  text,
  matchStart,
  matchLength
}: {
  text: string;
  matchStart: number;
  matchLength: number;
}) {
  if (matchStart < 0 || matchLength <= 0 || matchStart >= text.length) {
    return <span>{text}</span>;
  }
  const before = text.slice(0, matchStart);
  const hit = text.slice(matchStart, matchStart + matchLength);
  const after = text.slice(matchStart + matchLength);
  return (
    <span>
      {before}
      <mark className="bg-[#8B5CF6]/35 text-[#F3E8FF] px-0.5 rounded font-semibold">
        {hit}
      </mark>
      {after}
    </span>
  );
}

export function BookSearchModal({
  open,
  bookId,
  bookTitle,
  totalChapters,
  onClose,
  onJumpToMatch
}: BookSearchModalProps) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [progress, setProgress] = useState<BookSearchProgress | null>(null);
  const [summary, setSummary] = useState<BookSearchSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setQuery('');
    setSummary(null);
    setProgress(null);
    setErrorMessage(null);
    setSearching(false);
  }, [bookId]);

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      setSearching(false);
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const runSearch = async (rawTerm: string) => {
    const trimmed = rawTerm.trim();
    if (trimmed.length < 2) {
      setErrorMessage('Aramak için en az 2 karakter girin.');
      setSummary(null);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSearching(true);
    setErrorMessage(null);
    setProgress({ scanned: 0, total: totalChapters });

    try {
      const res = await searchBookFullText(bookId, trimmed, {
        signal: controller.signal,
        maxSnippetsPerChapter: 3,
        onProgress: (p) => setProgress(p)
      });
      if (!controller.signal.aborted) {
        setSummary(res);
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMessage(err instanceof Error ? err.message : 'Arama sırasında hata oluştu.');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setSearching(false);
      } else if (!controller.signal.aborted) {
        setSearching(false);
      }
    }
  };

  if (!open) return null;

  const firstMatch = summary?.results[0];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="book-search-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-2xl h-[88dvh] sm:h-auto sm:max-h-[85dvh] rounded-t-3xl sm:rounded-2xl bg-[#12101E]/98 border border-[#2A2442] shadow-[0_16px_48px_rgba(0,0,0,0.75)] flex flex-col overflow-hidden pb-[var(--safe-bottom)]">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#2A2442] flex items-center justify-between gap-3 shrink-0 bg-[#0D0B16]/85">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#8B5CF6]/20 border border-[#8B5CF6]/45 flex items-center justify-center shrink-0">
              <Search className="w-4 h-4 text-[#C4B5FD]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="book-search-title"
                className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] truncate"
              >
                Kitap İçi Tam Metin Arama
              </h2>
              <p className="text-[11px] text-[#94A3B8] truncate">
                {bookTitle} · {totalChapters} bölüm
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Aramayı kapat"
            className="min-h-[42px] min-w-[42px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
          className="px-4 sm:px-5 py-3 border-b border-[#2A2442] bg-[#09080E]/60 flex items-center gap-2 shrink-0"
        >
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Yetenek, karakter adı veya sahne ara..."
              className="w-full min-h-[42px] bg-[#12101E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl pl-9 pr-8 py-2 text-sm outline-none transition-colors"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setSummary(null);
                  setErrorMessage(null);
                  inputRef.current?.focus();
                }}
                aria-label="Aramayı temizle"
                className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={searching}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-60 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 shadow-[0_0_16px_rgba(139,92,246,0.35)] transition-all shrink-0"
          >
            {searching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>Taranıyor</span>
              </>
            ) : (
              <span>Ara</span>
            )}
          </button>
        </form>

        {/* Results / Status Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3">
          {searching && progress && (
            <div className="rounded-xl bg-[#0D0B16]/90 border border-[#2A2442] p-3 space-y-2">
              <div className="flex items-center justify-between text-xs text-[#CBD5E1] tabular-nums">
                <span>Tüm bölümler taranıyor...</span>
                <span>
                  {progress.scanned} / {progress.total || totalChapters}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#09080E] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] transition-all duration-150"
                  style={{
                    width: `${
                      progress.total > 0
                        ? Math.min(100, Math.round((progress.scanned / progress.total) * 100))
                        : 30
                    }%`
                  }}
                />
              </div>
            </div>
          )}

          {errorMessage && (
            <div className="rounded-xl bg-red-500/12 cream:bg-[#FEE2E2] border border-red-500/40 cream:border-red-400/55 px-3.5 py-2.5 text-xs sm:text-sm text-[#FCA5A5] cream:text-[#991B1B]">
              {errorMessage}
            </div>
          )}

          {!searching && !summary && !errorMessage && (
            <div className="py-12 text-center space-y-2">
              <Search className="w-9 h-9 text-[#8B5CF6]/50 mx-auto" aria-hidden="true" />
              <p className="text-sm font-medium text-[#E2E8F0]">
                Tüm seriyi kronolojik sırada saniyeler içinde tara
              </p>
              <p className="text-xs text-[#94A3B8] max-w-md mx-auto leading-relaxed">
                Örneğin bir yetenek adı, karakter ismi veya özel terim yaz; geçtiği tüm
                bölümler ve cümle önizlemeleri ilk geçiş sırasına göre listelensin.
              </p>
            </div>
          )}

          {summary && !searching && (
            <>
              <div className="rounded-xl bg-[#0D0B16]/90 border border-[#2A2442] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#E2E8F0] font-medium tabular-nums">
                  {summary.results.length === 0
                    ? `${summary.scannedChapters} bölümde eşleşme bulunamadı`
                    : `${summary.results.length} bölümde ${summary.totalMatches} eşleşme (${(
                        summary.durationMs / 1000
                      ).toFixed(2)} sn)`}
                </span>

                {firstMatch && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onJumpToMatch(
                        firstMatch.chapterIndex,
                        firstMatch.snippets[0]?.paragraphIndex ?? 0
                      );
                    }}
                    className="inline-flex items-center gap-1 text-[#C4B5FD] hover:text-white font-semibold"
                  >
                    <span>İlk Geçiş: Bölüm {firstMatch.chapterIndex + 1}</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {summary.results.length > 0 && (
                <ul className="space-y-2.5">
                  {summary.results.map((item) => (
                    <li
                      key={item.chapterIndex}
                      className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] hover:border-[#8B5CF6]/50 transition-colors overflow-hidden"
                    >
                      <div className="px-3.5 py-2.5 border-b border-[#2A2442]/60 flex items-center justify-between gap-2 bg-[#161326]/65">
                        <div className="min-w-0">
                          <span className="text-[11px] font-semibold text-[#C4B5FD] mr-2 tabular-nums">
                            Bölüm {item.chapterIndex + 1}
                          </span>
                          <span className="text-xs sm:text-sm font-semibold text-[#E2E8F0] truncate">
                            {item.chapterTitle}
                          </span>
                        </div>
                        <span className="text-[11px] text-[#94A3B8] tabular-nums shrink-0">
                          {item.matchCount} eşleşme
                        </span>
                      </div>

                      <div className="divide-y divide-[#2A2442]/45">
                        {item.snippets.map((snip, sIdx) => (
                          <button
                            key={`${item.chapterIndex}_${sIdx}`}
                            type="button"
                            onClick={() => {
                              onClose();
                              onJumpToMatch(item.chapterIndex, snip.paragraphIndex);
                            }}
                            className="w-full px-3.5 py-2.5 text-left hover:bg-[#8B5CF6]/12 transition-colors flex items-start justify-between gap-3 group"
                          >
                            <p className="text-xs sm:text-[13px] text-[#CBD5E1] leading-relaxed flex-1">
                              <HighlightedSnippet
                                text={snip.snippet}
                                matchStart={snip.matchStart}
                                matchLength={snip.matchLength}
                              />
                            </p>
                            <span className="text-[11px] text-[#A855F7] group-hover:translate-x-0.5 transition-transform inline-flex items-center gap-0.5 shrink-0 mt-0.5 font-medium">
                              <span>Git</span>
                              <ArrowRight className="w-3 h-3" aria-hidden="true" />
                            </span>
                          </button>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
