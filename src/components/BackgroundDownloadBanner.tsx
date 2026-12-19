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
import { generateNovelBookmarklet } from '../services/bookmarkletGenerator';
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

  useEffect(() => {
    if (!hasAnyServerQueued) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [hasAnyServerQueued]);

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

  const handleCopyBookmarkletForJob = async (rec: DownloadJobRecord, savedCount: number) => {
    const code = generateNovelBookmarklet({
      startChapter: Math.max(1, savedCount + 1),
      endChapter: rec.chapters.length > 0 ? rec.chapters.length : null
    });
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
            className="rounded-2xl border backdrop-blur-md p-3.5 sm:p-4 bg-amber-500/10 border-amber-500/40 space-y-2.5"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-xs sm:text-sm font-semibold text-amber-100 truncate flex items-center gap-1.5">
                  {isCloudflarePaused && (
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                  )}
                  <span className="truncate">
                    {isCloudflarePaused
                      ? `Cloudflare Engeli (Duraklatıldı): ${interrupted.bookTitle}`
                      : `Yarım Kalan İndirme: ${interrupted.bookTitle}`}
                  </span>
                </div>
                <div className="text-[11px] sm:text-xs text-amber-200/80 tabular-nums">
                  {counts.saved}/{counts.total} bölüm kaydedildi · {remaining} bölüm bekliyor (
                  {interrupted.host})
                </div>
                {interrupted.errorMessage && (
                  <div className="text-[11px] text-amber-200/80 leading-snug">
                    {interrupted.errorMessage}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isCloudflarePaused && (
                  <button
                    type="button"
                    onClick={() => void handleCopyBookmarkletForJob(interrupted, counts.saved)}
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
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-[#09080E] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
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
                    className="min-h-[38px] min-w-[38px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-[#94A3B8] hover:text-[#E2E8F0] inline-flex items-center justify-center transition-colors"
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
        const hasSavedChapters = Boolean(item.bookId && item.savedCount > 0);
        const pct = item.total > 0 ? Math.min(100, Math.round((item.done / item.total) * 100)) : 0;

        return (
          <div
            key={item.id}
            className={`rounded-2xl border backdrop-blur-md p-3.5 sm:p-4 space-y-2.5 ${
              isRunning
                ? 'bg-[#12101E]/85 border-[#8B5CF6]/50 shadow-[0_0_22px_rgba(139,92,246,0.2)]'
                : isQueued
                ? 'bg-[#12101E]/80 border-[#2A2442]'
                : item.status === 'error'
                ? 'bg-[#26121A]/90 border-red-500/40'
                : 'bg-emerald-500/10 border-emerald-500/30'
            }`}
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div
                className={`flex items-center gap-2.5 min-w-0 flex-1 ${
                  onOpenScraper && item.mode === 'new' ? 'cursor-pointer' : ''
                }`}
                onClick={item.mode === 'new' ? onOpenScraper : undefined}
              >
                {isRunning ? (
                  <Loader2
                    className="w-4 h-4 text-[#A855F7] animate-spin shrink-0"
                    aria-hidden="true"
                  />
                ) : isQueued ? (
                  <Clock className="w-4 h-4 text-[#C4B5FD] shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2
                    className={`w-4 h-4 shrink-0 ${
                      item.status === 'error' ? 'text-red-400' : 'text-emerald-400'
                    }`}
                    aria-hidden="true"
                  />
                )}

                <div className="min-w-0">
                  <div className="text-xs sm:text-sm font-semibold text-[#E2E8F0] truncate">
                    {item.bookTitle}
                    {(isRunning || isQueued) && (
                      <span className="ml-2 font-normal text-[#C4B5FD] tabular-nums">
                        ({item.done} / {item.total} · %{pct})
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] sm:text-xs text-[#94A3B8] truncate">
                    {isRunning ? (
                      <>
                        {item.host !== 'unknown' ? `${item.host} · ` : ''}
                        {item.savedCount > 0 ? (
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
                    ) : item.status === 'error' ? (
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
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-60"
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
                    className="min-h-[38px] px-3 py-1.5 rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-300 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                    <span>{isQueued ? 'İptal' : 'Durdur'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => (onDismissJob ? onDismissJob(item.id) : onDismiss())}
                    aria-label="Bildirimi kapat"
                    className="min-h-[38px] min-w-[38px] rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-[#94A3B8] hover:text-[#E2E8F0] inline-flex items-center justify-center transition-colors"
                  >
                    <X className="w-4 h-4" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {isRunning && (
              <div className="w-full h-1.5 rounded-full bg-[#09080E] border border-[#2A2442]/60 overflow-hidden">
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
        <div className="flex items-center justify-between gap-3 rounded-xl bg-[#12101E]/85 border border-[#2A2442] px-3.5 py-2.5">
          <div className="text-[11px] sm:text-xs text-[#CBD5E1] min-w-0">
            İndirme yüzdesini ekran kapalıyken bile bildirim çubuğundan canlı takip edebilirsiniz.
          </div>
          <button
            type="button"
            disabled={requestingNotif}
            onClick={() => void handleEnableNotifications()}
            className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 border border-[#8B5CF6]/50 text-[#E2E8F0] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Bell className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
            <span>{requestingNotif ? 'İsteniyor...' : 'Bildirimde Takip Et'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
