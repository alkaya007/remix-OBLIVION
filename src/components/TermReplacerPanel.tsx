import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Replace, Square, Volume2 } from 'lucide-react';
import {
  AI_TURKISH_VOICES,
  FREE_CLOUD_VOICE_ID,
  FREE_CLOUD_VOICE_LABEL,
  FenrirTTS,
  PITCH_PROFILES,
  SUPPORTED_RATES
} from '../services/tts';
import type { PitchProfileId } from '../types';
import {
  replaceTermInPlainText,
  scanTermMatchesInChapters,
  type EditableChapter,
  type TermReplaceOptions
} from '../utils/chapterEditorUtils';

interface TermReplacerPanelProps {
  chapters: EditableChapter[];
  applyButtonLabel?: string;
  onApplyReplacement: (
    find: string,
    replaceWith: string,
    options: TermReplaceOptions
  ) => Promise<void> | void;
  onShowToast: (message: string, isError?: boolean) => void;
}

export function TermReplacerPanel({
  chapters,
  applyButtonLabel = 'Tüm Kitapta Değiştir',
  onApplyReplacement,
  onShowToast
}: TermReplacerPanelProps) {
  const [findTerm, setFindTerm] = useState('');
  const [debouncedFindTerm, setDebouncedFindTerm] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(true);
  const [applying, setApplying] = useState(false);

  const [sampleIndex, setSampleIndex] = useState(0);
  const [customTestText, setCustomTestText] = useState('');
  const [hasCustomTestText, setHasCustomTestText] = useState(false);

  // Local preview state & global voice preference controls (never overrides GlobalTts callbacks)
  const [activeAuditionMode, setActiveAuditionMode] = useState<'old' | 'new' | null>(null);
  const auditionTokenRef = useRef(0);
  const [ttsVoices, setTtsVoices] = useState<SpeechSynthesisVoice[]>(() => FenrirTTS.getVoices());
  const [ttsVoiceURI, setTtsVoiceURI] = useState(() => FenrirTTS.getVoiceURI());
  const [ttsRate, setTtsRate] = useState(() => FenrirTTS.getRate());
  const [ttsPitch, setTtsPitch] = useState<PitchProfileId>(() => FenrirTTS.getPitchProfile());

  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const handleVoicesChanged = () => {
        setTtsVoices(FenrirTTS.getVoices());
      };
      window.speechSynthesis.addEventListener?.('voiceschanged', handleVoicesChanged);
      return () => {
        window.speechSynthesis.removeEventListener?.('voiceschanged', handleVoicesChanged);
        auditionTokenRef.current += 1;
        FenrirTTS.stopPreview();
      };
    }

    return () => {
      auditionTokenRef.current += 1;
      FenrirTTS.stopPreview();
    };
  }, []);

  useEffect(() => {
    if (!findTerm) {
      setDebouncedFindTerm('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedFindTerm(findTerm);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [findTerm]);

  const options: TermReplaceOptions = useMemo(
    () => ({ caseSensitive, wholeWord }),
    [caseSensitive, wholeWord]
  );

  const matchSummary = useMemo(
    () => scanTermMatchesInChapters(chapters, debouncedFindTerm, options),
    [chapters, debouncedFindTerm, options]
  );

  const isScanning = findTerm !== debouncedFindTerm;

  // Auto-update audition sample sentence when search term changes (unless user typed custom text)
  useEffect(() => {
    if (hasCustomTestText) return;
    if (matchSummary.sampleSentences.length > 0) {
      const idx = sampleIndex % matchSummary.sampleSentences.length;
      setCustomTestText(matchSummary.sampleSentences[idx]);
    } else if (debouncedFindTerm.trim()) {
      setCustomTestText(debouncedFindTerm.trim());
    } else if (findTerm.trim()) {
      setCustomTestText(findTerm.trim());
    } else {
      setCustomTestText('');
    }
  }, [debouncedFindTerm, findTerm, hasCustomTestText, matchSummary.sampleSentences, sampleIndex]);

  const effectiveTestSentence = customTestText.trim() || findTerm.trim() || replaceTerm.trim();

  const replacedTestSentence = useMemo(() => {
    if (!effectiveTestSentence) return '';
    if (!findTerm) return replaceTerm.trim() || effectiveTestSentence;
    const res = replaceTermInPlainText(effectiveTestSentence, findTerm, replaceTerm, options);
    return res.text;
  }, [effectiveTestSentence, findTerm, options, replaceTerm]);

  const handleAudition = (mode: 'old' | 'new') => {
    const textToSpeak = mode === 'old' ? effectiveTestSentence : replacedTestSentence;
    if (!textToSpeak) {
      onShowToast('Dinlemek için önce bir terim veya örnek cümle girin.', true);
      return;
    }
    if (activeAuditionMode === mode) {
      auditionTokenRef.current += 1;
      FenrirTTS.stopPreview();
      setActiveAuditionMode(null);
      return;
    }
    const token = ++auditionTokenRef.current;
    FenrirTTS.stopPreview();
    setActiveAuditionMode(mode);
    FenrirTTS.speakPreview(textToSpeak, undefined, () => {
      if (auditionTokenRef.current === token) {
        setActiveAuditionMode(null);
      }
    });
  };

  const handleCycleSample = () => {
    setHasCustomTestText(false);
    if (matchSummary.sampleSentences.length > 0) {
      const nextIdx = (sampleIndex + 1) % matchSummary.sampleSentences.length;
      setSampleIndex(nextIdx);
      setCustomTestText(matchSummary.sampleSentences[nextIdx]);
    }
  };

  const handleApply = async () => {
    if (!findTerm) {
      onShowToast('Değiştirilecek terimi girin.', true);
      return;
    }
    if (matchSummary.totalMatches === 0) {
      onShowToast('Kitapta bu terimle eşleşen kayıt bulunamadı.', true);
      return;
    }
    setApplying(true);
    try {
      await onApplyReplacement(findTerm, replaceTerm, options);
      setHasCustomTestText(false);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Find & Replace Inputs */}
      <div className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl p-4 space-y-4">
        <div className="space-y-1">
          <h2 className="text-sm sm:text-base font-semibold text-[#E2E8F0]">
            Tüm Kitapta Terim / Okunuş Değiştir
          </h2>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Karakter adı, özel terim veya sesli okumada yanlış telaffuz edilen kelimeleri aşağıdaki
            dinleme paneliyle test edip tek tuşla tüm bölümlerde güncelleyin.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label htmlFor="term-find-input" className="text-xs font-semibold text-[#94A3B8]">
              Değiştirilecek Terim (Eski Hali)
            </label>
            <input
              id="term-find-input"
              type="text"
              value={findTerm}
              onChange={(e) => {
                setFindTerm(e.target.value);
                setHasCustomTestText(false);
                setSampleIndex(0);
              }}
              placeholder="Örn: Sunny, Qi, Aspect..."
              className="w-full min-h-[44px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2.5 text-sm outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="term-replace-input" className="text-xs font-semibold text-[#94A3B8]">
              Yeni Hali / Okunuşu
            </label>
            <input
              id="term-replace-input"
              type="text"
              value={replaceTerm}
              onChange={(e) => setReplaceTerm(e.target.value)}
              placeholder="Örn: Sani, Çi, Aspekt..."
              className="w-full min-h-[44px] bg-[#09080E] text-[#E2E8F0] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3.5 py-2.5 text-sm outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-[#CBD5E1]">
          <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
            <input
              type="checkbox"
              checked={wholeWord}
              onChange={(e) => setWholeWord(e.target.checked)}
              className="w-4 h-4 rounded accent-[#8B5CF6]"
            />
            <span>Tam kelime eşleşmesi</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer min-h-[36px]">
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(e) => setCaseSensitive(e.target.checked)}
              className="w-4 h-4 rounded accent-[#8B5CF6]"
            />
            <span>Büyük / küçük harf duyarlı</span>
          </label>
        </div>

        {/* Live Match Summary */}
        {findTerm.length > 0 && (
          <div className="rounded-xl bg-[#09080E]/85 border border-[#2A2442] px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-[#94A3B8]">Kitap içi eşleşme:</span>
            <span
              className={`font-semibold tabular-nums ${
                !isScanning && matchSummary.totalMatches > 0 ? 'text-[#C4B5FD]' : 'text-[#94A3B8]'
              }`}
            >
              {isScanning
                ? 'Taranıyor…'
                : `${matchSummary.matchedChapterCount} bölümde ${matchSummary.totalMatches} kez geçiyor`}
            </span>
          </div>
        )}
      </div>

      {/* Audio Audition Box */}
      <div className="bg-[#12101E]/80 backdrop-blur-md border border-[#2A2442] rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#E2E8F0]">
            <Volume2 className="w-4 h-4 text-[#A855F7]" />
            <span>Sesli Dinleme Önizlemesi</span>
          </div>

          {matchSummary.sampleSentences.length > 1 && (
            <button
              type="button"
              onClick={handleCycleSample}
              className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs text-[#E2E8F0] inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3 h-3 text-[#A855F7]" />
              <span>Kitaptan Başka Cümle Al</span>
            </button>
          )}
        </div>

        {/* Voice Controls */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
          <select
            value={ttsVoiceURI}
            onChange={(e) => setTtsVoiceURI(FenrirTTS.setVoice(e.target.value))}
            aria-label="Önizleme sesi"
            className="min-h-[38px] flex-1 min-w-[160px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2.5 py-1.5 text-xs outline-none truncate"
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

          <select
            value={ttsPitch}
            onChange={(e) =>
              setTtsPitch(FenrirTTS.setPitchProfile(e.target.value as PitchProfileId))
            }
            aria-label="Önizleme ses tonu"
            className="min-h-[38px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2 py-1.5 text-xs outline-none"
          >
            {PITCH_PROFILES.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.label}
              </option>
            ))}
          </select>

          <select
            value={ttsRate}
            onChange={(e) => setTtsRate(FenrirTTS.setRate(parseFloat(e.target.value)))}
            aria-label="Önizleme hızı"
            className="min-h-[38px] bg-[#09080E] text-[#E2E8F0] border border-[#2A2442] focus:border-[#8B5CF6] rounded-lg px-2 py-1.5 text-xs outline-none"
          >
            {SUPPORTED_RATES.map((rate) => (
              <option key={rate} value={rate}>
                {rate}x
              </option>
            ))}
          </select>
        </div>

        {/* Audition Sentence Input */}
        <div className="space-y-1.5">
          <label htmlFor="term-audition-text" className="text-xs font-semibold text-[#94A3B8]">
            Deneme Cümlesi (Kitaptan otomatik alınır veya kendiniz yazabilirsiniz)
          </label>
          <textarea
            id="term-audition-text"
            rows={2}
            value={customTestText}
            onChange={(e) => {
              setHasCustomTestText(true);
              setCustomTestText(e.target.value);
            }}
            placeholder="Dinleyerek test etmek istediğiniz cümleyi buraya yazın..."
            className="w-full bg-[#09080E] text-[#CBD5E1] placeholder:text-[#64748B] border border-[#2A2442] focus:border-[#8B5CF6] rounded-xl px-3 py-2 text-xs sm:text-sm leading-relaxed outline-none resize-y min-h-[64px]"
          />
        </div>

        {/* Before / After Preview Text & Audition Buttons */}
        {replacedTestSentence && findTerm && (
          <div className="rounded-xl bg-[#09080E]/85 border border-[#2A2442] p-3 text-xs space-y-1">
            <div className="text-[#94A3B8]">Yeni okunuş önizlemesi:</div>
            <div className="text-emerald-300 leading-relaxed">{replacedTestSentence}</div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!effectiveTestSentence}
            onClick={() => handleAudition('old')}
            className={`min-h-[42px] flex-1 min-w-[140px] px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-40 ${
              activeAuditionMode === 'old'
                ? 'bg-[#8B5CF6]/25 border-[#8B5CF6] text-[#E2E8F0]'
                : 'bg-[#1A172B] hover:bg-[#231F3A] border-[#2A2442] text-[#E2E8F0]'
            }`}
          >
            {activeAuditionMode === 'old' ? (
              <>
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Durdur</span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4 text-[#A855F7]" />
                <span>Eski Halini Dinle</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={!replacedTestSentence}
            onClick={() => handleAudition('new')}
            className={`min-h-[42px] flex-1 min-w-[140px] px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-40 ${
              activeAuditionMode === 'new'
                ? 'bg-emerald-600 border-emerald-400 text-white'
                : 'bg-emerald-600/20 hover:bg-emerald-600/30 border-emerald-500/40 text-emerald-200'
            }`}
          >
            {activeAuditionMode === 'new' ? (
              <>
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Durdur</span>
              </>
            ) : (
              <>
                <Volume2 className="w-4 h-4" />
                <span>Yeni Halini Dinle</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Apply Button */}
      <button
        type="button"
        disabled={applying || isScanning || !findTerm || matchSummary.totalMatches === 0}
        onClick={() => void handleApply()}
        className="min-h-[48px] w-full px-5 py-3 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-45 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_18px_rgba(139,92,246,0.38)] transition-all"
      >
        <Replace className="w-4 h-4" />
        <span>
          {applying
            ? 'Değişiklikler Uygulanıyor...'
            : isScanning
              ? 'Eşleşmeler Taranıyor...'
              : `${applyButtonLabel} (${matchSummary.totalMatches} eşleşme)`}
        </span>
      </button>
    </div>
  );
}
