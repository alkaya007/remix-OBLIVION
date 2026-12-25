import { useEffect, useState } from 'react';
import {
  Bell,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  X
} from 'lucide-react';
import {
  forceClearAndRestartDownloadJob,
  type BackgroundDownloadJob
} from '../services/backgroundScraper';
import { buildBookmarkletMiniLoader } from '../utils/bookmarkletLoader';
import {
  getDownloadNotificationPermission,
  isDownloadNotificationsEnabled,
  isDownloadNotificationSupported,
  requestDownloadNotificationsEnable
} from '../services/downloadNotifications';
import type { DownloadJobRecord } from '../types';

interface BackgroundDownloadBannerProps {
  job?: BackgroundDownloadJob | null;
  jobs?: BackgroundDownloadJob[];
  interruptedJobs?: DownloadJobRecord[];
  onOpenBook?: (bookId: string) => void;
  onOpenScraper?: () => void;
  onStop: () => void;
  onDismiss: () => void;
  onStopJob?: (jobId: string) => void;
  onDismissJob?: (jobId: string) => void;
  onResumeInterrupted?: (jobId: string) => void;
  onDismissInterrupted?: (jobId: string) => void;
  onShowToast?: (message: string, isError?: boolean) => void;
}

function summarizeInterrupted(rec: DownloadJobRecord) {
  let saved = 0;
  let failed = 0;
  let pending = 0;
  for (const ch of rec.chapters) {
    if (ch.status === 'saved') saved++;
    else if (ch.status === 'failed') failed++;
    else pending++;
  }
  return { saved, failed, pending, total: rec.chapters.length };
}

export function BackgroundDownloadBanner({
  job = null,
  jobs,
  interruptedJobs = [],
  onOpenBook,
  onOpenScraper,
  onStop,
  onDismiss,
  onStopJob,
  onDismissJob,
  onResumeInterrupted,
  onDismissInterrupted,
  onShowToast
}: BackgroundDownloadBannerProps) {
  const [notifEnabled, setNotifEnabled] = useState<boolean>(() =>
    isDownloadNotificationsEnabled()
  );
  const [requestingNotif, setRequestingNotif] = useState(false);
  const [copiedBmJobId, setCopiedBmJobId] = useState<string | null>(null);
  const [resettingJobId, setResettingJobId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const effectiveJobs = (jobs && jobs.length > 0 ? jobs : job ? [job] : []).filter((item) => {
    if (!item || item.status === 'idle') return false;
    const isRunningOrQueued = item.status === 'running' || item.status === 'queued';
    const hasSaved = Boolean(item.bookId && item.savedCount > 0);
    return isRunningOrQueued || hasSaved || item.status === 'error';
  });

  const hasAnyServerQueued = effectiveJobs.some(
    (j) => j.status === 'running' && Boolean(j.serverQueued)
  );
  const hasAnyCooldown = effectiveJobs.some(
    (j) =>
      j.status === 'running' &&
      typeof j.cooldownUntil === 'number' &&
      j.cooldownUntil > Date.now()
  );
  const needsLiveTimer = hasAnyServerQueued || hasAnyCooldown;

  useEffect(() => {
    if (!needsLiveTimer) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [needsLiveTimer]);

  const hasAnyActive = effectiveJobs.some(
    (j) => j.status === 'running' || j.status === 'queued'
  );
  const canShowNotificationOptIn =
    hasAnyActive &&
    isDownloadNotificationSupported() &&
    !notifEnabled &&
    getDownloadNotificationPermission() !== 'denied';

  if (effectiveJobs.length === 0 && interruptedJobs.length === 0) {
    return null;
  }

  const handleForceClearAndRestart = async (jobId: string) => {
    if (resettingJobId === jobId) return;
    setResettingJobId(jobId);
    try {
      await forceClearAndRestartDownloadJob(jobId);
      onShowToast?.('Sunucu kuyruğu sıfırlandı, indirme yeniden başlatılıyor.');
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Sunucu kuyruğu sıfırlanamadı.',
        true
      );
    } finally {
      setResettingJobId((prev) => (prev === jobId ? null : prev));
    }
  };

  const handleEnableNotifications = async () => {
    setRequestingNotif(true);
    try {
      const res = await requestDownloadNotificationsEnable();
      setNotifEnabled(res.enabled);
      if (res.enabled) {
        onShowToast?.('İndirme durumu bildirim çubuğunda canlı gösterilecek.');
      } else if (res.permission === 'denied') {
        onShowToast?.('Bildirim izni tarayıcı ayarlarından engellenmiş.', true);
      }
    } finally {
      setRequestingNotif(false);
    }
  };

  const handleCopyBookmarkletForJob = async (rec: DownloadJobRecord) => {
    const code = buildBookmarkletMiniLoader();
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (copied) {
      setCopiedBmJobId(rec.id);
      onShowToast?.(
        'Yer İmi (Bookmarklet) kodu kopyalandı! Roman sayfasında Chrome adres çubuğundan çalıştırıp .fenrir.json paketini içe aktarabilirsiniz.'
      );
      window.setTimeout(() => {
        setCopiedBmJobId((prev) => (prev === rec.id ? null : prev));
      }, 2400);
    } else if (onOpenScraper) {
      onOpenScraper();
      onShowToast?.('Otomatik kopyalanamadı. Yer imi kutusundan kopyalayabilirsiniz.', true);
    } else {
      onShowToast?.('Otomatik kopyalanamadı. Web’den Ekle sekmesinden kodu kopyalayın.', true);
    }
  };

  return (
    <div className="space-y-2.5">
      {interruptedJobs.map((interrupted) => {
        const counts = summarizeInterrupted(interrupted);
        const remaining = counts.pending + counts.failed;
        const isCloudflarePaused =
          Boolean(interrupted.blockedByCloudflare) ||
          /cloudflare|403|503|doğrulama duvarı|koruma/i.test(interrupted.errorMessage || '');
        const isCopied = copiedBmJobId === interrupted.id;

        return (
          <div
            key={`interrupted_${interrupted.id}`}
            className="rounded-2xl border backdrop-blur-md p-3.5 sm:p-4 bg-amber-500/12 border-amber-500/40 cream:bg-[#FEF3C7] cream:border-amber-500/45 neon-green:bg-amber-500/10 neon-green:border-amber-400/40 space-y-3 shadow-sm"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="w-full min-w-0 sm:flex-1 space-y-1">
                <div className="text-xs sm:text-sm font-semibold text-[#FDE68A] cream:text-[#78350F] flex items-start gap-1.5 leading-snug">
                  {isCloudflarePaused && (
                    <ShieldAlert
                      className="w-4 h-4 text-amber-400 cream:text-[#B45309] shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  )}
                  <span className="break-words">
                    {isCloudflarePaused
                      ? `Cloudflare Engeli (Duraklatıldı): ${interrupted.bookTitle}`
                      : `Yarım Kalan İndirme: ${interrupted.bookTitle}`}
                  </span>
                </div>
                <div className="text-[11px] sm:text-xs text-[#FDE68A]/85 cream:text-[#92400E] tabular-nums leading-snug">
                  {counts.saved}/{counts.total} bölüm kaydedildi · {remaining} bölüm bekliyor (
                  {interrupted.host})
                </div>
                {interrupted.errorMessage && (
                  <div className="text-[11px] text-[#FDE68A]/80 cream:text-[#92400E] leading-snug break-words">
                    {interrupted.errorMessage}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isCloudflarePaused && (
                  <button
                    type="button"
                    onClick={() => void handleCopyBookmarkletForJob(interrupted)}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_0_12px_rgba(139,92,246,0.35)] transition-all whitespace-nowrap"
                  >
                    {isCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Yer İmi Kopyalandı</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Yer İmi (Bookmarklet) Kopyala</span>
                      </>
                    )}
                  </button>
                )}

                {onResumeInterrupted && (
                  <button
                    type="button"
                    onClick={() => onResumeInterrupted(interrupted.id)}
                    className="min-h-[38px] flex-1 sm:flex-initial px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#09080E] cream:bg-[#D97706] cream:hover:bg-[#B45309] cream:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current shrink-0" aria-hidden="true" />
                    <span>
                      {isCloudflarePaused ? 'Tekrar Dene' : 'Yarım Kalan İndirmeyi Sürdür'}
                    </span>
                  </button>
                )}
                {onDismissInterrupted && (
                  <button
                    type="button"
                    onClick={() => onDismissInterrupted(interrupted.id)}
                    aria-label="Yarım kalan indirmeyi kaldır"
                    className="min-h-[38px] min-w-[38px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-white/85 cream:hover:bg-white neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-amber-500/40 neon-green:border-amber-400/30 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#78350F] cream:hover:text-[#451A03] neon-green:text-[#E8F3EC] inline-flex items-center justify-center transition-colors shrink-0"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {effectiveJobs.map((item) => {
        const isRunning = item.status === 'running';
        const isQueued = item.status === 'queued';
        const isError = item.status === 'error';
        const isDone = !isRunning && !isQueued && !isError;
        const hasSavedChapters = Boolean(item.bookId && item.savedCount > 0);
        const pct = item.total > 0 ? Math.min(100, Math.round((item.done / item.total) * 100)) : 0;

        return (
          <div
            key={item.id}
            className={`rounded-2xl border backdrop-blur-md p-3.5 sm:p-4 space-y-2.5 ${
              isRunning
                ? 'bg-[#12101E]/85 border-[#8B5CF6]/50 shadow-[0_0_22px_rgba(139,92,246,0.2)] cream:bg-[#F3EDE2] cream:border-[#7C3AED]/40 cream:shadow-sm neon-green:bg-[#0E1713]/92 neon-green:border-[#00E676]/45'
                : isQueued
                ? 'bg-[#12101E]/80 border-[#2A2442] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] neon-green:bg-[#0E1713]/88 neon-green:border-[#00E676]/22'
                : isError
                ? 'bg-[#26121A]/90 border-red-500/45 cream:bg-[#FEE2E2] cream:border-red-400/55 neon-green:bg-[#231015]/92 neon-green:border-red-500/45'
                : 'bg-emerald-500/12 border-emerald-500/35 cream:bg-[#DCFCE7] cream:border-emerald-500/45 neon-green:bg-emerald-500/12 neon-green:border-[#00E676]/40'
            }`}
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div
                className={`flex items-start sm:items-center gap-2.5 w-full min-w-0 sm:flex-1 ${
                  onOpenScraper && item.mode === 'new' ? 'cursor-pointer' : ''
                }`}
                onClick={item.mode === 'new' ? onOpenScraper : undefined}
              >
                {isRunning ? (
                  <Loader2
                    className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] animate-spin shrink-0 mt-0.5 sm:mt-0"
                    aria-hidden="true"
                  />
                ) : isQueued ? (
                  <Clock
                    className="w-4 h-4 text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] shrink-0 mt-0.5 sm:mt-0"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 mt-0.5 sm:mt-0 ${
                      isError
                        ? 'text-red-400 cream:text-[#B91C1C]'
                        : 'text-emerald-400 cream:text-[#15803D] neon-green:text-[#00E676]'
                    }`}
                    aria-hidden="true"
                  />
                )}

                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className={`text-xs sm:text-sm font-semibold leading-snug break-words ${
                      isError
                        ? 'text-[#FCA5A5] cream:text-[#991B1B]'
                        : isDone
                        ? 'text-[#86EFAC] cream:text-[#166534]'
                        : 'text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
                    }`}
                  >
                    {item.bookTitle}
                    {(isRunning || isQueued) && (
                      <span className="ml-2 font-normal text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] tabular-nums">
                        ({item.done} / {item.total} · %{pct})
                      </span>
                    )}
                  </div>
                  <div
                    className={`text-[11px] sm:text-xs leading-snug break-words ${
                      isError
                        ? 'text-[#FCA5A5]/90 cream:text-[#991B1B]/90'
                        : isDone
                        ? 'text-[#86EFAC]/85 cream:text-[#166534]/90'
                        : 'text-[#94A3B8] cream:text-[#5C5147] neon-green:text-[#8AA696]'
                    }`}
                  >
                    {isRunning ? (
                      <>
                        {item.host !== 'unknown' ? `${item.host} · ` : ''}
                        {typeof item.cooldownUntil === 'number' && item.cooldownUntil > nowMs ? (
                          <>
                            {item.savedCount > 0 ? `${item.savedCount} bölüm hazır · ` : ''}
                            {`Site hız sınırı — ${Math.max(
                              1,
                              Math.ceil((item.cooldownUntil - nowMs) / 1000)
                            )} sn sonra otomatik devam ediyor...`}
                          </>
                        ) : item.savedCount > 0 ? (
                          <>
                            {`${item.savedCount} bölüm kütüphanede hazır · `}
                            {item.currentTitle}
                          </>
                        ) : item.serverQueued ? (
                          item.currentTitle || 'Sunucu kuyruğunda sıra bekleniyor...'
                        ) : (
                          <>
                            {'İlk bölüm indiriliyor · '}
                            {item.currentTitle}
                          </>
                        )}
                      </>
                    ) : isQueued ? (
                      <>
                        {item.queueReason === 'same_host'
                          ? `Aynı site (${item.host}) sırası bekleniyor`
                          : 'Paralel indirme sırası bekleniyor (3/3 dolu)'}
                      </>
                    ) : isError ? (
                      item.errorMessage || 'İndirme sırasında hata oluştu.'
                    ) : (
                      `${item.savedCount} bölüm kütüphaneye eklendi${
                        item.failedCount > 0 ? ` · ${item.failedCount} eksik` : ''
                      }`
                    )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isRunning &&
                  item.serverQueued &&
                  typeof item.serverQueuedSince === 'number' &&
                  nowMs - item.serverQueuedSince >= 20_000 && (
                    <button
                      type="button"
                      disabled={resettingJobId === item.id}
                      onClick={() => void handleForceClearAndRestart(item.id)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-[#FDE68A] cream:bg-[#FEF3C7] cream:hover:bg-[#FDE68A] cream:border-amber-500/50 cream:text-[#78350F] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-60"
                    >
                      <RotateCcw
                        className={`w-3.5 h-3.5 ${resettingJobId === item.id ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>
                        {resettingJobId === item.id ? 'Sıfırlanıyor...' : 'Kuyruğu Sıfırla ve Başlat'}
                      </span>
                    </button>
                  )}

                {hasSavedChapters && onOpenBook && item.bookId && (
                  <button
                    type="button"
                    onClick={() => onOpenBook(item.bookId!)}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_0_14px_rgba(139,92,246,0.35)] transition-all whitespace-nowrap"
                  >
                    <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Şimdi Oku</span>
                  </button>
                )}

                {isRunning || isQueued ? (
                  <button
                    type="button"
                    onClick={() => (onStopJob ? onStopJob(item.id) : onStop())}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-[#FCA5A5] cream:bg-[#FEE2E2] cream:hover:bg-[#FECACA] cream:border-red-400/60 cream:text-[#991B1B] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                    <span>{isQueued ? 'İptal' : 'Durdur'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => (onDismissJob ? onDismissJob(item.id) : onDismiss())}
                    aria-label="Bildirimi kapat"
                    className="min-h-[38px] min-w-[38px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-white/85 cream:hover:bg-white neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#463C34] cream:hover:text-[#1A1512] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] inline-flex items-center justify-center transition-colors"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {isRunning && (
              <div className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#E2D8C8] neon-green:bg-[#070C0A] border border-[#2A2442]/60 cream:border-[#D6C9B4] neon-green:border-[#00E676]/25 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] rounded-full shadow-[0_0_10px_rgba(168,85,247,0.6)] transition-all duration-200"
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>
        );
      })}

      {canShowNotificationOptIn && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl bg-[#12101E]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0E1713]/90 border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/22 px-3.5 py-2.5">
          <div className="text-[11px] sm:text-xs text-[#CBD5E1] cream:text-[#463C34] neon-green:text-[#CCE0D4] min-w-0 leading-snug">
            İndirme yüzdesini ekran kapalıyken bile bildirim çubuğundan canlı takip edebilirsiniz.
          </div>
          <button
            type="button"
            disabled={requestingNotif}
            onClick={() => void handleEnableNotifications()}
            className="min-h-[36px] self-start sm:self-auto px-3 py-1.5 rounded-xl bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 cream:bg-[#7C3AED]/12 cream:hover:bg-[#7C3AED]/20 neon-green:bg-[#00E676]/15 neon-green:hover:bg-[#00E676]/25 border border-[#8B5CF6]/50 cream:border-[#7C3AED]/40 neon-green:border-[#00E676]/45 text-[#E2E8F0] cream:text-[#5B21B6] neon-green:text-[#E8F3EC] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Bell className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
            <span>{requestingNotif ? 'İsteniyor...' : 'Bildirimde Takip Et'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
