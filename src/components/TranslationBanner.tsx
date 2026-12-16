import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Languages,
  Pause,
  Play,
  WifiOff,
  X
} from 'lucide-react';
import type { TranslationJob } from '../services/translationEngine';

interface TranslationBannerProps {
  job: TranslationJob | null;
  onOpenBook?: (bookId: string) => void;
  onPause: () => void;
  onResume: (bookId: string) => void;
  onDismiss: () => void;
}

export function TranslationBanner({
  job,
  onOpenBook,
  onPause,
  onResume,
  onDismiss
}: TranslationBannerProps) {
  if (!job || job.status === 'idle') return null;

  const pct = job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;

  if (job.status === 'translating') {
    return (
      <div className="bg-[#12101E]/92 backdrop-blur-md border border-[#8B5CF6]/55 shadow-[0_0_24px_rgba(139,92,246,0.22)] rounded-2xl p-3.5 sm:p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-[#E2E8F0] tabular-nums">
              <Languages className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
              <span className="truncate">
                Türkçeye Çevriliyor · {job.done}/{job.total} bölüm (%{pct})
              </span>
            </div>
            <div className="text-xs text-[#94A3B8] truncate mt-0.5">
              {job.bookTitle} ·{' '}
              {job.statusDetail ||
                job.currentChapterTitle ||
                `Bölüm ${job.currentChapterIndex + 1}`}
            </div>
            {(job.usedModel || job.activeKeyLabel) && (
              <div className="text-[11px] text-[#94A3B8]/90 truncate mt-0.5 font-mono">
                {[job.usedModel, job.activeKeyLabel].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenBook && (
              <button
                type="button"
                onClick={() => onOpenBook(job.bookId)}
                className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-semibold text-[#E2E8F0] inline-flex items-center gap-1.5"
              >
                <BookOpen className="w-3.5 h-3.5 text-[#A855F7]" />
                <span>Kitaba Git</span>
              </button>
            )}

            <button
              type="button"
              onClick={onPause}
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-red-500/18 hover:bg-red-500/28 border border-red-500/45 text-red-200 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Pause className="w-3.5 h-3.5" />
              <span>Durdur</span>
            </button>
          </div>
        </div>

        <div className="w-full h-1.5 rounded-full bg-[#09080E] border border-[#2A2442]/60 overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] rounded-full shadow-[0_0_10px_rgba(168,85,247,0.65)] transition-all duration-300"
            style={{ width: `${Math.max(pct, 2)}%` }}
          />
        </div>
      </div>
    );
  }

  if (job.status === 'paused') {
    const isOffline = job.pauseReason === 'offline';
    const isRateLimit = job.pauseReason === 'rate_limit';

    return (
      <div className="bg-amber-500/10 backdrop-blur-md border border-amber-500/40 rounded-2xl p-3.5 sm:p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            {isOffline ? (
              <WifiOff className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="min-w-0 space-y-0.5">
              <div className="text-xs sm:text-sm font-semibold text-amber-100 tabular-nums">
                Duraklatıldı ({job.done}/{job.total} bölüm tamamlandı)
              </div>
              <div className="text-xs text-amber-200/80 truncate">
                {job.bookTitle}
                {job.errorMessage ? ` · ${job.errorMessage}` : ''}
              </div>
              {isOffline && (
                <div className="text-[11px] text-amber-200/75">
                  İnternet bağlantısı geri geldiğinde kaldığı bölümden otomatik devam eder.
                </div>
              )}
              {isRateLimit && (
                <div className="text-[11px] text-amber-200/75">
                  API limiti dolduğu için güvenle duraklatıldı. Kaldığı bölümden devam etmek için
                  Devam Et&apos;e dokunun.
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onResume(job.bookId)}
              className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_0_12px_rgba(139,92,246,0.35)]"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Devam Et</span>
            </button>

            <button
              type="button"
              onClick={onDismiss}
              aria-label="Bildirimi kapat"
              className="min-h-[36px] min-w-[36px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-[#94A3B8] hover:text-[#E2E8F0] inline-flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="w-full h-1.5 rounded-full bg-[#09080E] border border-amber-500/25 overflow-hidden">
          <div
            className="h-full bg-amber-400 rounded-full transition-all duration-300"
            style={{ width: `${Math.max(pct, 2)}%` }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="bg-emerald-500/10 backdrop-blur-md border border-emerald-500/35 rounded-2xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <div className="text-xs sm:text-sm font-semibold text-emerald-200 truncate">
            {job.bookTitle} · Türkçe çeviri tamamlandı ({job.done}/{job.total} bölüm)
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {onOpenBook && (
          <button
            type="button"
            onClick={() => onOpenBook(job.bookId)}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Oku</span>
          </button>
        )}

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Bildirimi kapat"
          className="min-h-[36px] min-w-[36px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-[#94A3B8] hover:text-[#E2E8F0] inline-flex items-center justify-center"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
