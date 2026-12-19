import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Languages,
  Loader2,
  Play,
  Square,
  Wrench,
  XCircle
} from 'lucide-react';
import type { Book, TranslationStyleId } from '../types';
import { buildAndDownloadBookEpub } from '../services/backgroundScraper';
import {
  getCachedAvailableTranslationModels,
  getSelectedTranslationModel,
  repairBrokenTranslations,
  scanBookBrokenTranslations,
  setSelectedTranslationModel,
  testTranslationApiConnection,
  verifyBookFullyTranslated,
  type ApiConnectionTestResult,
  type BrokenTranslationScanResult,
  type StartTranslationOptions,
  type TranslationJob,
  type TranslationScope
} from '../services/translationEngine';
import {
  DEFAULT_TRANSLATION_STYLE,
  getTranslationStyleProfile,
  TRANSLATION_STYLE_PROFILES
} from '../services/translationStyles';

interface TranslationPanelProps {
  book: Book;
  totalChaptersFallback: number;
  translationProgress: {
    done: number;
    total: number;
    faulty: number;
  };
  translationJob: TranslationJob | null;
  onStartTranslation: (
    bookId: string,
    translationStyle?: TranslationStyleId,
    options?: StartTranslationOptions
  ) => void;
  onStopTranslation: () => void;
  onResumeTranslation: (bookId: string, options?: StartTranslationOptions) => void;
  onUpdateDetails: (updates: {
    translationStyle?: TranslationStyleId;
    autoDownloadTranslatedEpub?: boolean;
  }) => Promise<void>;
  onAfterScan?: () => void;
  onShowToast?: (message: string, isError?: boolean) => void;
}

export function TranslationPanel({
  book,
  totalChaptersFallback,
  translationProgress,
  translationJob,
  onStartTranslation,
  onStopTranslation,
  onResumeTranslation,
  onUpdateDetails,
  onAfterScan,
  onShowToast
}: TranslationPanelProps) {
  const [scope, setScope] = useState<TranslationScope>('all');
  const [autoDownloadAfterTrans, setAutoDownloadAfterTrans] = useState<boolean>(
    Boolean(book.autoDownloadTranslatedEpub)
  );
  const [exportingTurkishEpub, setExportingTurkishEpub] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<BrokenTranslationScanResult | null>(null);

  const [testingApi, setTestingApi] = useState(false);
  const [apiTestResult, setApiTestResult] = useState<ApiConnectionTestResult | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>(() => getSelectedTranslationModel());
  const [availableModels, setAvailableModels] = useState<string[]>(() =>
    getCachedAvailableTranslationModels()
  );

  useEffect(() => {
    setAutoDownloadAfterTrans(Boolean(book.autoDownloadTranslatedEpub));
    setScanResult(null);
  }, [book.id, book.autoDownloadTranslatedEpub]);

  const isThisTranslating =
    translationJob?.status === 'translating' && translationJob.bookId === book.id;
  const isThisQueued =
    translationJob?.status === 'translating' &&
    translationJob.queuedBookIds.includes(book.id);
  const isThisPausedJob =
    translationJob?.status === 'paused' && translationJob.bookId === book.id;

  const doneCount = isThisTranslating ? translationJob.done : translationProgress.done;
  const totalCount = isThisTranslating
    ? translationJob.total
    : translationProgress.total || totalChaptersFallback;
  const transPct =
    totalCount > 0 ? Math.min(100, Math.round((doneCount / totalCount) * 100)) : 0;

  const isComplete =
    totalCount > 0 && doneCount >= totalCount && translationProgress.faulty === 0;
  const isPaused =
    !isThisTranslating &&
    (isThisPausedJob || (book.translationState?.status === 'paused' && !isComplete));
  const hasPartialProgress = doneCount > 0 && doneCount < totalCount;

  const activeStyle: TranslationStyleId = book.translationStyle || DEFAULT_TRANSLATION_STYLE;
  const activeProfile = getTranslationStyleProfile(activeStyle);
  const currentReadingChapterNo = Math.max(1, (book.currentChapterIndex || 0) + 1);

  const pauseErrorMsg =
    (isThisPausedJob ? translationJob.errorMessage : null) ||
    book.translationState?.lastError ||
    null;
  const pauseErrorDetail = isThisPausedJob ? translationJob.errorDetail : null;
  const pauseErrorCode = isThisPausedJob ? translationJob.errorCode : null;

  const showLiveStatusBox =
    isThisTranslating || (isPaused && (Boolean(pauseErrorMsg) || isThisPausedJob));

  const handleStartOrResume = () => {
    const startOpts: StartTranslationOptions = {
      scope,
      startFromChapterIndex: book.currentChapterIndex || 0,
      autoDownloadTranslatedEpub: autoDownloadAfterTrans,
      model: selectedModel
    };

    if ((hasPartialProgress || isPaused) && scope === (translationJob?.scope || 'all')) {
      onResumeTranslation(book.id, startOpts);
    } else {
      onStartTranslation(book.id, activeStyle, startOpts);
    }
  };

  const handleScanBroken = async () => {
    if (scanning || isThisTranslating) return;
    setScanning(true);
    try {
      const res = await scanBookBrokenTranslations(book.id);
      setScanResult(res);
      onAfterScan?.();
      if (res.faultyCount === 0) {
        onShowToast?.(
          res.scannedCount > 0
            ? `${res.scannedCount} çevrilmiş bölüm tarandı, bozuk/eksik çeviri bulunamadı.`
            : 'Henüz taranacak çevrilmiş bölüm bulunmuyor.'
        );
      } else {
        onShowToast?.(
          `${res.faultyCount} bozuk/eksik bölüm tespit edildi. Tek tıkla onarabilirsiniz.`
        );
      }
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Çeviriler taranırken bir hata oluştu.',
        true
      );
    } finally {
      setScanning(false);
    }
  };

  const handleRepairFaultyNow = () => {
    if (!scanResult || scanResult.faultyIndices.length === 0) return;
    const outcome = repairBrokenTranslations(book.id, scanResult.faultyIndices, activeStyle);
    if (outcome === 'started') {
      onShowToast?.(`${scanResult.faultyCount} sorunlu bölüm için onarım çevirisi başlatıldı.`);
    } else if (outcome === 'queued') {
      onShowToast?.(`${scanResult.faultyCount} sorunlu bölüm onarım sırasına alındı.`);
    }
    setScanResult(null);
  };

  const handleTestApi = async () => {
    if (testingApi) return;
    setTestingApi(true);
    setApiTestResult(null);
    try {
      const res = await testTranslationApiConnection(selectedModel);
      if (res.availableModels && res.availableModels.length > 0) {
        setAvailableModels(res.availableModels);
      }
      setApiTestResult(res);
    } finally {
      setTestingApi(false);
    }
  };

  const handleModelChange = (nextModel: string) => {
    setSelectedTranslationModel(nextModel);
    setSelectedModel(nextModel);
  };

  const modelDropdownOptions = Array.from(
    new Set([
      ...availableModels,
      ...(selectedModel && selectedModel !== 'auto' ? [selectedModel] : [])
    ])
  );

  const handleDownloadVerifiedTurkishEpub = async () => {
    if (exportingTurkishEpub) return;
    setExportingTurkishEpub(true);
    try {
      const verification = await verifyBookFullyTranslated(book.id);
      if (!verification.verified) {
        onShowToast?.(
          verification.reason ||
            'Tüm bölümler eksiksiz Türkçeye çevrilmeden EPUB oluşturulamaz.',
          true
        );
        return;
      }
      const filename = await buildAndDownloadBookEpub(book.id);
      onShowToast?.(`"${filename}" Türkçe EPUB cihazınıza indirildi.`);
    } catch (err) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Türkçe EPUB oluşturulamadı.',
        true
      );
    } finally {
      setExportingTurkishEpub(false);
    }
  };

  return (
    <div className="rounded-xl bg-[#12101E]/90 border border-[#2A2442] p-3.5 sm:p-4 space-y-3">
      {/* Header & Progress Counter */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Languages className="w-4 h-4 text-[#A855F7] shrink-0" aria-hidden="true" />
          <span className="text-xs sm:text-sm font-semibold text-[#E2E8F0]">
            Otomatik Türkçe Çeviri
          </span>
        </div>
        <span className="text-xs font-medium text-[#C4B5FD] tabular-nums">
          Çevrildi: {doneCount} / {totalCount} bölüm (%{transPct})
        </span>
      </div>

      {/* Progress Bar */}
      <div className="w-full h-1.5 rounded-full bg-[#09080E] border border-[#2A2442]/60 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            isPaused
              ? 'bg-amber-400'
              : isComplete
              ? 'bg-emerald-500'
              : 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] shadow-[0_0_10px_rgba(168,85,247,0.55)]'
          }`}
          style={{ width: `${Math.max(doneCount > 0 ? transPct : 0, 0)}%` }}
        />
      </div>

      {/* Live Status Box (active run, cooldown countdown, or transparent error) */}
      {showLiveStatusBox && (
        <div
          className={`rounded-lg px-3 py-2.5 border text-xs space-y-1.5 ${
            isThisTranslating && (translationJob?.cooldownRemainingSec || 0) > 0
              ? 'bg-amber-500/12 cream:bg-[#FEF3C7] border-amber-500/35 cream:border-amber-500/45 text-[#FDE68A] cream:text-[#78350F]'
              : isThisTranslating
              ? 'bg-[#0D0B16]/95 cream:bg-[#F5F0FF] neon-green:bg-[#0A1410] border-[#8B5CF6]/40 cream:border-[#7C3AED]/35 neon-green:border-[#00E676]/35 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
              : pauseErrorMsg
              ? 'bg-red-500/12 cream:bg-[#FEE2E2] border-red-500/35 cream:border-red-400/55 text-[#FCA5A5] cream:text-[#991B1B]'
              : 'bg-amber-500/12 cream:bg-[#FEF3C7] border-amber-500/35 cream:border-amber-500/45 text-[#FDE68A] cream:text-[#78350F]'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 font-medium">
              {isThisTranslating && (translationJob?.cooldownRemainingSec || 0) > 0 ? (
                <Clock className="w-3.5 h-3.5 text-amber-300 cream:text-[#B45309] shrink-0" aria-hidden="true" />
              ) : isThisTranslating ? (
                <Loader2 className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] animate-spin shrink-0" aria-hidden="true" />
              ) : pauseErrorMsg ? (
                <AlertTriangle className="w-3.5 h-3.5 text-red-400 cream:text-[#B91C1C] shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-amber-300 cream:text-[#B45309] shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">
                {isThisTranslating
                  ? translationJob?.statusDetail ||
                    `Bölüm ${(translationJob?.currentChapterIndex ?? 0) + 1}/${totalCount} · Parça ${translationJob?.currentChunkIndex || 1}/${translationJob?.totalChunks || 1} çevriliyor...`
                  : pauseErrorMsg ||
                    `Duraklatıldı (${doneCount}/${totalCount} bölüm tamamlandı)`}
              </span>
            </div>

            {isThisTranslating && (translationJob?.sessionTotal || 0) > 0 && (
              <span className="text-[11px] font-semibold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] tabular-nums shrink-0">
                Oturum: {translationJob?.sessionDone}/{translationJob?.sessionTotal}
              </span>
            )}
          </div>

          {isThisTranslating && (translationJob?.usedModel || translationJob?.activeKeyLabel) && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#94A3B8] cream:text-[#5C5147] neon-green:text-[#8AA696]">
              {translationJob?.usedModel && (
                <span className="font-mono font-medium text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF]">
                  {translationJob.usedModel}
                </span>
              )}
              {translationJob?.usedModel && translationJob?.activeKeyLabel && <span>·</span>}
              {translationJob?.activeKeyLabel && <span>{translationJob.activeKeyLabel}</span>}
            </div>
          )}

          {!isThisTranslating && (pauseErrorCode || pauseErrorDetail) && (
            <div className="text-[11px] text-red-200/85 cream:text-[#991B1B] font-mono break-words leading-snug">
              {pauseErrorCode ? `[${pauseErrorCode}] ` : ''}
              {pauseErrorDetail || ''}
            </div>
          )}
        </div>
      )}

      {/* Faulty chapters banner from DB */}
      {translationProgress.faulty > 0 && !scanResult && (
        <div className="rounded-lg bg-amber-500/12 cream:bg-[#FEF3C7] border border-amber-500/35 cream:border-amber-500/45 px-2.5 py-2 text-[11px] text-[#FDE68A] cream:text-[#78350F] flex items-center gap-1.5 leading-snug">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 cream:text-[#B45309] shrink-0" aria-hidden="true" />
          <span>
            {translationProgress.faulty} bölüm eksik veya hatalı olarak işaretli — onarıma hazır.
          </span>
        </div>
      )}

      {/* Style & Scope Selectors */}
      {!isComplete && (
        <div className="space-y-2.5 pt-0.5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="detail-translation-style"
                className="text-[11px] font-semibold text-[#94A3B8]"
              >
                Çeviri Üslubu
              </label>
              <select
                id="detail-translation-style"
                value={activeStyle}
                disabled={isThisTranslating}
                onChange={(e) =>
                  void onUpdateDetails({
                    translationStyle: e.target.value as TranslationStyleId
                  })
                }
                className="min-h-[34px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2.5 py-1 text-xs outline-none disabled:opacity-60"
              >
                {TRANSLATION_STYLE_PROFILES.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-[#94A3B8] leading-snug">{activeProfile.description}</p>
          </div>

          {/* Model Selector */}
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="detail-translation-model"
                className="text-[11px] font-semibold text-[#94A3B8]"
              >
                Çeviri Modeli
              </label>
              <select
                id="detail-translation-model"
                value={selectedModel}
                disabled={isThisTranslating}
                onChange={(e) => handleModelChange(e.target.value)}
                className="min-h-[34px] max-w-[230px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2.5 py-1 text-xs outline-none disabled:opacity-60"
              >
                <option value="auto">Otomatik (Çalışan İlk Model)</option>
                {modelDropdownOptions.map((modelName) => (
                  <option key={modelName} value={modelName}>
                    {modelName}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-[11px] text-[#94A3B8] leading-snug">
              {modelDropdownOptions.length > 0
                ? `${modelDropdownOptions.length} aktif model keşfedildi. Otomatik mod yoğunlukta Flash-Lite ve Gemma havuzuna anında geçer.`
                : 'Hesabınıza açık modelleri listelemek için "API Bağlantısını Test Et" düğmesini kullanabilirsiniz.'}
            </p>
          </div>

          {/* Scope Selector */}
          <div className="space-y-1">
            <span className="text-[11px] font-semibold text-[#94A3B8]">Çeviri Kapsamı</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#09080E] border border-[#2A2442]">
              <button
                type="button"
                disabled={isThisTranslating}
                onClick={() => setScope('all')}
                className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-60 ${
                  scope === 'all'
                    ? 'bg-[#8B5CF6]/25 text-[#F3E8FF] border border-[#8B5CF6]/50'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                }`}
              >
                Tüm Bölümler
              </button>
              <button
                type="button"
                disabled={isThisTranslating}
                onClick={() => setScope('next10')}
                className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-60 ${
                  scope === 'next10'
                    ? 'bg-[#8B5CF6]/25 text-[#F3E8FF] border border-[#8B5CF6]/50'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                }`}
              >
                Sıradaki +10 Bölüm
              </button>
            </div>
            {scope === 'next10' && (
              <p className="text-[11px] text-[#94A3B8]">
                Şu an okuduğunuz Böl. {currentReadingChapterNo} konumundan sonraki ilk 10 çevrilmemiş
                bölümü hızla Türkçeye çevirir.
              </p>
            )}
          </div>

          {(book.termDictionary?.length ?? 0) > 0 && (
            <div className="text-[11px] text-[#94A3B8]">
              Kayıtlı {book.termDictionary!.length} terim sözlüğü kuralı çeviride birebir
              uygulanacaktır.
            </div>
          )}

          <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer pt-0.5">
            <input
              type="checkbox"
              checked={autoDownloadAfterTrans}
              onChange={(e) => {
                const checked = e.target.checked;
                setAutoDownloadAfterTrans(checked);
                void onUpdateDetails({ autoDownloadTranslatedEpub: checked });
              }}
              className="w-4 h-4 rounded accent-[#8B5CF6]"
            />
            <span>Çeviri tamamen bitince Türkçe EPUB indir</span>
          </label>
        </div>
      )}

      {/* Primary Action Button */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {isThisTranslating ? (
          <button
            type="button"
            onClick={onStopTranslation}
            className="min-h-[42px] flex-1 px-4 py-2 rounded-xl bg-red-500/18 hover:bg-red-500/28 cream:bg-[#FEE2E2] cream:hover:bg-[#FECACA] border border-red-500/50 cream:border-red-400/55 text-xs sm:text-sm font-semibold text-red-200 cream:text-[#991B1B] inline-flex items-center justify-center gap-2 transition-colors"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            <span>Durdur</span>
          </button>
        ) : isThisQueued ? (
          <div className="min-h-[42px] flex-1 px-4 py-2 rounded-xl bg-[#8B5CF6]/15 cream:bg-[#F5F0FF] neon-green:bg-[#00E676]/14 border border-[#8B5CF6]/35 cream:border-[#7C3AED]/35 neon-green:border-[#00E676]/35 text-xs font-medium text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] inline-flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Çeviri Sırasında Bekliyor...</span>
          </div>
        ) : isComplete ? (
          <div className="w-full space-y-2">
            <div className="min-h-[38px] w-full px-3 py-1.5 rounded-xl bg-emerald-500/12 cream:bg-[#DCFCE7] border border-emerald-500/35 cream:border-emerald-500/45 text-xs font-semibold text-emerald-300 cream:text-[#166534] text-center flex items-center justify-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>Tüm bölümler Türkçeye çevrildi</span>
            </div>
            <button
              type="button"
              disabled={exportingTurkishEpub}
              onClick={() => void handleDownloadVerifiedTurkishEpub()}
              className="min-h-[40px] w-full px-4 py-2 rounded-xl bg-emerald-600/25 hover:bg-emerald-600/35 cream:bg-[#DCFCE7] cream:hover:bg-[#BBF7D0] disabled:opacity-55 border border-emerald-500/50 cream:border-emerald-500/50 text-xs sm:text-sm font-semibold text-emerald-200 cream:text-[#166534] inline-flex items-center justify-center gap-2 transition-colors"
            >
              {exportingTurkishEpub ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>EPUB Hazırlanıyor...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Türkçe EPUB İndir</span>
                </>
              )}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleStartOrResume}
            className="min-h-[42px] flex-1 px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6]/30 to-[#A855F7]/30 hover:from-[#8B5CF6]/42 hover:to-[#A855F7]/42 border border-[#8B5CF6]/60 text-xs sm:text-sm font-semibold text-[#F3E8FF] inline-flex items-center justify-center gap-2 shadow-[0_0_14px_rgba(139,92,246,0.22)] transition-all"
          >
            <Play className="w-3.5 h-3.5 fill-current text-[#C4B5FD]" />
            <span>
              {scope === 'next10'
                ? 'Sıradaki +10 Bölümü Çevir'
                : hasPartialProgress || isPaused
                ? 'Çeviriye Devam Et'
                : 'Çeviriyi Başlat'}
            </span>
          </button>
        )}
      </div>

      {/* Secondary Actions: Scan & Repair + Compact API Connection Test */}
      <div className="flex flex-col sm:flex-row gap-2">
        {(doneCount > 0 || translationProgress.faulty > 0) && (
          <button
            type="button"
            disabled={scanning || isThisTranslating}
            onClick={() => void handleScanBroken()}
            className="min-h-[38px] flex-1 px-3 py-1.5 rounded-xl bg-[#12101E]/85 cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9] neon-green:hover:bg-[#13201A] disabled:opacity-55 border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 hover:border-[#8B5CF6]/55 cream:hover:border-[#7C3AED]/45 neon-green:hover:border-[#00E676]/60 text-xs font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center justify-center gap-1.5 transition-colors"
          >
            {scanning ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                <span>Taranıyor...</span>
              </>
            ) : (
              <>
                <Wrench className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
                <span>Bozuk/Eksik Çevirileri Tara ve Onar</span>
              </>
            )}
          </button>
        )}

        <button
          type="button"
          disabled={testingApi}
          onClick={() => void handleTestApi()}
          className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#12101E]/85 cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9] neon-green:hover:bg-[#13201A] disabled:opacity-55 border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 hover:border-[#8B5CF6]/55 cream:hover:border-[#7C3AED]/45 neon-green:hover:border-[#00E676]/60 text-xs font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
        >
          {testingApi ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
              <span>Test Ediliyor...</span>
            </>
          ) : (
            <>
              <Activity className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
              <span>API Bağlantısını Test Et</span>
            </>
          )}
        </button>
      </div>

      {/* Scan Result Box */}
      {scanResult && (
        <div
          className={`rounded-lg px-3 py-2.5 border text-xs space-y-2 ${
            scanResult.faultyCount > 0
              ? 'bg-amber-500/12 cream:bg-[#FEF3C7] border-amber-500/40 cream:border-amber-500/45 text-[#FDE68A] cream:text-[#78350F]'
              : 'bg-emerald-500/12 cream:bg-[#DCFCE7] border-emerald-500/35 cream:border-emerald-500/45 text-[#86EFAC] cream:text-[#166534]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {scanResult.faultyCount > 0
                ? `${scanResult.scannedCount} bölüm tarandı · ${scanResult.faultyCount} bozuk/eksik bölüm bulundu`
                : `${scanResult.scannedCount} bölüm tarandı · Tüm çeviriler sağlıklı`}
            </span>
          </div>

          {scanResult.faultyCount > 0 && (
            <>
              <div className="max-h-24 overflow-y-auto space-y-1 text-[11px] text-[#FDE68A]/90 cream:text-[#92400E]">
                {scanResult.issues.slice(0, 8).map((item) => (
                  <div key={item.index} className="truncate">
                    · Böl. {item.index + 1}: {item.reason}
                  </div>
                ))}
                {scanResult.issues.length > 8 && (
                  <div className="text-[#FDE68A]/75 cream:text-[#92400E]/85">
                    +{scanResult.issues.length - 8} bölüm daha...
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={isThisTranslating}
                onClick={handleRepairFaultyNow}
                className="min-h-[36px] w-full px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 cream:bg-[#D97706] cream:hover:bg-[#B45309] border border-amber-400/50 cream:border-[#B45309] text-xs font-semibold text-[#FDE68A] cream:text-white inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>Sadece {scanResult.faultyCount} Sorunlu Bölümü Yeniden Çevir</span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Compact API Test Result Badge & Diagnostics */}
      {apiTestResult && (
        <div
          className={`rounded-lg px-3 py-2.5 border text-xs flex items-start gap-2 ${
            apiTestResult.ok
              ? 'bg-emerald-500/12 cream:bg-[#DCFCE7] border-emerald-500/35 cream:border-emerald-500/45 text-[#86EFAC] cream:text-[#166534]'
              : 'bg-red-500/12 cream:bg-[#FEE2E2] border-red-500/40 cream:border-red-400/55 text-[#FCA5A5] cream:text-[#991B1B]'
          }`}
        >
          {apiTestResult.ok ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 cream:text-[#15803D] neon-green:text-[#00E676] shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <XCircle className="w-4 h-4 text-red-400 cream:text-[#B91C1C] shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            {apiTestResult.ok ? (
              <>
                <div className="font-medium leading-snug">
                  Bağlantı başarılı · Aktif model:{' '}
                  <span className="font-mono text-emerald-300 cream:text-[#14532D] font-semibold">
                    {apiTestResult.workingModel || apiTestResult.model}
                  </span>
                  {typeof apiTestResult.latencyMs === 'number'
                    ? ` · ${apiTestResult.latencyMs} ms`
                    : ''}
                  {apiTestResult.keyLabel ? ` (${apiTestResult.keyLabel})` : ''}
                </div>
                {apiTestResult.diagnostics && apiTestResult.diagnostics.length > 1 && (
                  <div className="space-y-0.5 pt-1 border-t border-emerald-500/20 cream:border-emerald-600/25 text-[11px] font-mono text-[#86EFAC]/85 cream:text-[#166534]/90">
                    {apiTestResult.diagnostics.map((d, idx) => (
                      <div key={`${d.model}-${idx}`} className="break-words leading-snug">
                        <span>{d.model}</span>
                        <span
                          className={
                            d.status === 200
                              ? ' text-emerald-300 cream:text-[#15803D] font-semibold'
                              : ' text-amber-300 cream:text-[#B45309] font-semibold'
                          }
                        >
                          {' '}
                          [{d.status}]
                        </span>
                        {d.message ? <span className="opacity-85">: {d.message}</span> : null}
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="font-medium leading-snug">{apiTestResult.error}</div>
                {apiTestResult.diagnostics && apiTestResult.diagnostics.length > 0 ? (
                  <div className="space-y-1 pt-1 border-t border-red-500/25 cream:border-red-400/35 text-[11px] font-mono text-[#FCA5A5]/90 cream:text-[#991B1B]">
                    {apiTestResult.diagnostics.map((d, idx) => (
                      <div key={`${d.model}-${idx}`} className="break-words leading-snug">
                        <span className="text-red-100 cream:text-[#7F1D1D] font-semibold">{d.model}</span>
                        <span className="text-red-300 cream:text-[#B91C1C]"> [{d.status}]</span>
                        {d.message ? <span className="text-[#FCA5A5]/85 cream:text-[#991B1B]/90">: {d.message}</span> : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  (apiTestResult.code || apiTestResult.detail) && (
                    <div className="text-[11px] font-mono text-[#FCA5A5]/85 cream:text-[#991B1B] break-words">
                      {apiTestResult.code ? `[${apiTestResult.code}] ` : ''}
                      {apiTestResult.detail || ''}
                    </div>
                  )
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
