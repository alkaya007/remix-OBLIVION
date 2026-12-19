import { useEffect } from 'react';
import { Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import type { RecapResult } from '../services/recapService';

interface RecapModalProps {
  open: boolean;
  bookTitle: string;
  loading: boolean;
  recap: RecapResult | null;
  errorMessage: string | null;
  onClose: () => void;
  onRefresh: () => void;
  onContinueReading: () => void;
}

export function RecapModal({
  open,
  bookTitle,
  loading,
  recap,
  errorMessage,
  onClose,
  onRefresh,
  onContinueReading
}: RecapModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recap-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-xl max-h-[86dvh] rounded-t-3xl sm:rounded-2xl bg-[#12101E]/98 border border-[#2A2442] shadow-[0_16px_48px_rgba(0,0,0,0.75)] flex flex-col overflow-hidden pb-[var(--safe-bottom)]">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#2A2442] bg-[#0D0B16]/85 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#8B5CF6]/20 border border-[#8B5CF6]/45 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-[#C4B5FD]" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="recap-modal-title"
                className="font-brand-gothic text-sm sm:text-base font-bold text-[#E2E8F0] truncate"
              >
                Nerede Kalmıştım?
              </h2>
              <p className="text-[11px] text-[#94A3B8] truncate">
                {bookTitle}
                {recap ? ` · ${recap.rangeLabel}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Özeti kapat"
            className="min-h-[42px] min-w-[42px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center text-center gap-3">
              <Loader2 className="w-8 h-8 text-[#A855F7] animate-spin" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[#E2E8F0]">
                  Son bölümler analiz ediliyor...
                </p>
                <p className="text-xs text-[#94A3B8]">
                  Olay örgüsü, karakter konumları ve yarım kalan çatışmalar özetleniyor.
                </p>
              </div>
            </div>
          ) : errorMessage ? (
            <div className="rounded-xl bg-red-500/12 cream:bg-[#FEE2E2] border border-red-500/40 cream:border-red-400/55 px-4 py-3 text-sm text-[#FCA5A5] cream:text-[#991B1B] space-y-2">
              <p>{errorMessage}</p>
              <button
                type="button"
                onClick={onRefresh}
                className="min-h-[36px] px-3 py-1 rounded-lg bg-[#12101E] cream:bg-white border border-[#2A2442] cream:border-red-300 text-xs font-medium text-[#E2E8F0] cream:text-[#991B1B] inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Tekrar Dene</span>
              </button>
            </div>
          ) : recap ? (
            <>
              <div className="rounded-xl bg-[#8B5CF6]/12 border border-[#8B5CF6]/35 px-4 py-3">
                <p className="font-brand-gothic text-sm font-bold text-[#F3E8FF] leading-snug">
                  {recap.headline}
                </p>
              </div>

              <ul className="space-y-2.5">
                {recap.bullets.map((bullet, idx) => (
                  <li
                    key={idx}
                    className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] px-3.5 py-2.5 flex items-start gap-2.5 text-xs sm:text-sm text-[#CBD5E1] leading-relaxed"
                  >
                    <span className="w-5 h-5 rounded-full bg-[#8B5CF6]/20 border border-[#8B5CF6]/45 text-[11px] font-bold text-[#C4B5FD] flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                      {idx + 1}
                    </span>
                    <span className="flex-1">{bullet}</span>
                  </li>
                ))}
              </ul>

              {recap.cliffhanger && (
                <div className="rounded-xl bg-[#09080E]/85 border border-[#2A2442] px-4 py-3 space-y-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#A855F7]">
                    Sıradaki Adım & Merak Unsuru
                  </div>
                  <p className="text-xs sm:text-sm text-[#E2E8F0] leading-relaxed">
                    {recap.cliffhanger}
                  </p>
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="px-4 sm:px-5 py-3 border-t border-[#2A2442] bg-[#0D0B16]/90 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-[#12101E] hover:bg-[#1A172B] disabled:opacity-50 border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#A855F7] ${loading ? 'animate-spin' : ''}`} />
            <span>Yeniden Özetle</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onContinueReading();
            }}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs sm:text-sm font-semibold shadow-[0_0_16px_rgba(139,92,246,0.35)] transition-all"
          >
            Okumaya Devam Et
          </button>
        </div>
      </div>
    </div>
  );
}
