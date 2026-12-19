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
      <div className="bg-[#12101E]/92 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713]/92 backdrop-blur-md border border-[#8B5CF6]/55 cream:border-[#7C3AED]/40 neon-green:border-[#00E676]/45 shadow-[0_0_24px_rgba(139,92,246,0.22)] cream:shadow-sm rounded-2xl p-3.5 sm:p-4 space-y-2.5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 w-full sm:flex-1">
            <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] tabular-nums">
              <Languages className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" aria-hidden="true" />
              <span className="truncate">
                Türkçeye Çevriliyor · {job.done}/{job.total} bölüm (%{pct})
              </span>
            </div>
            <div className="text-xs text-[#94A3B8] cream:text-[#5C5147] neon-green:text-[#8AA696] truncate mt-0.5">
              {job.bookTitle} ·{' '}
              {job.statusDetail ||
                job.currentChapterTitle ||
                `Bölüm ${job.currentChapterIndex + 1}`}
            </div>
            {(job.usedModel || job.activeKeyLabel) && (
              <div className="text-[11px] text-[#94A3B8]/90 cream:text-[#6B6056] neon-green:text-[#8AA696] truncate mt-0.5 font-mono">
                {[job.usedModel, job.activeKeyLabel].filter(Boolean).join(' · ')}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenBook && (
              <button
                type="button"
                onClick={() => onOpenBook(job.bookId)}
                className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-white cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center gap-1.5"
              >
                <BookOpen className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                <span>Kitaba Git</span>
              </button>
            )}

            <button
              type="button"
              onClick={onPause}
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-red-500/18 hover:bg-red-500/28 border border-red-500/45 text-[#FCA5A5] cream:bg-[#FEE2E2] cream:hover:bg-[#FECACA] cream:border-red-400/60 cream:text-[#991B1B] text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Pause className="w-3.5 h-3.5" />
              <span>Durdur</span>
            </button>
          </div>
        </div>

        <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#E2D8C8] neon-green:bg-[#070C0A] border border-[#2A2442]/60 cream:border-[#D6C9B4] overflow-hidden">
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
      <div className="bg-amber-500/12 cream:bg-[#FEF3C7] neon-green:bg-amber-500/10 backdrop-blur-md border border-amber-500/40 cream:border-amber-500/45 neon-green:border-amber-400/40 rounded-2xl p-3.5 sm:p-4 space-y-3 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5 w-full min-w-0 sm:flex-1">
            {isOffline ? (
              <WifiOff className="w-4 h-4 text-amber-300 cream:text-[#B45309] shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-300 cream:text-[#B45309] shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-xs sm:text-sm font-semibold text-[#FDE68A] cream:text-[#78350F] tabular-nums leading-snug">
                Duraklatıldı ({job.done}/{job.total} bölüm tamamlandı)
              </div>
              <div className="text-xs text-[#FDE68A]/85 cream:text-[#92400E] break-words leading-snug">
                {job.bookTitle}
                {job.errorMessage ? ` · ${job.errorMessage}` : ''}
              </div>
              {isOffline && (
                <div className="text-[11px] text-[#FDE68A]/80 cream:text-[#92400E] leading-snug">
                  İnternet bağlantısı geri geldiğinde kaldığı bölümden otomatik devam eder.
                </div>
              )}
              {isRateLimit && (
                <div className="text-[11px] text-[#FDE68A]/80 cream:text-[#92400E] leading-snug">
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
              className="min-h-[36px] flex-1 sm:flex-initial px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-[0_0_12px_rgba(139,92,246,0.35)]"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Devam Et</span>
            </button>

            <button
              type="button"
              onClick={onDismiss}
              aria-label="Bildirimi kapat"
              className="min-h-[36px] min-w-[36px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-white/85 cream:hover:bg-white neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-amber-500/40 neon-green:border-amber-400/30 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#78350F] cream:hover:text-[#451A03] inline-flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-amber-200/70 neon-green:bg-[#070C0A] border border-amber-500/25 cream:border-amber-500/35 overflow-hidden">
          <div
            className="h-full bg-amber-400 cream:bg-[#D97706] rounded-full transition-all duration-300"
            style={{ width: `${Math.max(pct, 2)}%` }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="bg-emerald-500/12 cream:bg-[#DCFCE7] neon-green:bg-emerald-500/12 backdrop-blur-md border border-emerald-500/35 cream:border-emerald-500/45 neon-green:border-[#00E676]/40 rounded-2xl p-3.5 sm:p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between shadow-sm">
      <div className="flex items-start sm:items-center gap-2.5 w-full min-w-0 sm:flex-1">
        <CheckCircle2 className="w-4 h-4 text-emerald-400 cream:text-[#15803D] neon-green:text-[#00E676] shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="text-xs sm:text-sm font-semibold text-[#86EFAC] cream:text-[#166534] break-words leading-snug">
            {job.bookTitle} · Türkçe çeviri tamamlandı ({job.done}/{job.total} bölüm)
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {onOpenBook && (
          <button
            type="button"
            onClick={() => onOpenBook(job.bookId)}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 cream:bg-[#15803D] cream:hover:bg-[#166534] neon-green:bg-[#00E676] neon-green:hover:bg-[#2DD4BF] text-white neon-green:text-[#04130B] text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Oku</span>
          </button>
        )}

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Bildirimi kapat"
          className="min-h-[36px] min-w-[36px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-white/85 cream:hover:bg-white neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-emerald-500/35 neon-green:border-[#00E676]/25 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#166534] inline-flex items-center justify-center"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
