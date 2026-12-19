import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Clock,
  History,
  Loader2,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react';
import * as FenrirDB from '../services/db';
import type { ProgressHistoryEntry } from '../types';

interface ProgressHistoryModalProps {
  open: boolean;
  bookId: string;
  bookTitle: string;
  totalChapters: number;
  currentChapterIndex: number;
  currentScrollPercent: number;
  currentParagraphIndex: number;
  onSelectEntry: (entry: ProgressHistoryEntry) => Promise<void> | void;
  onResetProgress?: () => Promise<void> | void;
  onClose: () => void;
}

function formatCheckpointDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('tr-TR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '';
  }
}

export function ProgressHistoryModal({
  open,
  bookId,
  bookTitle,
  totalChapters,
  currentChapterIndex,
  currentScrollPercent,
  currentParagraphIndex,
  onSelectEntry,
  onResetProgress,
  onClose
}: ProgressHistoryModalProps) {
  const [entries, setEntries] = useState<ProgressHistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    if (!open) {
      setConfirmReset(false);
      setApplyingId(null);
      setResetting(false);
      return;
    }

    let active = true;
    setLoading(true);
    void FenrirDB.getProgressHistory(bookId)
      .then((list) => {
        if (active) setEntries(list);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [bookId, open]);

  if (!open) return null;

  const safeTotal = Math.max(1, totalChapters || 1);
  const currentBookPct = Math.min(
    100,
    Math.max(0, Math.round(((currentChapterIndex + currentScrollPercent) / safeTotal) * 100))
  );

  const handlePick = async (entry: ProgressHistoryEntry) => {
    if (applyingId || resetting) return;
    setApplyingId(entry.id);
    try {
      await onSelectEntry(entry);
    } finally {
      setApplyingId(null);
    }
  };

  const handleConfirmReset = async () => {
    if (!onResetProgress || resetting) return;
    setResetting(true);
    try {
      await onResetProgress();
      setConfirmReset(false);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 cream:bg-[#241E1A]/45 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Son Okuma Konumları ve İlerlemeyi Kurtar"
      onClick={(e) => {
        if (e.target === e.currentTarget && !applyingId && !resetting) {
          onClose();
        }
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-[#12101E]/95 cream:bg-[#FBF7F0] neon-green:bg-[#0E1713] backdrop-blur-xl border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 rounded-2xl overflow-hidden shadow-[0_16px_48px_rgba(0,0,0,0.75)] cream:shadow-[0_16px_44px_rgba(36,30,26,0.18)] neon-green:shadow-[0_16px_48px_rgba(0,0,0,0.82)] flex flex-col max-h-[88dvh]"
      >
        <div className="px-4 py-3.5 border-b border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] cream:text-[#1A1512] neon-green:text-[#E8F3EC] truncate">
                Son Okuma Konumları
              </h2>
              <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                İlerlemeyi Kurtar · {bookTitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={Boolean(applyingId) || resetting}
            onClick={onClose}
            aria-label="Kapat"
            className="w-9 h-9 rounded-full hover:bg-[#1A172B] cream:hover:bg-[#EAE0D0] neon-green:hover:bg-[#13201A] disabled:opacity-40 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B6056] cream:hover:text-[#1A1512] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] flex items-center justify-center shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          <div className="rounded-xl bg-[#0D0B16]/90 cream:bg-[#F5F0FF] neon-green:bg-[#0A1410] border border-[#8B5CF6]/30 cream:border-[#7C3AED]/30 neon-green:border-[#00E676]/30 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-[#94A3B8] cream:text-[#5C5147] neon-green:text-[#8AA696] font-medium shrink-0">
              Mevcut konum:
            </span>
            <span className="font-semibold text-[#F1F5F9] cream:text-[#241E1A] neon-green:text-[#00E676] tabular-nums text-right">
              Bölüm {Math.min(safeTotal, currentChapterIndex + 1)}/{safeTotal} · Paragraf{' '}
              {currentParagraphIndex + 1} · %{currentBookPct}
            </span>
          </div>

          {loading ? (
            <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
              <Loader2 className="w-5 h-5 animate-spin text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
              <span>Okuma geçmişi yükleniyor...</span>
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-xl bg-[#09080E]/75 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-4 text-center space-y-1.5">
              <p className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                Henüz kayıtlı okuma noktası bulunmuyor
              </p>
              <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-relaxed">
                Kitabı okudukça veya sesli dinledikçe son 5 farklı okuma noktanız otomatik olarak
                burada saklanır.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                Geri dönmek istediğiniz konuma dokunun (son {entries.length} nokta):
              </div>

              <ul className="space-y-2">
                {entries.map((entry, idx) => {
                  const bookPct =
                    entry.bookPercent > 0
                      ? entry.bookPercent
                      : Math.min(
                          100,
                          Math.max(
                            0,
                            Math.round(
                              ((entry.chapterIndex + entry.scrollPercent) / safeTotal) * 100
                            )
                          )
                        );
                  const chapterPct = Math.round((entry.scrollPercent || 0) * 100);
                  const isBusy = applyingId === entry.id;

                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        disabled={Boolean(applyingId) || resetting}
                        onClick={() => void handlePick(entry)}
                        className="w-full min-h-[60px] px-3.5 py-2.5 rounded-xl bg-[#09080E]/90 hover:bg-[#1A172B] cream:bg-[#FFFFFF] cream:hover:bg-[#F3EDE2] neon-green:bg-[#0A110E] neon-green:hover:bg-[#13201A] border border-[#2A2442] hover:border-[#8B5CF6]/65 cream:border-[#E2D8C8] cream:hover:border-[#7C3AED]/45 neon-green:border-[#00E676]/20 neon-green:hover:border-[#00E676]/55 disabled:opacity-55 text-left transition-all flex items-center justify-between gap-3 group"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5 text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums">
                            <Clock className="w-3 h-3 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" aria-hidden="true" />
                            <span>{formatCheckpointDateTime(entry.updatedAt)}</span>
                            {idx === 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/12 neon-green:bg-[#00E676]/15 border border-[#8B5CF6]/40 cream:border-[#7C3AED]/35 neon-green:border-[#00E676]/40 text-[10px] font-semibold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676]">
                                En Son
                              </span>
                            )}
                          </div>

                          <div className="text-xs sm:text-sm font-semibold text-[#E2E8F0] cream:text-[#1A1512] neon-green:text-[#E8F3EC] truncate">
                            Bölüm {entry.chapterIndex + 1} · {entry.chapterTitle}
                          </div>

                          <div className="text-[11px] text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#B8D2C3] tabular-nums">
                            Kitap %{bookPct} · Bölüm içi %{chapterPct} · Paragraf{' '}
                            {entry.paragraphIndex + 1}
                          </div>
                        </div>

                        <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#8B5CF6]/15 group-hover:bg-[#8B5CF6]/30 cream:bg-[#7C3AED]/12 cream:group-hover:bg-[#7C3AED]/20 neon-green:bg-[#00E676]/14 neon-green:group-hover:bg-[#00E676]/24 border border-[#8B5CF6]/40 cream:border-[#7C3AED]/35 neon-green:border-[#00E676]/40 text-xs font-semibold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] transition-colors">
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <>
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              <span>Yükle</span>
                              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                            </>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {onResetProgress && (
            <div className="pt-2 border-t border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20">
              {!confirmReset ? (
                <button
                  type="button"
                  disabled={Boolean(applyingId) || resetting}
                  onClick={() => setConfirmReset(true)}
                  className="w-full min-h-[40px] px-3 py-2 rounded-xl bg-[#09080E]/80 hover:bg-red-500/12 cream:bg-[#F3EDE2] cream:hover:bg-[#FEE2E2] neon-green:bg-[#0A110E] neon-green:hover:bg-red-500/15 border border-[#2A2442] hover:border-red-500/40 cream:border-[#E2D8C8] cream:hover:border-red-400/55 neon-green:border-[#00E676]/20 neon-green:hover:border-red-500/45 text-xs font-medium text-[#94A3B8] hover:text-red-300 cream:text-[#5C5147] cream:hover:text-[#991B1B] neon-green:text-[#8AA696] neon-green:hover:text-red-300 inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>İlerlemeyi Sıfırla (Bölüm 1&apos;e Dön)</span>
                </button>
              ) : (
                <div className="p-3 rounded-xl bg-red-950/30 cream:bg-[#FEE2E2] border border-red-500/45 cream:border-red-400/55 space-y-2.5">
                  <p className="text-xs text-red-100 cream:text-[#991B1B] leading-relaxed">
                    Bu kitabın aktif okuma ilerlemesi 1. bölüme sıfırlanacak. Son 5 konum kaydınız
                    kurtarma listesinde korunacaktır.
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={resetting}
                      onClick={() => setConfirmReset(false)}
                      className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-[#1A172B] hover:bg-[#24203B] cream:bg-[#FFFFFF] cream:hover:bg-[#F3EDE2] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-xs font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] transition-colors"
                    >
                      Vazgeç
                    </button>
                    <button
                      type="button"
                      disabled={resetting}
                      onClick={() => void handleConfirmReset()}
                      className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      {resetting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <span>İlerlemeyi Sıfırla</span>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
