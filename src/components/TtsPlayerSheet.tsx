import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AudioLines,
  Bell,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  HardDrive,
  Headphones,
  Loader2,
  Moon,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  SkipBack,
  SkipForward,
  Sliders,
  Smartphone,
  Square,
  Trash2,
  Volume2,
  X
} from 'lucide-react';
import { getGlobalTtsSnapshot } from '../services/globalTts';
import {
  clearOfflineAudioCache,
  getCachedChaptersList,
  getOfflineAudioStats,
  getOfflineDownloadSnapshot,
  isCloudVoiceForOfflineCache,
  removeCachedChapter,
  startOfflineChaptersDownload,
  stopOfflineChaptersDownload,
  subscribeOfflineAudioCache,
  subscribeOfflineDownload,
  type AutoCacheNext3Status,
  type CachedChaptersListResult,
  type OfflineAudioStats,
  type OfflineDownloadProgress
} from '../services/offlineAudioCache';
import {
  getShakeSettings,
  requestDeviceMotionPermissionIfNeeded,
  saveShakeSettings,
  subscribeShakeSettings,
  type ShakeSensitivity,
  type ShakeSettings
} from '../services/shakeDetector';
import {
  AI_TURKISH_VOICES,
  FREE_CLOUD_VOICE_ID,
  FREE_CLOUD_VOICE_LABEL,
  PITCH_PROFILES,
  SUPPORTED_RATES
} from '../services/tts';
import type { PitchProfileId, TtsStatus } from '../types';
import { useBackHistory } from '../utils/backHistory';
import {
  useBookCoverPalette,
  useDynamicAtmosphereEnabled
} from '../utils/bookPalette';
import { useAppTheme } from '../utils/theme';

export type SleepTimerMode = 'off' | '15' | '30' | '45' | 'chapter';

interface TtsPlayerSheetProps {
  visible: boolean;
  expanded: boolean;
  barsHidden?: boolean;
  bottomOffsetClass?: string;
  isOled: boolean;
  coverSrc?: string | null;
  bookTitle: string;
  chapterTitle: string;
  ttsStatus: TtsStatus;
  currentSentenceIndex: number;
  totalSentences: number;
  elapsedSec: number;
  totalSec: number;
  ttsRate: number;
  ttsPitch: PitchProfileId;
  ttsVoiceURI: string;
  ttsVoices: SpeechSynthesisVoice[];
  dialogueSeparation: boolean;
  dialogueVoiceURI: string;
  headphoneProtect: boolean;
  volumeNormalize: boolean;
  notificationPanelEnabled: boolean;
  notificationApiSupported: boolean;
  sleepTimerMode: SleepTimerMode;
  sleepRemainingSec: number;
  chapterEndSleepCheckEnabled: boolean;
  chapterEndChimeEnabled: boolean;
  wakeCheckActive: boolean;
  wakeCheckRemainingSec: number;
  wakeCheckNextChapterTitle: string | null;
  autoCacheNext3Enabled: boolean;
  autoCacheStatus: AutoCacheNext3Status;
  canPrevChapter: boolean;
  canNextChapter: boolean;
  canOpenActiveBook?: boolean;
  viewingBookTitle?: string | null;
  onExpand: () => void;
  onCollapse: () => void;
  onCloseMini: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeekToSentence: (sentenceIndex: number) => void;
  onSeekByWords: (deltaWords: number) => void;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  onChangeRate: (rate: number) => void;
  onChangePitch: (pitch: PitchProfileId) => void;
  onChangeVoice: (voiceURI: string) => void;
  onToggleDialogueSeparation: () => void;
  onChangeDialogueVoice: (voiceURI: string) => void;
  onToggleHeadphoneProtect: () => void;
  onToggleVolumeNormalize: () => void;
  onToggleNotificationPanel: () => void;
  onChangeSleepTimer: (mode: SleepTimerMode) => void;
  onToggleChapterEndSleepCheck: () => void;
  onToggleChapterEndChime: () => void;
  onToggleAutoCacheNext3: () => void;
  onConfirmWakeCheck: () => void;
  onCancelWakeCheck: () => void;
  onOpenActiveBook?: () => void;
  onSwitchToViewingBook?: () => void;
  onOpenPronunciationRules: () => void;
}

function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function TtsPlayerSheet({
  visible,
  expanded,
  barsHidden = false,
  bottomOffsetClass = 'bottom-[calc(64px+var(--safe-bottom))]',
  isOled,
  coverSrc = null,
  bookTitle,
  chapterTitle,
  ttsStatus,
  currentSentenceIndex,
  totalSentences,
  elapsedSec,
  totalSec,
  ttsRate,
  ttsPitch,
  ttsVoiceURI,
  ttsVoices,
  dialogueSeparation,
  dialogueVoiceURI,
  headphoneProtect,
  volumeNormalize,
  notificationPanelEnabled,
  notificationApiSupported,
  sleepTimerMode,
  sleepRemainingSec,
  chapterEndSleepCheckEnabled,
  chapterEndChimeEnabled,
  wakeCheckActive,
  wakeCheckRemainingSec,
  wakeCheckNextChapterTitle,
  autoCacheNext3Enabled,
  autoCacheStatus,
  canPrevChapter,
  canNextChapter,
  canOpenActiveBook = false,
  viewingBookTitle = null,
  onExpand,
  onCollapse,
  onCloseMini,
  onTogglePlay,
  onStop,
  onSeekToSentence,
  onSeekByWords,
  onPrevChapter,
  onNextChapter,
  onChangeRate,
  onChangePitch,
  onChangeVoice,
  onToggleDialogueSeparation,
  onChangeDialogueVoice,
  onToggleHeadphoneProtect,
  onToggleVolumeNormalize,
  onToggleNotificationPanel,
  onChangeSleepTimer,
  onToggleChapterEndSleepCheck,
  onToggleChapterEndChime,
  onToggleAutoCacheNext3,
  onConfirmWakeCheck,
  onCancelWakeCheck,
  onOpenActiveBook,
  onSwitchToViewingBook,
  onOpenPronunciationRules
}: TtsPlayerSheetProps) {
  const [appTheme] = useAppTheme();
  const dynamicAtmosphereEnabled = useDynamicAtmosphereEnabled();
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [speedPickerOpen, setSpeedPickerOpen] = useState(false);
  const [scrubSentenceIdx, setScrubSentenceIdx] = useState<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [coverImgFailed, setCoverImgFailed] = useState(false);

  useEffect(() => {
    setCoverImgFailed(false);
  }, [coverSrc]);

  const effectiveCoverSrc = coverSrc && !coverImgFailed ? coverSrc : null;
  const coverPalette = useBookCoverPalette(effectiveCoverSrc, appTheme, {
    enabled: dynamicAtmosphereEnabled && visible,
    seedTitle: bookTitle
  });

  const sheetHaloOpacities = useMemo(() => {
    switch (appTheme) {
      case 'oled':
        return { primary: 0.16, secondary: 0.09 };
      case 'cream':
        return { primary: 0.12, secondary: 0.07 };
      case 'neon-green':
        return { primary: 0.16, secondary: 0.10 };
      case 'oblivion':
      default:
        return { primary: 0.22, secondary: 0.14 };
    }
  }, [appTheme]);

  const trackRef = useRef<HTMLDivElement>(null);
  const sheetDialogRef = useRef<HTMLDivElement>(null);
  const optionsDialogRef = useRef<HTMLDivElement>(null);
  const onCollapseRef = useRef(onCollapse);
  onCollapseRef.current = onCollapse;
  const sheetDragStartYRef = useRef<number | null>(null);
  const isSeekingRef = useRef(false);
  const wakeConfirmFiredRef = useRef(false);
  const wakeCheckShownAtRef = useRef(0);

  // Close sub-menus cleanly if sheet collapses or hides
  useEffect(() => {
    if (!visible || !expanded) {
      setOptionsOpen(false);
      setSpeedPickerOpen(false);
      setDragOffsetY(0);
    }
  }, [visible, expanded]);

  // Escape key closes options -> speed picker -> expanded player sheet cleanly
  useEffect(() => {
    if (!visible || !expanded) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;

      const anchorDialog = optionsDialogRef.current || sheetDialogRef.current;
      if (anchorDialog) {
        const openDialogs = document.querySelectorAll(
          '[role="dialog"][aria-modal="true"]:not([aria-hidden="true"]), [role="alertdialog"][aria-modal="true"]:not([aria-hidden="true"])'
        );
        for (const dialog of Array.from(openDialogs)) {
          if (dialog === sheetDialogRef.current || dialog === optionsDialogRef.current) {
            continue;
          }
          if (anchorDialog.compareDocumentPosition(dialog) & Node.DOCUMENT_POSITION_FOLLOWING) {
            return;
          }
        }
      }

      e.preventDefault();
      e.stopPropagation();

      if (optionsOpen) {
        setOptionsOpen(false);
      } else if (speedPickerOpen) {
        setSpeedPickerOpen(false);
      } else {
        onCollapseRef.current();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [expanded, optionsOpen, speedPickerOpen, visible]);

  useEffect(() => {
    if (wakeCheckActive) {
      wakeCheckShownAtRef.current = Date.now();
    } else {
      wakeConfirmFiredRef.current = false;
      wakeCheckShownAtRef.current = 0;
    }
  }, [wakeCheckActive]);

  // Register History Back entries for sub-menus & expanded sheet
  useBackHistory('tts-speed-picker', Boolean(visible && expanded && speedPickerOpen), () => {
    setSpeedPickerOpen(false);
  });

  useBackHistory('tts-options-menu', Boolean(visible && expanded && optionsOpen), () => {
    setOptionsOpen(false);
  });

  useBackHistory('tts-player-sheet', Boolean(visible && expanded), () => {
    onCollapse();
  });

  const [shakeSettings, setShakeSettings] = useState<ShakeSettings>(() => getShakeSettings());

  useEffect(() => {
    if (!optionsOpen) return;
    setShakeSettings(getShakeSettings());
    return subscribeShakeSettings(() => {
      setShakeSettings(getShakeSettings());
    });
  }, [optionsOpen]);

  const handleToggleShakeEnabled = () => {
    const nextEnabled = !shakeSettings.enabled;
    const updated = saveShakeSettings({ enabled: nextEnabled });
    setShakeSettings(updated);
    if (nextEnabled) {
      void requestDeviceMotionPermissionIfNeeded();
    }
  };

  const handleChangeShakeSensitivity = (sensitivity: ShakeSensitivity) => {
    const updated = saveShakeSettings({ sensitivity });
    setShakeSettings(updated);
  };

  const [offlineChapterCount, setOfflineChapterCount] = useState<5 | 10 | 25>(10);
  const [offlineStats, setOfflineStats] = useState<OfflineAudioStats>(() =>
    getOfflineAudioStats(getGlobalTtsSnapshot().session?.bookId)
  );
  const [cachedChaptersList, setCachedChaptersList] = useState<CachedChaptersListResult>(() =>
    getCachedChaptersList(getGlobalTtsSnapshot().session?.bookId)
  );
  const [cachedListExpanded, setCachedListExpanded] = useState(false);
  const [removingChapterId, setRemovingChapterId] = useState<string | null>(null);
  const [offlineDownload, setOfflineDownload] = useState<OfflineDownloadProgress>(() =>
    getOfflineDownloadSnapshot()
  );
  const [clearingAudioCache, setClearingAudioCache] = useState(false);
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!optionsOpen) return;
    const syncStats = () => {
      const activeBookId = getGlobalTtsSnapshot().session?.bookId ?? null;
      setOfflineStats(getOfflineAudioStats(activeBookId));
      setCachedChaptersList(getCachedChaptersList(activeBookId));
    };
    syncStats();
    setOfflineDownload(getOfflineDownloadSnapshot());
    const unsubCache = subscribeOfflineAudioCache(syncStats);
    const unsubDl = subscribeOfflineDownload(() => {
      setOfflineDownload(getOfflineDownloadSnapshot());
      syncStats();
    });
    return () => {
      unsubCache();
      unsubDl();
    };
  }, [optionsOpen]);

  const isCloudVoiceSelected = isCloudVoiceForOfflineCache(ttsVoiceURI);

  const handleStartOfflineDownload = () => {
    setOfflineNotice(null);
    const snap = getGlobalTtsSnapshot();
    const session = snap.session;
    if (!session || !session.chaptersList || session.chaptersList.length === 0) {
      setOfflineNotice('Önce bir kitabın bölümünü sesli oynatıcıda açın.');
      return;
    }
    if (!isCloudVoiceForOfflineCache(ttsVoiceURI)) {
      setOfflineNotice('Çevrimdışı ses hazırlamak için Bulut veya Yapay Zeka sesi seçmelisiniz.');
      return;
    }
    startOfflineChaptersDownload({
      bookId: session.bookId,
      chapters: session.chaptersList,
      startChapterIndex: Math.max(0, session.chapterIndex),
      maxCount: offlineChapterCount,
      voiceSettings: {
        voiceURI: ttsVoiceURI,
        pitchProfile: ttsPitch,
        dialogueSeparation,
        dialogueVoiceURI
      }
    });
  };

  const handleStopOfflineDownload = () => {
    stopOfflineChaptersDownload();
  };

  const handleRemoveCachedChapter = async (targetBookId: string, chapterId: string) => {
    if (removingChapterId) return;
    setRemovingChapterId(chapterId);
    setOfflineNotice(null);
    try {
      await removeCachedChapter(targetBookId, chapterId);
      const activeBookId = getGlobalTtsSnapshot().session?.bookId ?? null;
      setOfflineStats(getOfflineAudioStats(activeBookId));
      setCachedChaptersList(getCachedChaptersList(activeBookId));
    } finally {
      setRemovingChapterId(null);
    }
  };

  const handleClearOfflineAudioCache = async () => {
    if (clearingAudioCache) return;
    setClearingAudioCache(true);
    setOfflineNotice(null);
    try {
      if (offlineDownload.running) {
        stopOfflineChaptersDownload();
      }
      await clearOfflineAudioCache();
      const activeBookId = getGlobalTtsSnapshot().session?.bookId ?? null;
      setOfflineStats(getOfflineAudioStats(activeBookId));
      setCachedChaptersList(getCachedChaptersList(activeBookId));
      setCachedListExpanded(false);
      setOfflineNotice('Ses önbelleği temizlendi.');
    } finally {
      setClearingAudioCache(false);
    }
  };

  const formatMbTurkish = (bytes: number): string => {
    const mb = Math.max(0, bytes) / (1024 * 1024);
    if (mb < 0.05) return '0,1 MB';
    if (mb < 10) return `${mb.toFixed(1).replace('.', ',')} MB`;
    return `${Math.round(mb)} MB`;
  };

  const offlineUsedMb = offlineStats.totalBytes / (1024 * 1024);
  const offlineMaxMb = Math.round(offlineStats.maxBytes / (1024 * 1024));
  const offlineUsedMbLabel =
    offlineUsedMb < 0.05
      ? '0 MB'
      : offlineUsedMb < 10
        ? `${offlineUsedMb.toFixed(1).replace('.', ',')} MB`
        : `${Math.round(offlineUsedMb)} MB`;
  const offlineUsagePct = Math.min(
    100,
    Math.max(0, (offlineStats.totalBytes / Math.max(1, offlineStats.maxBytes)) * 100)
  );
  const offlineDownloadPct =
    offlineDownload.totalChapters > 0
      ? Math.min(
          100,
          Math.max(
            2,
            Math.round(
              ((offlineDownload.completedChapters +
                (offlineDownload.totalChunksInChapter > 0
                  ? offlineDownload.currentChunk / offlineDownload.totalChunksInChapter
                  : 0)) /
                offlineDownload.totalChapters) *
                100
            )
          )
        )
      : 0;

  const safeTotal = Math.max(1, totalSentences);
  const activeIdx =
    scrubSentenceIdx !== null
      ? Math.max(0, Math.min(safeTotal - 1, scrubSentenceIdx))
      : Math.max(0, Math.min(safeTotal - 1, currentSentenceIndex));

  const progressPct = useMemo(() => {
    if (totalSentences <= 1) return ttsStatus === 'playing' ? 100 : 0;
    return Math.min(100, Math.max(0, (activeIdx / (totalSentences - 1)) * 100));
  }, [activeIdx, totalSentences, ttsStatus]);

  const displayedElapsedSec = useMemo(() => {
    if (scrubSentenceIdx === null || totalSentences <= 1) return elapsedSec;
    return Math.round((activeIdx / (totalSentences - 1)) * totalSec);
  }, [activeIdx, elapsedSec, scrubSentenceIdx, totalSec, totalSentences]);

  const computeSentenceFromClientX = (clientX: number): number => {
    const track = trackRef.current;
    if (!track || totalSentences <= 1) return 0;
    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(ratio * (totalSentences - 1));
  };

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    isSeekingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    setScrubSentenceIdx(computeSentenceFromClientX(e.clientX));
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isSeekingRef.current) return;
    setScrubSentenceIdx(computeSentenceFromClientX(e.clientX));
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isSeekingRef.current) return;
    isSeekingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const finalIdx = computeSentenceFromClientX(e.clientX);
    setScrubSentenceIdx(null);
    onSeekToSentence(finalIdx);
  };

  const handleTrackPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isSeekingRef.current) return;
    isSeekingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setScrubSentenceIdx(null);
  };

  const handleSheetDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, [data-no-drag="true"]')) {
      return;
    }
    sheetDragStartYRef.current = e.clientY;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleSheetDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (sheetDragStartYRef.current === null) return;
    const dy = Math.max(0, e.clientY - sheetDragStartYRef.current);
    setDragOffsetY(dy);
  };

  const handleSheetDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (sheetDragStartYRef.current === null) return;
    const dy = Math.max(0, e.clientY - sheetDragStartYRef.current);
    sheetDragStartYRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDragOffsetY(0);
    if (dy > 55) {
      onCollapse();
    }
  };

  const handleSheetDragCancel = () => {
    if (sheetDragStartYRef.current === null) return;
    sheetDragStartYRef.current = null;
    setDragOffsetY(0);
  };

  const handleWakeCheckTouch = (e: React.SyntheticEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.target as HTMLElement | null;
    if (target?.closest('[data-wake-stop="true"]')) return;
    if (Date.now() - wakeCheckShownAtRef.current < 350) return;
    if (wakeConfirmFiredRef.current) return;
    wakeConfirmFiredRef.current = true;
    onConfirmWakeCheck();
  };

  const wakeCheckOverlay =
    wakeCheckActive && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="alertdialog"
            aria-modal="true"
            aria-live="assertive"
            aria-label="Bölüm sonu uyku kontrolü"
            data-wake-confirm="true"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={handleWakeCheckTouch}
            className="fixed inset-0 w-screen h-screen z-[9999] bg-[#06050A] cream:bg-[#F5EFE4] neon-green:bg-[#050907] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex flex-col items-center justify-center px-6 py-10 text-center select-none touch-none cursor-pointer"
          >
            <div className="max-w-md w-full flex flex-col items-center gap-6 pointer-events-none">
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#12101B] cream:bg-[#FBF7F0] neon-green:bg-[#0E1713] border border-[#241F36] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#948CA8] cream:text-[#6B6056] neon-green:text-[#8AA696] text-xs font-medium tracking-wide">
                <Moon className="w-3.5 h-3.5 text-[#8B7AB8] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
                <span>Bölüm Sonu Uyku Kontrolü</span>
              </div>

              <div className="w-44 h-44 sm:w-52 sm:h-52 rounded-full bg-[#0D0B14] cream:bg-[#FBF7F0] neon-green:bg-[#0B120F] border-2 border-[#252038] cream:border-[#E2D8C8] neon-green:border-[#00E676]/30 flex flex-col items-center justify-center shadow-[0_0_40px_rgba(0,0,0,0.65)] cream:shadow-[0_12px_32px_rgba(36,30,26,0.1)] neon-green:shadow-[0_0_40px_rgba(0,230,118,0.12)]">
                <span className="text-7xl sm:text-8xl font-bold leading-none tabular-nums text-[#D8D0EC] cream:text-[#241E1A] neon-green:text-[#00E676]">
                  {wakeCheckRemainingSec}
                </span>
                <span className="mt-2 text-xs font-medium uppercase tracking-widest text-[#7E7696] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                  saniye
                </span>
              </div>

              <div className="space-y-2.5">
                <p className="text-lg sm:text-xl font-semibold text-[#E2DCF2] cream:text-[#241E1A] neon-green:text-[#E8F3EC] leading-snug">
                  Devam etmek için ekranın herhangi bir yerine dokunun
                </p>
                <p className="text-xs sm:text-sm text-[#867E9E] cream:text-[#5B5046] neon-green:text-[#8AA696] leading-relaxed">
                  Sonraki bölüm: {wakeCheckNextChapterTitle || 'Sonraki Bölüm'}
                </p>
                <p className="text-[11px] text-[#6E6785] cream:text-[#786C60] neon-green:text-[#6B8778] leading-snug">
                  Kulaklık veya kilit ekranındaki Oynat / Sonraki tuşuyla da onaylayabilirsiniz
                </p>
              </div>

              <button
                type="button"
                data-wake-stop="true"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onCancelWakeCheck();
                }}
                className="mt-4 pointer-events-auto inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-[#161322] hover:bg-[#1E1A2E] cream:bg-[#FBF7F0] cream:hover:bg-[#EAE1D2] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] active:scale-[0.98] border border-[#2C2642] cream:border-[#D8CCB8] neon-green:border-[#00E676]/30 text-sm font-medium text-[#CBD5E1] cream:text-[#241E1A] neon-green:text-[#E8F3EC] transition-all cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 text-[#948CA8] cream:text-[#6B6056] neon-green:text-[#00E676]" aria-hidden="true" />
                <span>Durdur ve Kapat</span>
              </button>
            </div>
          </div>,
          document.body
        )
      : null;

  if (!visible) return wakeCheckOverlay;

  // Mini-player mode (docked slim bar floating cleanly above active bottom navigation/footer)
  if (!expanded) {
    const hideForReaderBars = barsHidden && !wakeCheckActive;
    return (
      <>
        {wakeCheckOverlay}
        <div
          className={`fixed left-0 right-0 ${bottomOffsetClass} z-35 px-3.5 sm:px-5 pb-1.5 pointer-events-none transition-transform duration-250 ${
            hideForReaderBars ? 'translate-y-[220%]' : 'translate-y-0'
          }`}
        >
          <div className="pointer-events-auto w-full max-w-[700px] mx-auto space-y-2">

          <div
            className={`w-full rounded-2xl border overflow-hidden backdrop-blur-xl backdrop-saturate-150 transition-all ${
              isOled
                ? 'bg-[#08080C]/86 border-white/14 shadow-[0_12px_32px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.08)]'
                : 'bg-[#140E22]/82 border-[#8B5CF6]/35 shadow-[0_12px_34px_rgba(0,0,0,0.58),0_0_22px_rgba(139,92,246,0.18),inset_0_1px_0_rgba(196,181,253,0.14)]'
            } cream:bg-[#FBF7F0]/86 cream:border-[#DDD0BC]/95 cream:shadow-[0_12px_32px_rgba(36,30,26,0.14),inset_0_1px_0_rgba(255,255,255,0.8)] neon-green:bg-[#0A1410]/84 neon-green:border-[#00E676]/28 neon-green:shadow-[0_12px_34px_rgba(0,0,0,0.72),0_0_22px_rgba(0,230,118,0.14),inset_0_1px_0_rgba(0,230,118,0.16)]`}
            style={
              coverPalette
                ? {
                    borderColor: `rgba(${coverPalette.primaryRgb}, ${
                      appTheme === 'cream' ? 0.34 : 0.42
                    })`,
                    boxShadow:
                      appTheme === 'cream'
                        ? `0 12px 30px rgba(36, 30, 26, 0.13), 0 0 18px rgba(${coverPalette.primaryRgb}, 0.15), inset 0 1px 0 rgba(255,255,255,0.8)`
                        : `0 12px 34px rgba(0, 0, 0, ${
                            isOled ? '0.85' : '0.6'
                          }), 0 0 22px rgba(${coverPalette.primaryRgb}, ${
                            isOled ? 0.18 : 0.24
                          }), inset 0 1px 0 rgba(${coverPalette.primaryRgb}, 0.16)`
                  }
                : undefined
            }
            role="region"
            aria-label="Sesli Okuma Mini Oynatıcı"
          >
            {/* Top thin progress bar */}
            <div className="w-full h-[2.5px] bg-white/10 cream:bg-[#DFD4C2]/80 neon-green:bg-[#00E676]/14">
              <div
                className="h-full bg-gradient-to-r from-[#7C3AED] to-[#A855F7] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] transition-all duration-200"
                style={{
                  width: `${progressPct}%`,
                  ...(coverPalette
                    ? {
                        backgroundImage: `linear-gradient(90deg, ${coverPalette.accentHex}, ${coverPalette.secondaryHex})`
                      }
                    : {})
                }}
              />
            </div>

            <div className="px-2.5 sm:px-3 py-2 flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={onExpand}
                aria-label="Ses oynatıcıyı büyüt"
                className="flex-1 min-w-0 min-h-[40px] flex items-center gap-2.5 text-left rounded-xl px-1.5 hover:bg-white/8 cream:hover:bg-[#241E1A]/6 neon-green:hover:bg-[#00E676]/10 transition-colors"
              >
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 border ${
                    ttsStatus === 'playing'
                      ? 'bg-[#8B5CF6]/25 border-[#A855F7]/70 text-[#DDD6FE] shadow-[0_0_12px_rgba(139,92,246,0.45)] cream:bg-[#7C3AED]/14 cream:border-[#7C3AED]/45 cream:text-[#6D28D9] cream:shadow-none neon-green:bg-[#00E676]/18 neon-green:border-[#00E676]/60 neon-green:text-[#00E676] neon-green:shadow-[0_0_12px_rgba(0,230,118,0.3)]'
                      : 'bg-white/8 border-white/14 text-[#C4B5FD] cream:bg-[#F3EDE2]/90 cream:border-[#DDD0BC] cream:text-[#7C3AED] neon-green:bg-[#00E676]/10 neon-green:border-[#00E676]/28 neon-green:text-[#00E676]'
                  }`}
                >
                  <Headphones className="w-4 h-4" aria-hidden="true" />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-[#F1F5F9] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                    {chapterTitle || bookTitle}
                  </div>
                  <div className="text-[11px] text-[#94A3B8] cream:text-[#5C5147] neon-green:text-[#8AA696] tabular-nums flex items-center gap-1.5 truncate">
                    <span className="truncate max-w-[110px] sm:max-w-[160px] text-[#CBD5E1] cream:text-[#3E352D] neon-green:text-[#B8D2C3]">
                      {bookTitle}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="shrink-0">
                      {formatMmSs(displayedElapsedSec)} / {formatMmSs(totalSec)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="shrink-0">{ttsRate}x</span>
                    {sleepTimerMode !== 'off' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] shrink-0">
                          {sleepTimerMode === 'chapter' ? 'Bölüm sonu' : formatMmSs(sleepRemainingSec)}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </button>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onSeekByWords(-12)}
                  aria-label="Geri sar (~12 kelime)"
                  title="Geri Sar (~12 kelime / 1 cümlecik)"
                  className="w-8 h-8 rounded-full bg-white/8 hover:bg-white/14 cream:bg-[#241E1A]/6 cream:hover:bg-[#241E1A]/12 neon-green:bg-[#00E676]/10 neon-green:hover:bg-[#00E676]/20 border border-white/12 cream:border-[#D8CCB8] neon-green:border-[#00E676]/28 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex items-center justify-center transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  aria-label={ttsStatus === 'playing' ? 'Duraklat' : 'Oynat'}
                  className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:hover:from-[#2DD4BF] neon-green:hover:to-[#00E676] text-white neon-green:text-[#04130B] flex items-center justify-center shadow-[0_0_16px_rgba(139,92,246,0.48)] cream:shadow-[0_4px_14px_rgba(124,58,237,0.32)] neon-green:shadow-[0_0_16px_rgba(0,230,118,0.48)] active:scale-95 transition-all"
                >
                  {ttsStatus === 'playing' ? (
                    <Pause className="w-4 h-4 fill-current" />
                  ) : (
                    <Play className="w-4 h-4 fill-current ml-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onSeekByWords(12)}
                  aria-label="İleri sar (~12 kelime)"
                  title="İleri Sar (~12 kelime / 1 cümlecik)"
                  className="w-8 h-8 rounded-full bg-white/8 hover:bg-white/14 cream:bg-[#241E1A]/6 cream:hover:bg-[#241E1A]/12 neon-green:bg-[#00E676]/10 neon-green:hover:bg-[#00E676]/20 border border-white/12 cream:border-[#D8CCB8] neon-green:border-[#00E676]/28 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex items-center justify-center transition-colors"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={onExpand}
                  aria-label="Tam oynatıcıyı aç"
                  title="Tam Oynatıcıyı Aç"
                  className="w-7 h-8 rounded-lg text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-white/10 cream:text-[#5C5147] cream:hover:text-[#241E1A] cream:hover:bg-[#241E1A]/8 neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] neon-green:hover:bg-[#00E676]/14 flex items-center justify-center transition-colors"
                >
                  <ChevronUp className="w-4 h-4" />
                </button>

                {ttsStatus !== 'playing' && !wakeCheckActive && (
                  <button
                    type="button"
                    onClick={onCloseMini}
                    aria-label="Oynatıcıyı gizle"
                    title="Oynatıcıyı Gizle"
                    className="w-7 h-8 rounded-lg text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-white/10 cream:text-[#5C5147] cream:hover:text-[#241E1A] cream:hover:bg-[#241E1A]/8 neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] neon-green:hover:bg-[#00E676]/14 flex items-center justify-center transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
          </div>
        </div>
      </>
    );
  }

  // Full Expanded Bottom Sheet Player
  return (
    <>
      {wakeCheckOverlay}
      <div
        ref={sheetDialogRef}
        className="fixed inset-0 z-40 bg-black/65 cream:bg-[#241E1A]/40 backdrop-blur-sm flex items-end justify-center"
        onClick={onCollapse}
        role="dialog"
        aria-modal="true"
        aria-label="Oblivion Sesli Okuma Oynatıcı"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
            ...(coverPalette
              ? {
                  borderColor: `rgba(${coverPalette.primaryRgb}, ${
                    appTheme === 'cream' ? 0.30 : 0.42
                  })`,
                  boxShadow:
                    appTheme === 'cream'
                      ? `0 -14px 42px rgba(36, 30, 26, 0.14), 0 -6px 28px rgba(${coverPalette.primaryRgb}, 0.16)`
                      : `0 -16px 52px rgba(${coverPalette.primaryRgb}, ${
                          isOled ? 0.20 : 0.28
                        })`
                }
              : {})
          }}
          className={`relative overflow-hidden max-h-[92dvh] flex flex-col w-full max-w-[640px] rounded-t-3xl border-t border-x px-5 pt-2 pb-[calc(20px+var(--safe-bottom))] transition-transform duration-150 ${
            isOled
              ? 'bg-[#09080E]/98 border-[#2A2442] shadow-[0_-12px_48px_rgba(139,92,246,0.22)]'
              : 'bg-gradient-to-b from-[#12101E] via-[#0D0B16] to-[#09080E] border-[#8B5CF6]/40 shadow-[0_-16px_52px_rgba(139,92,246,0.28)]'
          } cream:bg-none cream:bg-[#FBF7F0] cream:border-[#E2D8C8] cream:shadow-[0_-14px_42px_rgba(36,30,26,0.16)] neon-green:bg-none neon-green:bg-[#070C0A] neon-green:border-[#00E676]/30 neon-green:shadow-[0_-16px_48px_rgba(0,230,118,0.14)]`}
        >
          {/* Dynamic Cover Ambient Glow (top half only, GPU opacity transition) */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-x-0 top-0 h-[56%] z-0 rounded-t-3xl overflow-hidden transition-opacity duration-500 ease-out motion-reduce:transition-none ${
              coverPalette ? 'opacity-100' : 'opacity-0'
            }`}
            style={
              coverPalette
                ? {
                    backgroundImage: `radial-gradient(ellipse 82% 62% at 50% 4%, rgba(${coverPalette.primaryRgb}, ${sheetHaloOpacities.primary}), transparent 72%), radial-gradient(ellipse 62% 52% at 84% 28%, rgba(${coverPalette.secondaryRgb}, ${sheetHaloOpacities.secondary}), transparent 74%)`
                  }
                : undefined
            }
          />

          {/* Draggable Handle Header */}
          <div
            onPointerDown={handleSheetDragStart}
            onPointerMove={handleSheetDragMove}
            onPointerUp={handleSheetDragEnd}
            onPointerCancel={handleSheetDragCancel}
            onLostPointerCapture={handleSheetDragCancel}
            className="relative z-10 shrink-0 touch-none py-2 cursor-grab active:cursor-grabbing flex flex-col items-center gap-2"
          >
            <div
              className="w-11 h-1.5 rounded-full bg-[#3A315C] cream:bg-[#D4C7B4] neon-green:bg-[#1E3B2D]"
              style={
                coverPalette
                  ? {
                      backgroundColor: `rgba(${coverPalette.primaryRgb}, ${
                        appTheme === 'cream' ? 0.36 : 0.48
                      })`
                    }
                  : undefined
              }
              aria-hidden="true"
            />
            <div className="w-full flex items-center justify-between">
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onCollapse}
                aria-label="Oynatıcıyı küçült"
                title="Mini oynatıcıya küçült"
                className="min-h-[36px] min-w-[36px] rounded-full text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] cream:text-[#6B6056] cream:hover:text-[#241E1A] cream:hover:bg-[#F3EDE2] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] neon-green:hover:bg-[#13201A] flex items-center justify-center transition-colors"
              >
                <ChevronDown className="w-5 h-5" />
              </button>

              <span className="text-[11px] font-medium tracking-wide text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                Oblivion Sesli Okuma
              </span>

              <button
                type="button"
                data-wake-stop="true"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onStop();
                  onCollapse();
                }}
                aria-label="Sesli okumayı durdur"
                title="Sesli Okumayı Durdur"
                className="min-h-[36px] min-w-[36px] rounded-full text-[#94A3B8] hover:text-red-300 hover:bg-red-500/15 cream:text-[#6B6056] cream:hover:text-red-600 cream:hover:bg-red-500/10 neon-green:text-[#8AA696] neon-green:hover:text-red-300 neon-green:hover:bg-red-500/15 flex items-center justify-center transition-colors"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            </div>
          </div>

          <div className="relative z-10 overflow-y-auto overscroll-contain -mx-1 px-1">
          {/* Chapter Title & Book Badge */}
          <div className="mt-1 mb-4 flex flex-col items-center text-center gap-2 px-2">
            {effectiveCoverSrc && (
              <div
                className="w-[68px] h-[100px] sm:w-[76px] sm:h-[112px] rounded-xl overflow-hidden border border-white/15 cream:border-[#D8CCB8] shrink-0 mb-1"
                style={
                  coverPalette
                    ? {
                        borderColor: `rgba(${coverPalette.primaryRgb}, ${
                          appTheme === 'cream' ? 0.36 : 0.46
                        })`,
                        boxShadow:
                          appTheme === 'cream'
                            ? `0 12px 26px -6px rgba(${coverPalette.primaryRgb}, 0.34), 0 4px 10px rgba(36, 30, 26, 0.14)`
                            : `0 14px 32px -4px rgba(${coverPalette.primaryRgb}, 0.50), 0 4px 12px rgba(0, 0, 0, 0.48)`
                      }
                    : {
                        boxShadow:
                          appTheme === 'cream'
                            ? '0 10px 24px rgba(36, 30, 26, 0.15)'
                            : '0 10px 24px rgba(0, 0, 0, 0.48)'
                      }
                }
              >
                <img
                  src={effectiveCoverSrc}
                  alt={bookTitle}
                  referrerPolicy="no-referrer"
                  onError={() => setCoverImgFailed(true)}
                  className="w-full h-full object-cover"
                />
              </div>
            )}

            <h2 className="font-brand-gothic text-base sm:text-lg font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] leading-snug line-clamp-2 max-w-md">
              {chapterTitle || 'Bölüm'}
            </h2>

            <div className="flex flex-wrap items-center justify-center gap-2 max-w-full">
              {canOpenActiveBook && onOpenActiveBook ? (
                <button
                  type="button"
                  onClick={() => {
                    onCollapse();
                    onOpenActiveBook();
                  }}
                  title="Bu kitabın okuma ekranına git"
                  className="inline-flex items-center gap-1.5 max-w-full px-3.5 py-1 rounded-full bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 border border-[#8B5CF6]/50 text-[#DDD6FE] cream:bg-[#7C3AED]/10 cream:hover:bg-[#7C3AED]/16 cream:border-[#7C3AED]/35 cream:text-[#5B21B6] cream:shadow-none neon-green:bg-[#00E676]/12 neon-green:hover:bg-[#00E676]/20 neon-green:border-[#00E676]/40 neon-green:text-[#E8F3EC] neon-green:shadow-[0_0_16px_rgba(0,230,118,0.12)] text-xs font-medium shadow-[0_0_16px_rgba(139,92,246,0.16)] transition-colors"
                >
                  <Headphones className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" aria-hidden="true" />
                  <span className="truncate">{bookTitle}</span>
                  <BookOpen className="w-3 h-3 text-[#C4B5FD] cream:text-[#7C3AED] neon-green:text-[#2DD4BF] shrink-0 ml-0.5" aria-hidden="true" />
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 max-w-full px-3.5 py-1 rounded-full bg-[#8B5CF6]/12 border border-[#8B5CF6]/50 text-[#DDD6FE] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/35 cream:text-[#5B21B6] cream:shadow-none neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/40 neon-green:text-[#E8F3EC] neon-green:shadow-[0_0_16px_rgba(0,230,118,0.12)] text-xs font-medium shadow-[0_0_16px_rgba(139,92,246,0.16)]">
                  <Headphones className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" aria-hidden="true" />
                  <span className="truncate">{bookTitle}</span>
                </div>
              )}

              {viewingBookTitle && onSwitchToViewingBook && (
                <button
                  type="button"
                  onClick={onSwitchToViewingBook}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1A172B] hover:bg-[#24203B] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 text-[11px] font-medium text-[#CBD5E1] cream:text-[#241E1A] neon-green:text-[#E8F3EC] transition-colors"
                >
                  <span>Açık kitaba geç: {viewingBookTitle}</span>
                </button>
              )}
            </div>
          </div>

          {/* Seek Bar */}
          <div className="mb-5 space-y-1.5">
            <div
              ref={trackRef}
              role="slider"
              tabIndex={0}
              aria-label="Bölüm içi okuma konumu"
              aria-valuemin={1}
              aria-valuemax={safeTotal}
              aria-valuenow={activeIdx + 1}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  onSeekToSentence(Math.max(0, activeIdx - 1));
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  onSeekToSentence(Math.min(safeTotal - 1, activeIdx + 1));
                }
              }}
              onPointerDown={handleTrackPointerDown}
              onPointerMove={handleTrackPointerMove}
              onPointerUp={handleTrackPointerUp}
              onPointerCancel={handleTrackPointerCancel}
              onLostPointerCapture={handleTrackPointerCancel}
              className="relative w-full h-9 flex items-center cursor-pointer touch-none select-none group"
            >
              <div className="w-full h-1.5 rounded-full bg-[#1D1833] cream:bg-[#E2D8C8] neon-green:bg-[#13201A] border border-[#2A2442]/70 cream:border-[#D6C8B4] neon-green:border-[#00E676]/20 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#7C3AED] to-[#A855F7] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] shadow-[0_0_12px_rgba(168,85,247,0.7)] cream:shadow-none neon-green:shadow-[0_0_12px_rgba(0,230,118,0.55)]"
                  style={{
                    width: `${progressPct}%`,
                    ...(coverPalette
                      ? {
                          backgroundImage: `linear-gradient(90deg, ${coverPalette.accentHex}, ${coverPalette.secondaryHex})`,
                          boxShadow:
                            appTheme === 'cream'
                              ? 'none'
                              : `0 0 12px rgba(${coverPalette.primaryRgb}, 0.65)`
                        }
                      : {})
                  }}
                />
              </div>

              <div
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white cream:bg-[#7C3AED] neon-green:bg-[#00E676] ring-2 ring-[#A855F7] cream:ring-[#FBF7F0] neon-green:ring-[#04130B] shadow-[0_0_14px_rgba(168,85,247,0.9)] cream:shadow-[0_2px_8px_rgba(124,58,237,0.4)] neon-green:shadow-[0_0_14px_rgba(0,230,118,0.75)] transition-transform group-active:scale-125 pointer-events-none"
                style={{
                  left: `${progressPct}%`,
                  ...(coverPalette
                    ? {
                        backgroundColor:
                          appTheme === 'cream' ? coverPalette.accentHex : '#FFFFFF',
                        boxShadow:
                          appTheme === 'cream'
                            ? `0 0 0 2px #FBF7F0, 0 2px 8px rgba(${coverPalette.primaryRgb}, 0.45)`
                            : `0 0 0 2px ${coverPalette.accentHex}, 0 0 14px rgba(${coverPalette.primaryRgb}, 0.85)`
                      }
                    : {})
                }}
              />
            </div>

            <div className="flex items-center justify-between text-xs tabular-nums">
              <span
                className="text-[#C4B5FD] cream:text-[#7C3AED] neon-green:text-[#00E676] font-medium"
                style={coverPalette ? { color: coverPalette.softTextHex } : undefined}
              >
                {formatMmSs(displayedElapsedSec)}
              </span>
              <span className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                Cümle {totalSentences > 0 ? activeIdx + 1 : 0} / {totalSentences}
              </span>
              <span className="text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] font-medium">
                {formatMmSs(totalSec)}
              </span>
            </div>
          </div>

          {/* Main Transport Controls */}
          <div className="mb-5 flex items-center justify-center gap-2 sm:gap-4">
            <button
              type="button"
              disabled={!canPrevChapter}
              onClick={onPrevChapter}
              aria-label="Önceki bölüm"
              title="Önceki Bölüm"
              className="w-[52px] h-[52px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] cream:active:bg-[#E1D4C0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] neon-green:active:bg-[#182A22] border-2 border-[#3E326B] hover:border-[#8B5CF6]/70 cream:border-[#D8CCB8] cream:hover:border-[#7C3AED]/55 neon-green:border-[#00E676]/30 neon-green:hover:border-[#00E676]/75 disabled:bg-[#131020] disabled:border-[#241E3B] cream:disabled:bg-[#F5EFE4] cream:disabled:border-[#E6DDD0] neon-green:disabled:bg-[#09100D] neon-green:disabled:border-[#16271F] disabled:opacity-40 disabled:cursor-not-allowed text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] cream:shadow-[0_2px_8px_rgba(36,30,26,0.08)] neon-green:shadow-[0_4px_14px_rgba(0,0,0,0.5)] active:scale-95 transition-all"
            >
              <SkipBack className="w-5 h-5" strokeWidth={2.5} />
            </button>

            <button
              type="button"
              onClick={() => onSeekByWords(-12)}
              aria-label="Geri Sar (~12 kelime)"
              title="Geri Sar (~12 kelime / 1 cümlecik)"
              className="relative w-[54px] h-[54px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] cream:active:bg-[#E1D4C0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] neon-green:active:bg-[#182A22] border-2 border-[#3E326B] hover:border-[#8B5CF6]/75 cream:border-[#D8CCB8] cream:hover:border-[#7C3AED]/60 neon-green:border-[#00E676]/30 neon-green:hover:border-[#00E676]/75 text-[#F1F5F9] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex flex-col items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] cream:shadow-[0_2px_8px_rgba(36,30,26,0.08)] neon-green:shadow-[0_4px_14px_rgba(0,0,0,0.5)] active:scale-95 transition-all"
            >
              <RotateCcw className="w-[19px] h-[19px]" strokeWidth={2.5} />
              <span className="text-[10px] font-extrabold leading-none mt-0.5 text-[#DDD6FE] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] tabular-nums">
                12k
              </span>
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={ttsStatus === 'playing' ? 'Duraklat' : 'Oynat'}
              style={
                coverPalette
                  ? {
                      backgroundImage: `linear-gradient(135deg, ${coverPalette.accentHex}, ${coverPalette.secondaryHex})`,
                      color: coverPalette.accentContrastHex,
                      boxShadow:
                        ttsStatus === 'playing'
                          ? `0 0 30px rgba(${coverPalette.primaryRgb}, ${
                              appTheme === 'cream' ? 0.36 : 0.62
                            }), 0 0 0 2px rgba(${coverPalette.primaryRgb}, ${
                              appTheme === 'cream' ? 0.28 : 0.56
                            })`
                          : `0 0 24px rgba(${coverPalette.primaryRgb}, ${
                              appTheme === 'cream' ? 0.30 : 0.50
                            }), 0 0 0 2px rgba(${coverPalette.primaryRgb}, ${
                              appTheme === 'cream' ? 0.22 : 0.42
                            })`
                    }
                  : undefined
              }
              className={`w-[74px] h-[74px] sm:w-20 sm:h-20 shrink-0 rounded-full text-white neon-green:text-[#04130B] flex items-center justify-center active:scale-95 transition-all ${
                ttsStatus === 'playing'
                  ? 'bg-gradient-to-br from-[#7C3AED] to-[#A855F7] ring-2 ring-[#DDD6FE]/70 shadow-[0_0_30px_rgba(168,85,247,0.65)] cream:ring-[#7C3AED]/30 cream:shadow-[0_8px_24px_rgba(124,58,237,0.34)] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:ring-[#00E676]/60 neon-green:shadow-[0_0_28px_rgba(0,230,118,0.5)]'
                  : 'bg-gradient-to-br from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] ring-2 ring-[#A855F7]/40 shadow-[0_0_26px_rgba(139,92,246,0.55)] cream:ring-[#7C3AED]/25 cream:shadow-[0_8px_22px_rgba(124,58,237,0.3)] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:hover:from-[#2DD4BF] neon-green:hover:to-[#00E676] neon-green:ring-[#00E676]/45 neon-green:shadow-[0_0_26px_rgba(0,230,118,0.42)]'
              }`}
            >
              {ttsStatus === 'playing' ? (
                <Pause className="w-8 h-8 fill-current" />
              ) : (
                <Play className="w-8 h-8 fill-current ml-1" />
              )}
            </button>

            <button
              type="button"
              onClick={() => onSeekByWords(12)}
              aria-label="İleri Sar (~12 kelime)"
              title="İleri Sar (~12 kelime / 1 cümlecik)"
              className="relative w-[54px] h-[54px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] cream:active:bg-[#E1D4C0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] neon-green:active:bg-[#182A22] border-2 border-[#3E326B] hover:border-[#8B5CF6]/75 cream:border-[#D8CCB8] cream:hover:border-[#7C3AED]/60 neon-green:border-[#00E676]/30 neon-green:hover:border-[#00E676]/75 text-[#F1F5F9] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex flex-col items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] cream:shadow-[0_2px_8px_rgba(36,30,26,0.08)] neon-green:shadow-[0_4px_14px_rgba(0,0,0,0.5)] active:scale-95 transition-all"
            >
              <RotateCw className="w-[19px] h-[19px]" strokeWidth={2.5} />
              <span className="text-[10px] font-extrabold leading-none mt-0.5 text-[#DDD6FE] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] tabular-nums">
                12k
              </span>
            </button>

            <button
              type="button"
              disabled={!canNextChapter}
              onClick={onNextChapter}
              aria-label="Sonraki bölüm"
              title="Sonraki Bölüm"
              className="w-[52px] h-[52px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] cream:active:bg-[#E1D4C0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] neon-green:active:bg-[#182A22] border-2 border-[#3E326B] hover:border-[#8B5CF6]/70 cream:border-[#D8CCB8] cream:hover:border-[#7C3AED]/55 neon-green:border-[#00E676]/30 neon-green:hover:border-[#00E676]/75 disabled:bg-[#131020] disabled:border-[#241E3B] cream:disabled:bg-[#F5EFE4] cream:disabled:border-[#E6DDD0] neon-green:disabled:bg-[#09100D] neon-green:disabled:border-[#16271F] disabled:opacity-40 disabled:cursor-not-allowed text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] flex items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] cream:shadow-[0_2px_8px_rgba(36,30,26,0.08)] neon-green:shadow-[0_4px_14px_rgba(0,0,0,0.5)] active:scale-95 transition-all"
            >
              <SkipForward className="w-5 h-5" strokeWidth={2.5} />
            </button>
          </div>

          {/* Direct Chapter-End Sleep Check Quick Switch */}
          <div className="mb-3">
            <button
              type="button"
              role="switch"
              aria-checked={chapterEndSleepCheckEnabled}
              onClick={onToggleChapterEndSleepCheck}
              className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                chapterEndSleepCheckEnabled
                  ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/55 text-[#E2E8F0] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 cream:text-[#241E1A] neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45 neon-green:text-[#E8F3EC]'
                  : 'bg-[#12101E]/85 border-[#2A2442] text-[#94A3B8] hover:text-[#CBD5E1] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] cream:text-[#6B6056] cream:hover:text-[#241E1A] neon-green:bg-[#0E1713] neon-green:border-[#00E676]/20 neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <ShieldCheck
                  className={`w-4 h-4 shrink-0 ${
                    chapterEndSleepCheckEnabled
                      ? 'text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]'
                      : 'text-[#64748B] cream:text-[#8B7D6E] neon-green:text-[#658071]'
                  }`}
                />
                <span className="truncate">Bölüm Sonu Uyku Kontrolü</span>
              </span>
              <span
                className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                  chapterEndSleepCheckEnabled
                    ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                    : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                    chapterEndSleepCheckEnabled
                      ? 'translate-x-4 neon-green:bg-[#04130B]'
                      : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          </div>

          {/* Inline Speed Selector Popover */}
          {speedPickerOpen && (
            <div className="mb-3 p-2 rounded-2xl bg-[#12101E] cream:bg-[#F3EDE2] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 flex flex-wrap items-center justify-center gap-1.5">
              {SUPPORTED_RATES.map((rate) => {
                const active = ttsRate === rate;
                return (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => {
                      onChangeRate(rate);
                      setSpeedPickerOpen(false);
                    }}
                    className={`min-h-[34px] px-2.5 py-1 rounded-xl text-xs font-semibold tabular-nums transition-colors ${
                      active
                        ? 'bg-[#8B5CF6] text-white shadow-[0_0_12px_rgba(139,92,246,0.5)] cream:bg-[#7C3AED] cream:text-white cream:shadow-none neon-green:bg-[#00E676] neon-green:text-[#04130B] neon-green:shadow-[0_0_12px_rgba(0,230,118,0.4)]'
                        : 'bg-[#09080E] text-[#94A3B8] hover:text-[#E2E8F0] border border-[#2A2442] cream:bg-[#FBF7F0] cream:text-[#6B6056] cream:hover:text-[#241E1A] cream:border-[#E2D8C8] neon-green:bg-[#0A110E] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] neon-green:border-[#00E676]/20'
                    }`}
                  >
                    {rate}x
                  </button>
                );
              })}
            </div>
          )}

          {/* Bottom Control Row */}
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20">
            <button
              type="button"
              onClick={() => setSpeedPickerOpen((prev) => !prev)}
              aria-label="Okuma hızını seç"
              aria-expanded={speedPickerOpen}
              className={`min-h-[44px] min-w-[68px] px-3.5 py-2 rounded-xl border text-xs font-bold tabular-nums inline-flex items-center justify-center gap-1.5 transition-colors ${
                speedPickerOpen
                  ? 'bg-[#8B5CF6]/20 border-[#8B5CF6]/60 text-[#DDD6FE] cream:bg-[#7C3AED]/12 cream:border-[#7C3AED]/45 cream:text-[#5B21B6] neon-green:bg-[#00E676]/16 neon-green:border-[#00E676]/55 neon-green:text-[#00E676]'
                  : 'bg-[#12101E] hover:bg-[#1A172B] border-[#2A2442] text-[#E2E8F0] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] cream:border-[#E2D8C8] cream:text-[#241E1A] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] neon-green:border-[#00E676]/25 neon-green:text-[#E8F3EC]'
              }`}
            >
              <span>{ttsRate}x</span>
            </button>

            <div className="flex items-center gap-2 text-xs text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
              {sleepTimerMode !== 'off' && (
                <button
                  type="button"
                  onClick={() => setOptionsOpen(true)}
                  className="inline-flex items-center gap-1.5 text-xs text-[#C4B5FD] hover:text-white cream:text-[#7C3AED] cream:hover:text-[#5B21B6] neon-green:text-[#2DD4BF] neon-green:hover:text-[#00E676] tabular-nums transition-colors"
                >
                  <Moon className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                  <span>
                    {sleepTimerMode === 'chapter'
                      ? 'Bölüm sonu dur'
                      : formatMmSs(sleepRemainingSec)}
                  </span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setOptionsOpen(true)}
              aria-label="Ses, diyalog ve uyku ayarları"
              title="Ses ve Oynatıcı Ayarları"
              className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#12101E] hover:bg-[#1A172B] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center justify-center transition-colors"
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
          </div>
          </div>
        </div>
      </div>

      {/* Three-Dot (...) Audio Options Sheet */}
      {optionsOpen && (
        <div
          ref={optionsDialogRef}
          className="fixed inset-0 z-50 bg-black/70 cream:bg-[#241E1A]/45 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setOptionsOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Sesli Okuma Ayarları"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full sm:max-w-lg max-h-[86dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border shadow-[0_16px_48px_rgba(0,0,0,0.75)] p-5 pb-[calc(20px+var(--safe-bottom))] space-y-4 ${
              isOled
                ? 'bg-[#09080E] border-[#2A2442]'
                : 'bg-[#12101E] border-[#2A2442]'
            } cream:bg-[#FBF7F0] cream:border-[#E2D8C8] cream:shadow-[0_16px_44px_rgba(36,30,26,0.18)] neon-green:bg-[#0E1713] neon-green:border-[#00E676]/25 neon-green:shadow-[0_16px_48px_rgba(0,0,0,0.82)]`}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20">
              <div className="inline-flex items-center gap-2">
                <Sliders className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                <h3 className="font-brand-gothic text-sm font-bold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                  Ses ve Oynatıcı Ayarları
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOptionsOpen(false)}
                aria-label="Ayarları kapat"
                className="min-h-[40px] min-w-[40px] rounded-full text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] cream:text-[#6B6056] cream:hover:text-[#241E1A] cream:hover:bg-[#F3EDE2] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC] neon-green:hover:bg-[#13201A] flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Voice Selection */}
            <div className="space-y-1.5">
              <label
                htmlFor="tts-sheet-voice"
                className="text-xs font-semibold text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696] flex items-center gap-1.5"
              >
                <Volume2 className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                <span>Anlatıcı Sesi</span>
              </label>
              <select
                id="tts-sheet-voice"
                value={ttsVoiceURI}
                onChange={(e) => onChangeVoice(e.target.value)}
                className="w-full min-h-[42px] bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#0A110E] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] rounded-xl px-3 py-2 text-xs outline-none"
              >
                <optgroup label="Önerilen · Kilit Ekranı Uyumlu (Ücretsiz)">
                  <option value={FREE_CLOUD_VOICE_ID}>{FREE_CLOUD_VOICE_LABEL}</option>
                </optgroup>
                <optgroup label="Doğal Türkçe Sesler (Gemini AI)">
                  {AI_TURKISH_VOICES.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Cihaz / Tarayıcı Türkçe Sesleri">
                  {ttsVoices.length === 0 ? (
                    <option value="browser:default">Tarayıcı Varsayılan (TR)</option>
                  ) : (
                    ttsVoices.map((voice) => (
                      <option key={voice.voiceURI} value={voice.voiceURI}>
                        {voice.name} {voice.lang ? `(${voice.lang})` : ''}
                      </option>
                    ))
                  )}
                </optgroup>
              </select>
              <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                {ttsVoiceURI === FREE_CLOUD_VOICE_ID
                  ? 'Ücretsiz Bulut Sesi kotasızdır ve kilit ekranında kesintisiz arka plan dinlemesi için önerilir.'
                  : 'Kilit ekranında kesintisiz arka plan dinlemesi için Ücretsiz Bulut Sesi (Kilit Ekranı Uyumlu) önerilir.'}
              </p>
            </div>

            {/* Pitch Profile */}
            <div className="space-y-1.5">
              <label
                htmlFor="tts-sheet-pitch"
                className="text-xs font-semibold text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696]"
              >
                Ses Tonu Profili
              </label>
              <select
                id="tts-sheet-pitch"
                value={ttsPitch}
                onChange={(e) => onChangePitch(e.target.value as PitchProfileId)}
                className="w-full min-h-[42px] bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#0A110E] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] rounded-xl px-3 py-2 text-xs outline-none"
              >
                {PITCH_PROFILES.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Dialogue Voice Separation */}
            <div
              className={`space-y-2 rounded-2xl border p-3 transition-colors ${
                dialogueSeparation
                  ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45'
                  : 'bg-[#09080E] border-[#2A2442] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/20'
              }`}
            >
              <button
                type="button"
                role="switch"
                aria-checked={dialogueSeparation}
                onClick={onToggleDialogueSeparation}
                className="w-full min-h-[38px] flex items-center justify-between gap-3 text-left"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                    Diyalog Sesi Ayrımı
                  </div>
                  <div className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                    Karakter konuşmalarını (“...”) anlatıcı tonundan ayırt eder
                  </div>
                </div>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    dialogueSeparation
                      ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                      : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      dialogueSeparation
                        ? 'translate-x-4 neon-green:bg-[#04130B]'
                        : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>

              {dialogueSeparation && (
                <div className="pt-1 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 space-y-1">
                  <label
                    htmlFor="tts-dialogue-voice"
                    className="text-[11px] font-medium text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696]"
                  >
                    Diyalog Sesi Seçimi
                  </label>
                  <select
                    id="tts-dialogue-voice"
                    value={dialogueVoiceURI}
                    onChange={(e) => onChangeDialogueVoice(e.target.value)}
                    className="w-full min-h-[38px] bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] rounded-xl px-2.5 py-1.5 text-xs outline-none"
                  >
                    <option value="auto">Otomatik Ton / Eşleştirilmiş Ses</option>
                    <option value={FREE_CLOUD_VOICE_ID}>{FREE_CLOUD_VOICE_LABEL}</option>
                    {AI_TURKISH_VOICES.map((voice) => (
                      <option key={`dlg_${voice.id}`} value={voice.id}>
                        {voice.label}
                      </option>
                    ))}
                    {ttsVoices.map((voice) => (
                      <option key={`dlg_${voice.voiceURI}`} value={voice.voiceURI}>
                        {voice.name} {voice.lang ? `(${voice.lang})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Sleep Timer & Smart Chapter-End Wakefulness Check */}
            <div className="space-y-2.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="tts-sheet-sleep"
                  className="text-xs font-semibold text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696] flex items-center gap-1.5"
                >
                  <Moon className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                  <span>Uyku Zamanlayıcısı</span>
                </label>
                <select
                  id="tts-sheet-sleep"
                  value={sleepTimerMode}
                  onChange={(e) => onChangeSleepTimer(e.target.value as SleepTimerMode)}
                  className="w-full min-h-[42px] bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#0A110E] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] cream:focus:border-[#7C3AED] neon-green:focus:border-[#00E676] rounded-xl px-3 py-2 text-xs outline-none"
                >
                  <option value="off">Kapalı</option>
                  <option value="15">15 dakika sonra dur</option>
                  <option value="30">30 dakika sonra dur</option>
                  <option value="45">45 dakika sonra dur</option>
                  <option value="chapter">Bu bölüm bitince dur</option>
                </select>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={chapterEndSleepCheckEnabled}
                onClick={onToggleChapterEndSleepCheck}
                className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                  chapterEndSleepCheckEnabled
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 cream:text-[#241E1A] neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45 neon-green:text-[#E8F3EC]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] cream:text-[#5B5046] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/20 neon-green:text-[#8AA696]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0 text-left">
                  <ShieldCheck className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate">Bölüm Sonu Uyku Kontrolü</span>
                    <span className="block text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                      Bölüm bitince hafif uyarı çalar, 20 sn tepki yoksa okumayı durdurur
                    </span>
                  </span>
                </span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    chapterEndSleepCheckEnabled
                      ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                      : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      chapterEndSleepCheckEnabled
                        ? 'translate-x-4 neon-green:bg-[#04130B]'
                        : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={chapterEndChimeEnabled}
                onClick={onToggleChapterEndChime}
                className={`w-full min-h-[46px] px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                  chapterEndChimeEnabled
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 cream:text-[#241E1A] neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45 neon-green:text-[#E8F3EC]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] cream:text-[#5B5046] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/20 neon-green:text-[#8AA696]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0 text-left">
                  <Volume2 className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate">Bölüm Sonu Uyarı Sesi</span>
                    <span className="block text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                      Sayaç başlarken yumuşak iki tonlu uyarı sinyali çalar
                    </span>
                  </span>
                </span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    chapterEndChimeEnabled
                      ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                      : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      chapterEndChimeEnabled
                        ? 'translate-x-4 neon-green:bg-[#04130B]'
                        : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>

              {/* Shake-to-Respond & +15 Min Extend (Parallel DeviceMotion Control) */}
              <div
                className={`space-y-2.5 rounded-xl border px-3.5 py-2.5 transition-colors ${
                  shakeSettings.enabled
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45'
                    : 'bg-[#09080E] border-[#2A2442] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/20'
                }`}
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={shakeSettings.enabled}
                  onClick={handleToggleShakeEnabled}
                  className="w-full min-h-[38px] flex items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Smartphone className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" />
                    <span className="min-w-0">
                      <span
                        className={`block text-xs font-medium truncate ${
                          shakeSettings.enabled
                            ? 'text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
                            : 'text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696]'
                        }`}
                      >
                        Sallayarak Tepki Ver / +15 Dk Uzat
                      </span>
                      <span className="block text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                        Uyku kontrolünde sallayarak devam et; zamanlayıcı son 1 dakikada sallanınca +15 dk uzasın (ekran açıkken aktiftir).
                      </span>
                    </span>
                  </span>
                  <span
                    className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      shakeSettings.enabled
                        ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                        : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                        shakeSettings.enabled
                          ? 'translate-x-4 neon-green:bg-[#04130B]'
                          : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>

                {shakeSettings.enabled && (
                  <div className="pt-2 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 space-y-1.5">
                    <div className="text-[11px] font-medium text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696]">
                      Sallama Hassasiyeti
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'high', label: 'Hassas' },
                          { id: 'normal', label: 'Normal' },
                          { id: 'low', label: 'Sert' }
                        ] as const
                      ).map((opt) => {
                        const active = shakeSettings.sensitivity === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleChangeShakeSensitivity(opt.id)}
                            className={`min-h-[34px] px-2 py-1 rounded-xl border text-[11px] font-semibold transition-colors ${
                              active
                                ? 'bg-[#8B5CF6] border-[#8B5CF6] text-white cream:bg-[#7C3AED] cream:border-[#7C3AED] cream:text-white neon-green:bg-[#00E676] neon-green:border-[#00E676] neon-green:text-[#04130B]'
                                : 'bg-[#12101E] border-[#2A2442] text-[#CBD5E1] hover:border-[#8B5CF6]/55 cream:bg-[#FFFFFF] cream:border-[#E2D8C8] cream:text-[#3A3028] cream:hover:border-[#7C3AED]/55 neon-green:bg-[#0E1713] neon-green:border-[#00E676]/20 neon-green:text-[#A7F3D0]/85 neon-green:hover:border-[#00E676]/55'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Headphone & Audio Normalization Toggles */}
            <div className="space-y-2">
              <button
                type="button"
                role="switch"
                aria-checked={headphoneProtect}
                onClick={onToggleHeadphoneProtect}
                className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                  headphoneProtect
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 cream:text-[#241E1A] neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45 neon-green:text-[#E8F3EC]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] cream:text-[#5B5046] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/20 neon-green:text-[#8AA696]'
                }`}
              >
                <span className="truncate">Kulaklık Bağlantısı Kesilince Duraklat</span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    headphoneProtect
                      ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                      : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      headphoneProtect
                        ? 'translate-x-4 neon-green:bg-[#04130B]'
                        : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={volumeNormalize}
                onClick={onToggleVolumeNormalize}
                className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                  volumeNormalize
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 cream:text-[#241E1A] neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45 neon-green:text-[#E8F3EC]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] cream:text-[#5B5046] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/20 neon-green:text-[#8AA696]'
                }`}
              >
                <span className="truncate">Otomatik Ses Dengeleme</span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    volumeNormalize
                      ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                      : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      volumeNormalize
                        ? 'translate-x-4 neon-green:bg-[#04130B]'
                        : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>

              {notificationApiSupported && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={notificationPanelEnabled}
                  onClick={onToggleNotificationPanel}
                  className={`w-full min-h-[46px] px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 transition-colors ${
                    notificationPanelEnabled
                      ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 cream:text-[#241E1A] neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45 neon-green:text-[#E8F3EC]'
                      : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] cream:text-[#5B5046] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/20 neon-green:text-[#8AA696]'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0 text-left">
                    <Bell className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate">Bildirim Paneli Kontrol Kartı</span>
                      <span className="block text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                        Bildirim çubuğuna Geri (~12 klm) / Oynat / İleri ekler
                      </span>
                    </span>
                  </span>
                  <span
                    className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      notificationPanelEnabled
                        ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                        : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                        notificationPanelEnabled
                          ? 'translate-x-4 neon-green:bg-[#04130B]'
                          : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>
              )}
            </div>

            {/* Offline Audio Cache & Up-to-25 Chapter Pre-download (4-Theme Compliant) */}
            {offlineStats.supported && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696] flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5">
                    <CloudDownload className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
                    Çevrimdışı Ses Önbelleği
                  </span>
                  <span className="text-[11px] font-medium text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                    Maks. {offlineMaxMb} MB
                  </span>
                </div>

                <div className="p-3 rounded-xl border bg-[#09080E] border-[#2A2442] cream:bg-[#F3EDE2] cream:border-[#E2D8C8] neon-green:bg-[#0A110E] neon-green:border-[#00E676]/25 space-y-2.5">
                  <div className="text-[11px] leading-snug text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696]">
                    İndirilen bölümler normal Oynat tuşuyla çevrimdışı otomatik çalar; durdur/başlat
                    ve uyku kontrolü aynen çalışır.
                  </div>

                  {/* Storage Status Row */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1.5 font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] min-w-0 truncate">
                        <HardDrive className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" />
                        <span className="truncate">
                          Hazır: {offlineStats.readyChapters} bölüm · ~{offlineUsedMbLabel} /{' '}
                          {offlineMaxMb} MB
                        </span>
                      </span>
                      <button
                        type="button"
                        disabled={
                          clearingAudioCache ||
                          (offlineStats.totalBytes === 0 && offlineStats.readyChapters === 0)
                        }
                        onClick={() => void handleClearOfflineAudioCache()}
                        className="shrink-0 px-2.5 py-1 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-40 disabled:cursor-not-allowed bg-[#12101E] hover:bg-[#1E1A30] border-[#2A2442] text-[#FDA4AF] cream:bg-[#FFFFFF] cream:hover:bg-[#FEE2E2] cream:border-[#E2D8C8] cream:text-[#B91C1C] neon-green:bg-[#0E1713] neon-green:hover:bg-[#1B2B23] neon-green:border-[#00E676]/25 neon-green:text-[#FCA5A5]"
                      >
                        <Trash2 className="w-3 h-3" />
                        Önbelleği Temizle
                      </button>
                    </div>

                    <div className="w-full h-1.5 rounded-full overflow-hidden bg-[#1E1A33] cream:bg-[#E2D8C8] neon-green:bg-[#162820]">
                      <div
                        className="h-full rounded-full transition-all duration-300 bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]"
                        style={{ width: `${offlineUsagePct}%` }}
                      />
                    </div>
                  </div>

                  {/* Collapsible Ready Chapters List for Active Book */}
                  {cachedChaptersList.bookChapters.length > 0 && (
                    <div className="pt-1 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 space-y-1.5">
                      <button
                        type="button"
                        onClick={() => setCachedListExpanded((prev) => !prev)}
                        className="w-full px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-left transition-colors bg-[#12101E] hover:bg-[#1A162B] border-[#2A2442] cream:bg-[#FFFFFF] cream:hover:bg-[#F7F1E7] cream:border-[#E2D8C8] neon-green:bg-[#0E1713] neon-green:hover:bg-[#14231C] neon-green:border-[#00E676]/25"
                      >
                        <span className="min-w-0">
                          <span className="block text-[11px] font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                            Bu kitapta hazır ({cachedChaptersList.bookChapters.length} bölüm)
                          </span>
                          <span className="block text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                            {cachedChaptersList.bookChapters.length === 1
                              ? cachedChaptersList.bookChapters[0].chapterTitle
                              : `${cachedChaptersList.bookChapters[0].chapterTitle} — ${cachedChaptersList.bookChapters[cachedChaptersList.bookChapters.length - 1].chapterTitle}`}
                          </span>
                        </span>
                        {cachedListExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#00E676] shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#00E676] shrink-0" />
                        )}
                      </button>

                      {cachedListExpanded && (
                        <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                          {cachedChaptersList.bookChapters.map((ch) => {
                            const isDeleting = removingChapterId === ch.chapterId;
                            return (
                              <div
                                key={ch.chapterId}
                                className="px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 bg-[#12101E] border-[#2A2442]/80 cream:bg-[#FFFFFF] cream:border-[#E2D8C8] neon-green:bg-[#0E1713] neon-green:border-[#00E676]/20"
                              >
                                <span className="inline-flex items-center gap-1.5 min-w-0">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399] cream:text-[#15803D] neon-green:text-[#00E676] shrink-0" />
                                  <span className="text-[11px] font-medium text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                                    {ch.chapterTitle}
                                  </span>
                                </span>
                                <span className="inline-flex items-center gap-1.5 shrink-0">
                                  <span className="text-[10px] font-mono text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                                    ~{formatMbTurkish(ch.byteSize)}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={isDeleting || clearingAudioCache}
                                    onClick={() =>
                                      void handleRemoveCachedChapter(ch.bookId, ch.chapterId)
                                    }
                                    aria-label={`${ch.chapterTitle} önbelleğini sil`}
                                    title="Bu bölümün önbelleğini sil"
                                    className="w-6 h-6 rounded-md border inline-flex items-center justify-center transition-colors disabled:opacity-40 bg-[#1B172E] hover:bg-[#3B1726] border-[#2A2442] text-[#FDA4AF] cream:bg-[#F3EDE2] cream:hover:bg-[#FEE2E2] cream:border-[#E2D8C8] cream:text-[#B91C1C] neon-green:bg-[#13201A] neon-green:hover:bg-[#2A151B] neon-green:border-[#00E676]/25 neon-green:text-[#FCA5A5]"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {cachedChaptersList.otherBooksCount > 0 && (
                    <div className="text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                      Diğer kitaplardan {cachedChaptersList.otherBooksCount} bölüm önbellekte
                    </div>
                  )}

                  {/* Auto-Cache Next 3 Chapters While Listening */}
                  <div className="space-y-1.5 pt-1.5 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoCacheNext3Enabled && isCloudVoiceSelected}
                      disabled={!isCloudVoiceSelected}
                      onClick={onToggleAutoCacheNext3}
                      className={`w-full px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2.5 transition-colors disabled:opacity-55 disabled:cursor-not-allowed ${
                        autoCacheNext3Enabled && isCloudVoiceSelected
                          ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0] cream:bg-[#7C3AED]/10 cream:border-[#7C3AED]/40 cream:text-[#241E1A] neon-green:bg-[#00E676]/12 neon-green:border-[#00E676]/45 neon-green:text-[#E8F3EC]'
                          : 'bg-[#12101E] border-[#2A2442] text-[#CBD5E1] cream:bg-[#FFFFFF] cream:border-[#E2D8C8] cream:text-[#241E1A] neon-green:bg-[#0E1713] neon-green:border-[#00E676]/20 neon-green:text-[#C8E6D5]'
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block text-[11px] font-semibold leading-snug">
                          Dinlerken Sonraki 3 Bölümü Otomatik Hazırla
                        </span>
                        <span className="block text-[10px] leading-snug mt-0.5 text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                          Bulut/YZ sesi çalarken sıradaki 3 bölümü internet kesintisine karşı sessizce
                          önbelleğe alır.
                        </span>
                      </span>
                      <span
                        className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                          autoCacheNext3Enabled && isCloudVoiceSelected
                            ? 'bg-[#8B5CF6] cream:bg-[#7C3AED] neon-green:bg-[#00E676]'
                            : 'bg-[#2A2442] cream:bg-[#D6CAB8] neon-green:bg-[#1C3026]'
                        }`}
                      >
                        <span
                          className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                            autoCacheNext3Enabled && isCloudVoiceSelected
                              ? 'translate-x-4 neon-green:bg-[#04130B]'
                              : 'translate-x-0'
                          }`}
                        />
                      </span>
                    </button>

                    {!isCloudVoiceSelected ? (
                      <div className="text-[10px] leading-snug text-[#FCD34D] cream:text-[#92400E] neon-green:text-[#FDE68A]">
                        Otomatik önbellek için Bulut veya Yapay Zeka sesi seçili olmalıdır.
                      </div>
                    ) : autoCacheNext3Enabled && autoCacheStatus.active ? (
                      <div className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 bg-[#12101E] border-[#8B5CF6]/40 text-[#C4B5FD] cream:bg-[#FFFFFF] cream:border-[#7C3AED]/35 cream:text-[#6D28D9] neon-green:bg-[#0E1713] neon-green:border-[#00E676]/40 neon-green:text-[#00E676]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span className="truncate">
                          Arka planda hazırlanıyor ·{' '}
                          {autoCacheStatus.currentChapterTitle || 'Sonraki bölüm'} (
                          {Math.min(autoCacheStatus.targetCount, autoCacheStatus.doneCount + 1)}/
                          {autoCacheStatus.targetCount})
                        </span>
                      </div>
                    ) : autoCacheNext3Enabled &&
                      autoCacheStatus.targetCount > 0 &&
                      autoCacheStatus.readyAheadCount >= autoCacheStatus.targetCount ? (
                      <div className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 bg-[#0D231B] border-[#34D399]/35 text-[#6EE7B7] cream:bg-[#ECFDF5] cream:border-[#16A34A]/35 cream:text-[#15803D] neon-green:bg-[#0B2016] neon-green:border-[#00E676]/45 neon-green:text-[#00E676]">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {autoCacheStatus.targetCount === 3
                            ? 'Sonraki 3 bölüm çevrimdışı hazır'
                            : `Sonraki ${autoCacheStatus.targetCount} bölüm çevrimdışı hazır`}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {/* Chapter Count Selector (5 / 10 / 25) */}
                  <div className="space-y-1.5 pt-1 border-t border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20">
                    <div className="text-[11px] font-medium text-[#94A3B8] cream:text-[#5B5046] neon-green:text-[#8AA696]">
                      Önceden Hazırlanacak Bölüm Sayısı
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {([5, 10, 25] as const).map((count) => {
                        const active = offlineChapterCount === count;
                        return (
                          <button
                            key={count}
                            type="button"
                            disabled={offlineDownload.running}
                            onClick={() => setOfflineChapterCount(count)}
                            className={`min-h-[34px] px-2 py-1 rounded-xl border text-[11px] font-semibold transition-colors disabled:opacity-55 ${
                              active
                                ? 'bg-[#8B5CF6] border-[#8B5CF6] text-white cream:bg-[#7C3AED] cream:border-[#7C3AED] cream:text-white neon-green:bg-[#00E676] neon-green:border-[#00E676] neon-green:text-[#04130B]'
                                : 'bg-[#12101E] border-[#2A2442] text-[#CBD5E1] hover:border-[#8B5CF6]/55 cream:bg-[#FFFFFF] cream:border-[#E2D8C8] cream:text-[#3A3028] cream:hover:border-[#7C3AED]/55 neon-green:bg-[#0E1713] neon-green:border-[#00E676]/20 neon-green:text-[#A7F3D0]/85 neon-green:hover:border-[#00E676]/55'
                            }`}
                          >
                            {count} Bölüm
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Live Download Progress OR Start CTA */}
                  {offlineDownload.running ? (
                    <div className="p-2.5 rounded-xl border bg-[#12101E] border-[#8B5CF6]/40 cream:bg-[#FFFFFF] cream:border-[#7C3AED]/35 neon-green:bg-[#0E1713] neon-green:border-[#00E676]/35 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                          {offlineDownload.statusMessage ||
                            `Bölüm ${offlineDownload.currentChapterNumber}/${offlineDownload.totalChapters}`}
                        </span>
                        <span className="font-mono text-[11px] font-semibold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] shrink-0">
                          %{offlineDownloadPct}
                        </span>
                      </div>

                      {offlineDownload.currentChapterTitle && (
                        <div className="text-[10px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                          {offlineDownload.currentChapterTitle}
                        </div>
                      )}

                      <div className="w-full h-1.5 rounded-full overflow-hidden bg-[#231E3A] cream:bg-[#EAE0D0] neon-green:bg-[#162820]">
                        <div
                          className="h-full rounded-full transition-all duration-300 bg-[#A855F7] cream:bg-[#7C3AED] neon-green:bg-[#00E676]"
                          style={{ width: `${offlineDownloadPct}%` }}
                        />
                      </div>

                      <button
                        type="button"
                        onClick={handleStopOfflineDownload}
                        className="w-full min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors bg-[#3B1726] hover:bg-[#4C1D32] border-[#FB7185]/45 text-[#FFE4E6] cream:bg-[#FEE2E2] cream:hover:bg-[#FECACA] cream:border-[#DC2626]/40 cream:text-[#991B1B] neon-green:bg-[#231418] neon-green:hover:bg-[#311A20] neon-green:border-[#FB7185]/45 neon-green:text-[#FECDD3]"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        Durdur
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={!isCloudVoiceSelected}
                      onClick={handleStartOfflineDownload}
                      className="w-full min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-45 disabled:cursor-not-allowed bg-[#8B5CF6] hover:bg-[#7C3AED] text-white cream:bg-[#7C3AED] cream:hover:bg-[#6D28D9] cream:text-white neon-green:bg-[#00E676] neon-green:hover:bg-[#00C853] neon-green:text-[#04130B]"
                    >
                      <CloudDownload className="w-3.5 h-3.5" />
                      Çevrimdışı Ses Hazırla ({offlineChapterCount} Bölüm)
                    </button>
                  )}

                  {!isCloudVoiceSelected && !offlineDownload.running && (
                    <div className="text-[11px] leading-snug text-[#FCD34D] cream:text-[#92400E] neon-green:text-[#FDE68A]">
                      Not: Çevrimdışı ses önbelleği yalnızca Bulut veya Yapay Zeka sesi seçiliyken
                      kullanılabilir.
                    </div>
                  )}

                  {(offlineNotice || offlineDownload.error || (!offlineDownload.running && offlineDownload.statusMessage)) && (
                    <div
                      className={`text-[11px] leading-snug px-2.5 py-1.5 rounded-lg border ${
                        offlineDownload.error
                          ? 'bg-[#3B1726]/70 border-[#FB7185]/35 text-[#FFE4E6] cream:bg-[#FEE2E2] cream:border-[#DC2626]/30 cream:text-[#991B1B] neon-green:bg-[#231418] neon-green:border-[#FB7185]/35 neon-green:text-[#FECDD3]'
                          : 'bg-[#12101E] border-[#2A2442] text-[#CBD5E1] cream:bg-[#FFFFFF] cream:border-[#E2D8C8] cream:text-[#3A3028] neon-green:bg-[#0E1713] neon-green:border-[#00E676]/25 neon-green:text-[#C8F5DC]'
                      }`}
                    >
                      {offlineDownload.error || offlineNotice || offlineDownload.statusMessage}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Pronunciation Rules */}
            <button
              type="button"
              onClick={() => {
                setOptionsOpen(false);
                onOpenPronunciationRules();
              }}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#09080E] hover:bg-[#1A172B] cream:bg-[#F3EDE2] cream:hover:bg-[#EAE0D0] neon-green:bg-[#0A110E] neon-green:hover:bg-[#13201A] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] inline-flex items-center justify-center gap-2 transition-colors"
            >
              <AudioLines className="w-4 h-4 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" />
              <span>Telaffuz ve Okunuş Kuralları</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
