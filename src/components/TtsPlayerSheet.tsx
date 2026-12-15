import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AudioLines,
  Bell,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Headphones,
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
  Square,
  Volume2,
  X
} from 'lucide-react';
import {
  AI_TURKISH_VOICES,
  FREE_CLOUD_VOICE_ID,
  FREE_CLOUD_VOICE_LABEL,
  PITCH_PROFILES,
  SUPPORTED_RATES
} from '../services/tts';
import type { PitchProfileId, TtsStatus } from '../types';
import { useBackHistory } from '../utils/backHistory';

export type SleepTimerMode = 'off' | '15' | '30' | '45' | 'chapter';

interface TtsPlayerSheetProps {
  visible: boolean;
  expanded: boolean;
  barsHidden?: boolean;
  bottomOffsetClass?: string;
  isOled: boolean;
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
  onConfirmWakeCheck,
  onCancelWakeCheck,
  onOpenActiveBook,
  onSwitchToViewingBook,
  onOpenPronunciationRules
}: TtsPlayerSheetProps) {
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [speedPickerOpen, setSpeedPickerOpen] = useState(false);
  const [scrubSentenceIdx, setScrubSentenceIdx] = useState<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const trackRef = useRef<HTMLDivElement>(null);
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
            className="fixed inset-0 w-screen h-screen z-[9999] bg-[#06050A] text-[#E2E8F0] flex flex-col items-center justify-center px-6 py-10 text-center select-none touch-none cursor-pointer"
          >
            <div className="max-w-md w-full flex flex-col items-center gap-6 pointer-events-none">
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#12101B] border border-[#241F36] text-[#948CA8] text-xs font-medium tracking-wide">
                <Moon className="w-3.5 h-3.5 text-[#8B7AB8]" aria-hidden="true" />
                <span>Bölüm Sonu Uyku Kontrolü</span>
              </div>

              <div className="w-44 h-44 sm:w-52 sm:h-52 rounded-full bg-[#0D0B14] border-2 border-[#252038] flex flex-col items-center justify-center shadow-[0_0_40px_rgba(0,0,0,0.65)]">
                <span className="text-7xl sm:text-8xl font-bold leading-none tabular-nums text-[#D8D0EC]">
                  {wakeCheckRemainingSec}
                </span>
                <span className="mt-2 text-xs font-medium uppercase tracking-widest text-[#7E7696]">
                  saniye
                </span>
              </div>

              <div className="space-y-2.5">
                <p className="text-lg sm:text-xl font-semibold text-[#E2DCF2] leading-snug">
                  Devam etmek için ekranın herhangi bir yerine dokunun
                </p>
                <p className="text-xs sm:text-sm text-[#867E9E] leading-relaxed">
                  Sonraki bölüm: {wakeCheckNextChapterTitle || 'Sonraki Bölüm'}
                </p>
                <p className="text-[11px] text-[#6E6785] leading-snug">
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
                className="mt-4 pointer-events-auto inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-[#161322] hover:bg-[#1E1A2E] active:scale-[0.98] border border-[#2C2642] text-sm font-medium text-[#CBD5E1] transition-all cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 text-[#948CA8]" aria-hidden="true" />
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
          className={`fixed left-0 right-0 ${bottomOffsetClass} z-35 px-3 sm:px-4 pointer-events-none transition-transform duration-250 ${
            hideForReaderBars ? 'translate-y-[220%]' : 'translate-y-0'
          }`}
        >
          <div className="pointer-events-auto w-full max-w-[720px] mx-auto space-y-2">

          <div
            className={`w-full rounded-2xl border overflow-hidden backdrop-blur-xl transition-all ${
              isOled
                ? 'bg-[#09080E]/96 border-[#2A2442]'
                : 'bg-[#12101E]/95 border-[#8B5CF6]/40 shadow-[0_8px_28px_rgba(0,0,0,0.6),0_0_20px_rgba(139,92,246,0.22)]'
            }`}
            role="region"
            aria-label="Sesli Okuma Mini Oynatıcı"
          >
            {/* Top thin purple progress bar */}
            <div className="w-full h-[2.5px] bg-[#1E1933]">
              <div
                className="h-full bg-gradient-to-r from-[#7C3AED] to-[#A855F7] transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <div className="px-2.5 py-1.5 flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                onClick={onExpand}
                aria-label="Ses oynatıcıyı büyüt"
                className="flex-1 min-w-0 min-h-[40px] flex items-center gap-2.5 text-left rounded-xl px-1.5 hover:bg-[#1A172B]/60 transition-colors"
              >
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 border ${
                    ttsStatus === 'playing'
                      ? 'bg-[#8B5CF6]/25 border-[#A855F7]/70 text-[#DDD6FE] shadow-[0_0_12px_rgba(139,92,246,0.45)]'
                      : 'bg-[#1A172B] border-[#2A2442] text-[#A855F7]'
                  }`}
                >
                  <Headphones className="w-4 h-4" aria-hidden="true" />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-[#E2E8F0] truncate">
                    {chapterTitle || bookTitle}
                  </div>
                  <div className="text-[11px] text-[#94A3B8] tabular-nums flex items-center gap-1.5 truncate">
                    <span className="truncate max-w-[110px] sm:max-w-[160px] text-[#CBD5E1]">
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
                        <span className="text-[#C4B5FD] shrink-0">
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
                  className="w-8 h-8 rounded-full bg-[#1A172B] hover:bg-[#24203B] border border-[#2A2442] text-[#CBD5E1] flex items-center justify-center transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  aria-label={ttsStatus === 'playing' ? 'Duraklat' : 'Oynat'}
                  className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-gradient-to-br from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] text-white flex items-center justify-center shadow-[0_0_14px_rgba(139,92,246,0.45)] active:scale-95 transition-all"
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
                  className="w-8 h-8 rounded-full bg-[#1A172B] hover:bg-[#24203B] border border-[#2A2442] text-[#CBD5E1] flex items-center justify-center transition-colors"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>

                <button
                  type="button"
                  onClick={onExpand}
                  aria-label="Tam oynatıcıyı aç"
                  title="Tam Oynatıcıyı Aç"
                  className="w-7 h-8 rounded-lg text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] flex items-center justify-center transition-colors"
                >
                  <ChevronUp className="w-4 h-4" />
                </button>

                {ttsStatus !== 'playing' && !wakeCheckActive && (
                  <button
                    type="button"
                    onClick={onCloseMini}
                    aria-label="Oynatıcıyı gizle"
                    title="Oynatıcıyı Gizle"
                    className="w-7 h-8 rounded-lg text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] flex items-center justify-center transition-colors"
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
        className="fixed inset-0 z-40 bg-black/65 backdrop-blur-sm flex items-end justify-center"
        onClick={onCollapse}
        role="dialog"
        aria-modal="true"
        aria-label="Oblivion Sesli Okuma Oynatıcı"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          style={{
            transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined
          }}
          className={`w-full max-w-[640px] rounded-t-3xl border-t border-x px-5 pt-2 pb-[calc(20px+var(--safe-bottom))] transition-transform duration-150 ${
            isOled
              ? 'bg-[#09080E]/98 border-[#2A2442] shadow-[0_-12px_48px_rgba(139,92,246,0.22)]'
              : 'bg-gradient-to-b from-[#12101E] via-[#0D0B16] to-[#09080E] border-[#8B5CF6]/40 shadow-[0_-16px_52px_rgba(139,92,246,0.28)]'
          }`}
        >
          {/* Draggable Handle Header */}
          <div
            onPointerDown={handleSheetDragStart}
            onPointerMove={handleSheetDragMove}
            onPointerUp={handleSheetDragEnd}
            onPointerCancel={handleSheetDragCancel}
            onLostPointerCapture={handleSheetDragCancel}
            className="touch-none py-2 cursor-grab active:cursor-grabbing flex flex-col items-center gap-2"
          >
            <div className="w-11 h-1.5 rounded-full bg-[#3A315C]" aria-hidden="true" />
            <div className="w-full flex items-center justify-between">
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onCollapse}
                aria-label="Oynatıcıyı küçült"
                title="Mini oynatıcıya küçült"
                className="min-h-[36px] min-w-[36px] rounded-full text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] flex items-center justify-center transition-colors"
              >
                <ChevronDown className="w-5 h-5" />
              </button>

              <span className="text-[11px] font-medium tracking-wide text-[#94A3B8]">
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
                className="min-h-[36px] min-w-[36px] rounded-full text-[#94A3B8] hover:text-red-300 hover:bg-red-500/15 flex items-center justify-center transition-colors"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            </div>
          </div>

          {/* Chapter Title & Book Badge */}
          <div className="mt-1 mb-4 flex flex-col items-center text-center gap-2 px-2">
            <h2 className="font-brand-gothic text-base sm:text-lg font-bold text-[#E2E8F0] leading-snug line-clamp-2 max-w-md">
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
                  className="inline-flex items-center gap-1.5 max-w-full px-3.5 py-1 rounded-full bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 border border-[#8B5CF6]/50 text-[#DDD6FE] text-xs font-medium shadow-[0_0_16px_rgba(139,92,246,0.16)] transition-colors"
                >
                  <Headphones className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                  <span className="truncate">{bookTitle}</span>
                  <BookOpen className="w-3 h-3 text-[#C4B5FD] shrink-0 ml-0.5" aria-hidden="true" />
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 max-w-full px-3.5 py-1 rounded-full bg-[#8B5CF6]/12 border border-[#8B5CF6]/50 text-[#DDD6FE] text-xs font-medium shadow-[0_0_16px_rgba(139,92,246,0.16)]">
                  <Headphones className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                  <span className="truncate">{bookTitle}</span>
                </div>
              )}

              {viewingBookTitle && onSwitchToViewingBook && (
                <button
                  type="button"
                  onClick={onSwitchToViewingBook}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#1A172B] hover:bg-[#24203B] border border-[#2A2442] text-[11px] font-medium text-[#CBD5E1] transition-colors"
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
              <div className="w-full h-1.5 rounded-full bg-[#1D1833] border border-[#2A2442]/70 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#7C3AED] to-[#A855F7] shadow-[0_0_12px_rgba(168,85,247,0.7)]"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              <div
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-white ring-2 ring-[#A855F7] shadow-[0_0_14px_rgba(168,85,247,0.9)] transition-transform group-active:scale-125 pointer-events-none"
                style={{ left: `${progressPct}%` }}
              />
            </div>

            <div className="flex items-center justify-between text-xs tabular-nums">
              <span className="text-[#C4B5FD] font-medium">
                {formatMmSs(displayedElapsedSec)}
              </span>
              <span className="text-[11px] text-[#94A3B8]">
                Cümle {totalSentences > 0 ? activeIdx + 1 : 0} / {totalSentences}
              </span>
              <span className="text-[#94A3B8] font-medium">{formatMmSs(totalSec)}</span>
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
              className="w-[52px] h-[52px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] border-2 border-[#3E326B] hover:border-[#8B5CF6]/70 disabled:bg-[#131020] disabled:border-[#241E3B] disabled:opacity-40 disabled:cursor-not-allowed text-[#E2E8F0] flex items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] active:scale-95 transition-all"
            >
              <SkipBack className="w-5 h-5" strokeWidth={2.5} />
            </button>

            <button
              type="button"
              onClick={() => onSeekByWords(-12)}
              aria-label="Geri Sar (~12 kelime)"
              title="Geri Sar (~12 kelime / 1 cümlecik)"
              className="relative w-[54px] h-[54px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] border-2 border-[#3E326B] hover:border-[#8B5CF6]/75 text-[#F1F5F9] flex flex-col items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] active:scale-95 transition-all"
            >
              <RotateCcw className="w-[19px] h-[19px]" strokeWidth={2.5} />
              <span className="text-[10px] font-extrabold leading-none mt-0.5 text-[#DDD6FE] tabular-nums">
                12k
              </span>
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={ttsStatus === 'playing' ? 'Duraklat' : 'Oynat'}
              className={`w-[74px] h-[74px] sm:w-20 sm:h-20 shrink-0 rounded-full text-white flex items-center justify-center active:scale-95 transition-all ${
                ttsStatus === 'playing'
                  ? 'bg-gradient-to-br from-[#7C3AED] to-[#A855F7] ring-2 ring-[#DDD6FE]/70 shadow-[0_0_30px_rgba(168,85,247,0.65)]'
                  : 'bg-gradient-to-br from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] ring-2 ring-[#A855F7]/40 shadow-[0_0_26px_rgba(139,92,246,0.55)]'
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
              className="relative w-[54px] h-[54px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] border-2 border-[#3E326B] hover:border-[#8B5CF6]/75 text-[#F1F5F9] flex flex-col items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] active:scale-95 transition-all"
            >
              <RotateCw className="w-[19px] h-[19px]" strokeWidth={2.5} />
              <span className="text-[10px] font-extrabold leading-none mt-0.5 text-[#DDD6FE] tabular-nums">
                12k
              </span>
            </button>

            <button
              type="button"
              disabled={!canNextChapter}
              onClick={onNextChapter}
              aria-label="Sonraki bölüm"
              title="Sonraki Bölüm"
              className="w-[52px] h-[52px] sm:w-14 sm:h-14 shrink-0 rounded-full bg-[#1C1733] hover:bg-[#272047] active:bg-[#312859] border-2 border-[#3E326B] hover:border-[#8B5CF6]/70 disabled:bg-[#131020] disabled:border-[#241E3B] disabled:opacity-40 disabled:cursor-not-allowed text-[#E2E8F0] flex items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.45)] active:scale-95 transition-all"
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
                  ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/55 text-[#E2E8F0]'
                  : 'bg-[#12101E]/85 border-[#2A2442] text-[#94A3B8] hover:text-[#CBD5E1]'
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <ShieldCheck
                  className={`w-4 h-4 shrink-0 ${
                    chapterEndSleepCheckEnabled ? 'text-[#A855F7]' : 'text-[#64748B]'
                  }`}
                />
                <span className="truncate">Bölüm Sonu Uyku Kontrolü</span>
              </span>
              <span
                className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                  chapterEndSleepCheckEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                    chapterEndSleepCheckEnabled ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          </div>

          {/* Inline Speed Selector Popover */}
          {speedPickerOpen && (
            <div className="mb-3 p-2 rounded-2xl bg-[#12101E] border border-[#2A2442] flex flex-wrap items-center justify-center gap-1.5">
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
                        ? 'bg-[#8B5CF6] text-white shadow-[0_0_12px_rgba(139,92,246,0.5)]'
                        : 'bg-[#09080E] text-[#94A3B8] hover:text-[#E2E8F0] border border-[#2A2442]'
                    }`}
                  >
                    {rate}x
                  </button>
                );
              })}
            </div>
          )}

          {/* Bottom Control Row */}
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#2A2442]/60">
            <button
              type="button"
              onClick={() => setSpeedPickerOpen((prev) => !prev)}
              aria-label="Okuma hızını seç"
              aria-expanded={speedPickerOpen}
              className={`min-h-[44px] min-w-[68px] px-3.5 py-2 rounded-xl border text-xs font-bold tabular-nums inline-flex items-center justify-center gap-1.5 transition-colors ${
                speedPickerOpen
                  ? 'bg-[#8B5CF6]/20 border-[#8B5CF6]/60 text-[#DDD6FE]'
                  : 'bg-[#12101E] hover:bg-[#1A172B] border-[#2A2442] text-[#E2E8F0]'
              }`}
            >
              <span>{ttsRate}x</span>
            </button>

            <div className="flex items-center gap-2 text-xs text-[#94A3B8] truncate">
              {sleepTimerMode !== 'off' && (
                <button
                  type="button"
                  onClick={() => setOptionsOpen(true)}
                  className="inline-flex items-center gap-1.5 text-xs text-[#C4B5FD] tabular-nums hover:text-white transition-colors"
                >
                  <Moon className="w-3.5 h-3.5 text-[#A855F7]" />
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
              className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#12101E] hover:bg-[#1A172B] border border-[#2A2442] text-[#E2E8F0] inline-flex items-center justify-center transition-colors"
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {/* Three-Dot (...) Audio Options Sheet */}
      {optionsOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setOptionsOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Sesli Okuma Ayarları"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[86dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#12101E] border border-[#2A2442] shadow-[0_16px_48px_rgba(0,0,0,0.75)] p-5 pb-[calc(20px+var(--safe-bottom))] space-y-4"
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#2A2442]">
              <div className="inline-flex items-center gap-2">
                <Sliders className="w-4 h-4 text-[#A855F7]" />
                <h3 className="font-brand-gothic text-sm font-bold text-[#E2E8F0]">
                  Ses ve Oynatıcı Ayarları
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOptionsOpen(false)}
                aria-label="Ayarları kapat"
                className="min-h-[40px] min-w-[40px] rounded-full text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] flex items-center justify-center transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Voice Selection */}
            <div className="space-y-1.5">
              <label htmlFor="tts-sheet-voice" className="text-xs font-semibold text-[#94A3B8] flex items-center gap-1.5">
                <Volume2 className="w-3.5 h-3.5 text-[#A855F7]" />
                <span>Anlatıcı Sesi</span>
              </label>
              <select
                id="tts-sheet-voice"
                value={ttsVoiceURI}
                onChange={(e) => onChangeVoice(e.target.value)}
                className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-xs outline-none"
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
              <p className="text-[11px] text-[#94A3B8] leading-snug">
                {ttsVoiceURI === FREE_CLOUD_VOICE_ID
                  ? 'Ücretsiz Bulut Sesi kotasızdır ve kilit ekranında kesintisiz arka plan dinlemesi için önerilir.'
                  : 'Kilit ekranında kesintisiz arka plan dinlemesi için Ücretsiz Bulut Sesi (Kilit Ekranı Uyumlu) önerilir.'}
              </p>
            </div>

            {/* Pitch Profile */}
            <div className="space-y-1.5">
              <label htmlFor="tts-sheet-pitch" className="text-xs font-semibold text-[#94A3B8]">
                Ses Tonu Profili
              </label>
              <select
                id="tts-sheet-pitch"
                value={ttsPitch}
                onChange={(e) => onChangePitch(e.target.value as PitchProfileId)}
                className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-xs outline-none"
              >
                {PITCH_PROFILES.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Dialogue Voice Separation */}
            <div className="space-y-2 rounded-2xl bg-[#09080E]/75 border border-[#2A2442] p-3">
              <button
                type="button"
                role="switch"
                aria-checked={dialogueSeparation}
                onClick={onToggleDialogueSeparation}
                className="w-full min-h-[38px] flex items-center justify-between gap-3 text-left"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#E2E8F0]">
                    Diyalog Sesi Ayrımı
                  </div>
                  <div className="text-[11px] text-[#94A3B8] leading-snug">
                    Karakter konuşmalarını (“...”) anlatıcı tonundan ayırt eder
                  </div>
                </div>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    dialogueSeparation ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      dialogueSeparation ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>

              {dialogueSeparation && (
                <div className="pt-1 border-t border-[#2A2442]/60 space-y-1">
                  <label htmlFor="tts-dialogue-voice" className="text-[11px] font-medium text-[#94A3B8]">
                    Diyalog Sesi Seçimi
                  </label>
                  <select
                    id="tts-dialogue-voice"
                    value={dialogueVoiceURI}
                    onChange={(e) => onChangeDialogueVoice(e.target.value)}
                    className="w-full min-h-[38px] bg-[#12101E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-2.5 py-1.5 text-xs outline-none"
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
                <label htmlFor="tts-sheet-sleep" className="text-xs font-semibold text-[#94A3B8] flex items-center gap-1.5">
                  <Moon className="w-3.5 h-3.5 text-[#A855F7]" />
                  <span>Uyku Zamanlayıcısı</span>
                </label>
                <select
                  id="tts-sheet-sleep"
                  value={sleepTimerMode}
                  onChange={(e) => onChangeSleepTimer(e.target.value as SleepTimerMode)}
                  className="w-full min-h-[42px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-xs outline-none"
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
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0 text-left">
                  <ShieldCheck className="w-4 h-4 text-[#A855F7] shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate">Bölüm Sonu Uyku Kontrolü</span>
                    <span className="block text-[10px] text-[#94A3B8] leading-snug">
                      Bölüm bitince hafif uyarı çalar, 20 sn tepki yoksa okumayı durdurur
                    </span>
                  </span>
                </span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    chapterEndSleepCheckEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      chapterEndSleepCheckEnabled ? 'translate-x-4' : 'translate-x-0'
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
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8]'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0 text-left">
                  <Volume2 className="w-4 h-4 text-[#A855F7] shrink-0" />
                  <span className="min-w-0">
                    <span className="block truncate">Bölüm Sonu Uyarı Sesi</span>
                    <span className="block text-[10px] text-[#94A3B8] leading-snug">
                      Sayaç başlarken yumuşak iki tonlu uyarı sinyali çalar
                    </span>
                  </span>
                </span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    chapterEndChimeEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      chapterEndChimeEnabled ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>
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
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8]'
                }`}
              >
                <span className="truncate">Kulaklık Bağlantısı Kesilince Duraklat</span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    headphoneProtect ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      headphoneProtect ? 'translate-x-4' : 'translate-x-0'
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
                    ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0]'
                    : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8]'
                }`}
              >
                <span className="truncate">Otomatik Ses Dengeleme</span>
                <span
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                    volumeNormalize ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                      volumeNormalize ? 'translate-x-4' : 'translate-x-0'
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
                      ? 'bg-[#8B5CF6]/15 border-[#8B5CF6]/45 text-[#E2E8F0]'
                      : 'bg-[#09080E] border-[#2A2442] text-[#94A3B8]'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0 text-left">
                    <Bell className="w-3.5 h-3.5 text-[#A855F7] shrink-0" />
                    <span className="min-w-0">
                      <span className="block truncate">Bildirim Paneli Kontrol Kartı</span>
                      <span className="block text-[10px] text-[#94A3B8] truncate">
                        Bildirim çubuğuna Geri (~12 klm) / Oynat / İleri ekler
                      </span>
                    </span>
                  </span>
                  <span
                    className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 ${
                      notificationPanelEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                        notificationPanelEnabled ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>
              )}
            </div>

            {/* Pronunciation Rules */}
            <button
              type="button"
              onClick={() => {
                setOptionsOpen(false);
                onOpenPronunciationRules();
              }}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#09080E] hover:bg-[#1A172B] border border-[#2A2442] text-xs font-semibold text-[#E2E8F0] inline-flex items-center justify-center gap-2 transition-colors"
            >
              <AudioLines className="w-4 h-4 text-[#A855F7]" />
              <span>Telaffuz ve Okunuş Kuralları</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}
