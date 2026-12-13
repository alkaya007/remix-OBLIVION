import type { PitchProfile, PitchProfileId, TtsStatus } from '../types';
import { apiFetch } from '../utils/apiAuth';
import { isZeroOverwriteAttempt, readReadingProgressMirror } from './db';
import { FenrirMediaSession } from './mediaSession';
import { applyPronunciationRules, hasSpeakableSpeechText, sanitizeSpeechText } from './pronunciation';

const RATE_STORAGE_KEY = 'fenrir_tts_rate';
const VOICE_STORAGE_KEY = 'fenrir_tts_voice';
const PITCH_STORAGE_KEY = 'fenrir_tts_pitch_profile';
const HEADPHONE_PROTECT_KEY = 'oblivion_tts_headphone_protect';
const VOLUME_NORMALIZE_KEY = 'oblivion_tts_volume_normalize';
const DIALOGUE_SEP_KEY = 'oblivion_tts_dialogue_sep';
const DIALOGUE_VOICE_KEY = 'oblivion_tts_dialogue_voice';
const TTS_PROGRESS_PREFIX = 'oblivion_tts_progress_';

declare global {
  interface Window {
    __oblivionActiveUtterance?: SpeechSynthesisUtterance | null;
  }
}

export const SUPPORTED_RATES = [0.75, 1, 1.25, 1.5, 2, 2.5, 3, 3.5, 4] as const;

export const PITCH_PROFILES: PitchProfile[] = [
  { id: 'vadi', label: 'Vadi (Doğal)', pitch: 1.0 },
  { id: 'gol', label: 'Göl (Canlı)', pitch: 1.05 },
  { id: 'bulut', label: 'Bulut (Pes)', pitch: 0.9 }
];

export interface AiTurkishVoice {
  id: string;
  voiceName: string;
  label: string;
}

export const AI_TURKISH_VOICES: AiTurkishVoice[] = [
  { id: 'ai:Fenrir', voiceName: 'Fenrir', label: 'Fenrir — Tok Erkek (TR)' },
  { id: 'ai:Kore', voiceName: 'Kore', label: 'Kore — Duru Kadın (TR)' },
  { id: 'ai:Charon', voiceName: 'Charon', label: 'Charon — Derin Erkek (TR)' },
  { id: 'ai:Aoede', voiceName: 'Aoede', label: 'Aoede — Zarif Kadın (TR)' },
  { id: 'ai:Puck', voiceName: 'Puck', label: 'Puck — Dinamik Erkek (TR)' },
  { id: 'ai:Zephyr', voiceName: 'Zephyr', label: 'Zephyr — Sakin Kadın (TR)' },
  { id: 'ai:Orus', voiceName: 'Orus', label: 'Orus — Olgun Erkek (TR)' },
  { id: 'ai:Leda', voiceName: 'Leda', label: 'Leda — Doğal Kadın (TR)' }
];

const COMPLEMENTARY_AI_VOICE: Record<string, string> = {
  'ai:Fenrir': 'ai:Kore',
  'ai:Kore': 'ai:Fenrir',
  'ai:Charon': 'ai:Aoede',
  'ai:Aoede': 'ai:Charon',
  'ai:Puck': 'ai:Zephyr',
  'ai:Zephyr': 'ai:Puck',
  'ai:Orus': 'ai:Leda',
  'ai:Leda': 'ai:Orus'
};

export interface SpeechSentence {
  index: number;
  paragraphIndex: number;
  text: string;
  isDialogue: boolean;
  wordCount: number;
  baseDurationSec: number;
}

export interface StoredTtsProgress {
  chapterIndex: number;
  sentenceIndex: number;
  paragraphIndex: number;
  updatedAt: number;
}

export interface TtsCallbacks {
  onParagraphChange?: (index: number) => void;
  onSentenceChange?: (sentenceIndex: number, paragraphIndex: number) => void;
  onStateChange?: (status: TtsStatus) => void;
  onChapterEnd?: () => void;
  onVoicesChanged?: (voices: SpeechSynthesisVoice[]) => void;
  onError?: (error: Error) => void;
  onHeadphoneDisconnect?: () => void;
}

const hasSpeech =
  typeof window !== 'undefined' &&
  'speechSynthesis' in window &&
  typeof window.SpeechSynthesisUtterance !== 'undefined';

const synth = hasSpeech ? window.speechSynthesis : null;

export function saveTtsChapterProgress(
  bookId: string,
  chapterIndex: number,
  sentenceIndex: number,
  paragraphIndex: number,
  options?: { explicitReset?: boolean }
): void {
  if (!bookId || chapterIndex < 0 || sentenceIndex < 0) return;
  const explicitReset = Boolean(options?.explicitReset);
  if (!explicitReset && chapterIndex === 0 && sentenceIndex === 0 && paragraphIndex === 0) {
    const mirror = readReadingProgressMirror(bookId);
    if (isZeroOverwriteAttempt(mirror, 0, 0)) {
      return;
    }
    try {
      const existingRaw = localStorage.getItem(`${TTS_PROGRESS_PREFIX}${bookId}`);
      if (existingRaw) {
        const parsed = JSON.parse(existingRaw) as Partial<StoredTtsProgress>;
        if (typeof parsed.chapterIndex === 'number' && parsed.chapterIndex > 0) {
          return;
        }
      }
    } catch {
      // Ignore parse errors
    }
  }
  try {
    const payload: StoredTtsProgress = {
      chapterIndex,
      sentenceIndex: Math.max(0, Math.floor(sentenceIndex)),
      paragraphIndex: Math.max(0, Math.floor(paragraphIndex)),
      updatedAt: Date.now()
    };
    localStorage.setItem(`${TTS_PROGRESS_PREFIX}${bookId}`, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadTtsChapterProgress(
  bookId: string,
  chapterIndex: number
): StoredTtsProgress | null {
  if (!bookId) return null;
  try {
    const raw = localStorage.getItem(`${TTS_PROGRESS_PREFIX}${bookId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTtsProgress>;
    if (
      typeof parsed.chapterIndex === 'number' &&
      parsed.chapterIndex === chapterIndex &&
      typeof parsed.sentenceIndex === 'number' &&
      parsed.sentenceIndex >= 0
    ) {
      return {
        chapterIndex: parsed.chapterIndex,
        sentenceIndex: Math.floor(parsed.sentenceIndex),
        paragraphIndex:
          typeof parsed.paragraphIndex === 'number' && parsed.paragraphIndex >= 0
            ? Math.floor(parsed.paragraphIndex)
            : 0,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
      };
    }
  } catch {
    // Ignore parse errors
  }
  return null;
}

function loadSavedRate(): number {
  try {
    const raw = parseFloat(localStorage.getItem(RATE_STORAGE_KEY) || '');
    if (SUPPORTED_RATES.includes(raw as (typeof SUPPORTED_RATES)[number])) return raw;
  } catch {
    // Ignore storage errors
  }
  return 1;
}

function loadSavedVoice(): string {
  try {
    return localStorage.getItem(VOICE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function loadSavedPitchProfile(): PitchProfileId {
  try {
    const saved = localStorage.getItem(PITCH_STORAGE_KEY) as PitchProfileId | null;
    if (saved && PITCH_PROFILES.some((p) => p.id === saved)) return saved;
  } catch {
    // Ignore storage errors
  }
  return 'vadi';
}

function loadHeadphoneProtectEnabled(): boolean {
  try {
    return localStorage.getItem(HEADPHONE_PROTECT_KEY) !== 'false';
  } catch {
    return true;
  }
}

function loadVolumeNormalizeEnabled(): boolean {
  try {
    return localStorage.getItem(VOLUME_NORMALIZE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function loadDialogueSeparationEnabled(): boolean {
  try {
    return localStorage.getItem(DIALOGUE_SEP_KEY) === 'true';
  } catch {
    return false;
  }
}

function loadDialogueVoiceURI(): string {
  try {
    return localStorage.getItem(DIALOGUE_VOICE_KEY) || 'auto';
  } catch {
    return 'auto';
  }
}

function isTurkishVoice(voice: SpeechSynthesisVoice): boolean {
  const lang = (voice.lang || '').trim().toLowerCase();
  return lang === 'tr' || lang === 'tr-tr' || lang === 'tr_tr';
}

function isGoogleVoice(voice: SpeechSynthesisVoice): boolean {
  return (voice.name || '').toLowerCase().includes('google');
}

function isAiVoiceId(voiceURI: string): boolean {
  return voiceURI.startsWith('ai:');
}

/**
 * Generates a 1-second 16kHz 16-bit mono silent WAV Blob URL used to keep
 * the single persistent <audio> element active between AI TTS sentences.
 */
function createSilentBridgeWavBlobUrl(): string {
  const sampleRate = 16000;
  const durationSec = 1;
  const numSamples = sampleRate * durationSec;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, dataBytes, true);

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

const ABBREVIATIONS = new Set([
  'dr',
  'prof',
  'av',
  'alb',
  'yzb',
  'bkz',
  'vb',
  'vs',
  'yy',
  'örn',
  'orn',
  'sn',
  'dk',
  'sa',
  'mr',
  'mrs',
  'ms',
  'st',
  'no',
  'ing',
  'sf',
  'bl',
  'mad'
]);

function isLikelyDialogueSegment(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^[“"«'‘—–-]/.test(trimmed)) return true;
  if (/[”"»]$/.test(trimmed) && !/[“"«]/.test(trimmed.slice(0, -1))) return true;
  const quoteMatch = trimmed.match(/[“"][^”"]{3,}[”"]|«[^»]{3,}»/);
  return Boolean(quoteMatch && quoteMatch[0].length >= trimmed.length * 0.45);
}

function splitSingleParagraphIntoSentences(rawParagraph: string): string[] {
  const cleaned = rawParagraph.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= 75) return [cleaned];

  const out: string[] = [];
  let start = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') continue;

    // Consume consecutive punctuation marks like ... or ?!
    let end = i;
    while (
      end + 1 < cleaned.length &&
      (cleaned[end + 1] === '.' ||
        cleaned[end + 1] === '!' ||
        cleaned[end + 1] === '?' ||
        cleaned[end + 1] === '…')
    ) {
      end++;
    }

    // Consume trailing closing quotes/parentheses attached to sentence end
    while (
      end + 1 < cleaned.length &&
      (cleaned[end + 1] === '"' ||
        cleaned[end + 1] === '”' ||
        cleaned[end + 1] === '»' ||
        cleaned[end + 1] === "'" ||
        cleaned[end + 1] === '’' ||
        cleaned[end + 1] === ')')
    ) {
      end++;
    }

    const nextChar = cleaned[end + 1];
    if (nextChar !== ' ') {
      i = end;
      continue;
    }

    // Skip numbers like "1. bölüm" or decimals
    if (ch === '.') {
      const before = cleaned.slice(start, i);
      const tokenMatch = before.match(/([A-Za-zÇĞİÖŞÜçğıöşü0-9]+)$/);
      const token = tokenMatch ? tokenMatch[1].toLowerCase() : '';
      if (/^\d+$/.test(token) || (token.length <= 4 && ABBREVIATIONS.has(token))) {
        i = end;
        continue;
      }
    }

    const candidate = cleaned.slice(start, end + 1).trim();
    if (candidate.length >= 2) {
      out.push(candidate);
      start = end + 2;
    }
    i = end;
  }

  const remainder = cleaned.slice(start).trim();
  if (remainder) {
    out.push(remainder);
  }

  // Ensure no chunk exceeds 260 chars so Android SpeechSynthesis never hits engine timeouts
  const bounded: string[] = [];
  for (const piece of out) {
    if (piece.length <= 260) {
      bounded.push(piece);
      continue;
    }
    let cursor = 0;
    while (cursor < piece.length) {
      if (piece.length - cursor <= 260) {
        const tail = piece.slice(cursor).trim();
        if (tail) bounded.push(tail);
        break;
      }
      const slice = piece.slice(cursor, cursor + 260);
      let splitAt = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(', '), slice.lastIndexOf(' '));
      if (splitAt < 80) splitAt = 240;
      const chunk = piece.slice(cursor, cursor + splitAt + 1).trim();
      if (chunk) bounded.push(chunk);
      cursor += splitAt + 1;
    }
  }

  return bounded.length > 0 ? bounded : [cleaned];
}

export function splitParagraphsIntoSentences(
  paragraphs: string[],
  baseWpm = 160
): SpeechSentence[] {
  const sentences: SpeechSentence[] = [];
  const wordsPerSec = Math.max(1.5, baseWpm / 60);

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const raw = String(paragraphs[pIdx] || '').trim();
    if (!raw) continue;
    const parts = splitSingleParagraphIntoSentences(raw);
    for (const part of parts) {
      const words = part.split(/\s+/).filter(Boolean).length;
      const baseDurationSec = Math.max(1.2, words / wordsPerSec);
      sentences.push({
        index: sentences.length,
        paragraphIndex: pIdx,
        text: part,
        isDialogue: isLikelyDialogueSegment(part),
        wordCount: words,
        baseDurationSec
      });
    }
  }

  return sentences;
}

const MAX_CACHE_ENTRIES = 24;

class FenrirTTSEngine {
  private sentences: SpeechSentence[] = [];
  private currentIndex = 0;
  private rate = loadSavedRate();
  private voiceURI = loadSavedVoice();
  private pitchProfile: PitchProfileId = loadSavedPitchProfile();
  private headphoneProtectEnabled: boolean = loadHeadphoneProtectEnabled();
  private volumeNormalizeEnabled: boolean = loadVolumeNormalizeEnabled();
  private dialogueSeparationEnabled: boolean = loadDialogueSeparationEnabled();
  private dialogueVoiceURI: string = loadDialogueVoiceURI();
  private status: TtsStatus = 'stopped';

  private playbackCounter = 0;
  private activePlaybackId = '';
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private activeSentenceRef: SpeechSentence | null = null;
  private utteranceQueuedAt = 0;
  private utteranceStartedAt = 0;
  private utteranceStartedFired = false;
  private utteranceExpectedMs = 4000;
  private utteranceRetried = 0;
  private sentenceRetryCount = 0;
  private speechDispatchTimer: number | null = null;
  private browserHeartbeatTimer: number | null = null;

  private voices: SpeechSynthesisVoice[] = [];
  private callbacks: TtsCallbacks = {};

  private activeBookId: string | null = null;
  private isPreview = false;
  private previewOnEnd: (() => void) | null = null;

  private persistentAudio: HTMLAudioElement | null = null;
  private persistentAudioBound = false;
  private silentBridgeUrl: string | null = null;
  private currentSpeechUrl: string | null = null;
  private audioMode: 'idle' | 'bridge' | 'speech' | 'preview' = 'idle';
  private activeAudioPlaybackId = '';
  private activeAudioSentence: SpeechSentence | null = null;
  private isSwappingAudioSrc = false;
  private lastAudioSrcSwapAt = 0;
  private expectedAudioPause = false;
  private isApplyingAudioRate = false;
  private rateSyncAttemptsForSrc = 0;
  private activeAiVoiceName = 'Fenrir';

  private lastOutputIds = new Set<string>();
  private lastOutputCount = 0;
  private deviceListenerBound = false;
  private lastHeadphoneAlertAt = 0;

  private activeAbortController: AbortController | null = null;
  private audioCache = new Map<string, string>();
  private pendingFetches = new Map<string, Promise<string>>();

  constructor() {
    if (synth) {
      this.refreshVoices();
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', () => this.refreshVoices());
      } else {
        synth.onvoiceschanged = () => this.refreshVoices();
      }
    }
    this.bindDeviceChangeListener();
    FenrirMediaSession.addKeepAliveTickListener(() => {
      this.runBackgroundPlaybackTick();
    });
  }

  isSupported(): boolean {
    return true;
  }

  setCallbacks(callbacks: TtsCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  setActiveBookId(bookId: string | null): void {
    this.activeBookId = bookId;
  }

  private formatForSpeech(rawText: string, bookIdOverride?: string | null): string {
    const effectiveBookId = bookIdOverride !== undefined ? bookIdOverride : this.activeBookId;
    const withRules = applyPronunciationRules(rawText, effectiveBookId);
    const cleaned = sanitizeSpeechText(withRules);
    return hasSpeakableSpeechText(cleaned) ? cleaned : '';
  }

  private getSelectedPitchValue(): number {
    return PITCH_PROFILES.find((p) => p.id === this.pitchProfile)?.pitch ?? 1.0;
  }

  refreshVoices(): SpeechSynthesisVoice[] {
    if (!synth) return [];
    const raw = synth.getVoices() || [];
    const turkishOnly = raw.filter(isTurkishVoice);
    const sorted = turkishOnly.slice().sort((a, b) => {
      const gDiff = (isGoogleVoice(b) ? 1 : 0) - (isGoogleVoice(a) ? 1 : 0);
      if (gDiff !== 0) return gDiff;
      return (a.name || '').localeCompare(b.name || '', 'tr');
    });
    this.voices = sorted;

    if (!isAiVoiceId(this.voiceURI)) {
      if (sorted.length > 0) {
        const exists = sorted.some((v) => v.voiceURI === this.voiceURI);
        if (!exists && this.voiceURI !== 'browser:default') {
          this.voiceURI = sorted[0].voiceURI;
        }
      } else if (!this.voiceURI) {
        this.voiceURI = AI_TURKISH_VOICES[0].id;
      }
    }

    this.callbacks.onVoicesChanged?.(sorted);
    return sorted;
  }

  getVoices(): SpeechSynthesisVoice[] {
    return this.voices.length ? this.voices : this.refreshVoices();
  }

  private getSelectedBrowserVoice(overrideUri?: string): SpeechSynthesisVoice | null {
    if (!this.voices.length) this.refreshVoices();
    if (!this.voices.length) return null;
    const targetUri = overrideUri || this.voiceURI;
    return this.voices.find((v) => v.voiceURI === targetUri) || this.voices[0] || null;
  }

  private detachUtterance(u: SpeechSynthesisUtterance | null | undefined): void {
    if (!u) return;
    try {
      u.onstart = null;
      u.onend = null;
      u.onerror = null;
      u.onpause = null;
      u.onresume = null;
      u.onboundary = null;
    } catch {
      // Ignore
    }
  }

  private clearActiveUtteranceRefs(): void {
    this.detachUtterance(this.activeUtterance);
    this.activeUtterance = null;
    if (typeof window !== 'undefined') {
      this.detachUtterance(window.__oblivionActiveUtterance);
      window.__oblivionActiveUtterance = null;
    }
  }

  private clearSpeechTimers(): void {
    if (this.speechDispatchTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.speechDispatchTimer);
      this.speechDispatchTimer = null;
    }
    if (this.browserHeartbeatTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.browserHeartbeatTimer);
      this.browserHeartbeatTimer = null;
    }
  }

  private runBackgroundPlaybackTick(): void {
    if (this.status !== 'playing') return;

    if (isAiVoiceId(this.voiceURI) || !synth) return;

    if (synth.paused) {
      try {
        synth.resume();
      } catch {
        // Ignore
      }
      return;
    }

    const utterance = this.activeUtterance;
    const sentence = this.activeSentenceRef;
    const playbackId = this.activePlaybackId;
    if (!utterance || !sentence || !playbackId || this.speechDispatchTimer !== null) {
      return;
    }

    const now = Date.now();
    // If browser speech failed to start after queuing while screen is off, retry up to 2 times
    if (
      !this.utteranceStartedFired &&
      !synth.speaking &&
      !synth.pending &&
      now - this.utteranceQueuedAt > 1800
    ) {
      if (this.utteranceRetried < 2) {
        this.utteranceRetried++;
        this.utteranceQueuedAt = now;
        try {
          synth.cancel();
          synth.speak(utterance);
        } catch {
          // Ignore
        }
        return;
      }
    }

    const elapsedSinceStart =
      this.utteranceStartedAt > 0
        ? now - this.utteranceStartedAt
        : now - this.utteranceQueuedAt;

    // If synth stopped speaking without firing onend in background:
    if (!synth.speaking && !synth.pending) {
      const tooEarlyForCompletion =
        this.utteranceStartedFired &&
        elapsedSinceStart < Math.min(1200, this.utteranceExpectedMs * 0.45);

      if (tooEarlyForCompletion && this.sentenceRetryCount < 3) {
        this.sentenceRetryCount++;
        this.speakWithBrowser(sentence, this.formatForSpeech(sentence.text), playbackId, false);
        return;
      }

      const backgroundDropThresholdMs = Math.max(2200, this.utteranceExpectedMs * 1.15);
      if (elapsedSinceStart > backgroundDropThresholdMs) {
        this.handleBrowserSentenceComplete(sentence, utterance, playbackId);
        return;
      }
    }

    // Upper-bound watchdog if Android SpeechSynthesis gets stuck with synth.speaking === true
    const stuckSpeakingThresholdMs = Math.max(14000, this.utteranceExpectedMs * 2.8);
    if (elapsedSinceStart > stuckSpeakingThresholdMs) {
      try {
        synth.cancel();
      } catch {
        // Ignore
      }
      this.handleBrowserSentenceComplete(sentence, utterance, playbackId);
    }
  }

  private startBrowserHeartbeat(playbackId: string): void {
    if (typeof window === 'undefined' || !synth) return;
    if (this.browserHeartbeatTimer !== null) {
      window.clearInterval(this.browserHeartbeatTimer);
    }
    this.browserHeartbeatTimer = window.setInterval(() => {
      if (playbackId !== this.activePlaybackId || this.status !== 'playing') {
        if (this.browserHeartbeatTimer !== null) {
          window.clearInterval(this.browserHeartbeatTimer);
          this.browserHeartbeatTimer = null;
        }
        return;
      }
      this.runBackgroundPlaybackTick();
    }, 1500);
  }

  private syncMediaSessionPosition(): void {
    const timing = this.getEstimatedTiming();
    FenrirMediaSession.updatePositionState({
      duration: timing.totalSec,
      position: timing.elapsedSec,
      playbackRate: this.rate
    });
  }

  private enforceNavigatorPlayingState(): void {
    if (this.status !== 'playing') return;
    FenrirMediaSession.reinforcePlayingState();
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // Ignore
      }
    }
  }

  private emitState(nextStatus: TtsStatus): void {
    if (this.status === nextStatus) {
      if (nextStatus === 'playing') {
        this.enforceNavigatorPlayingState();
      }
      return;
    }
    this.status = nextStatus;
    FenrirMediaSession.setPlaybackState(
      nextStatus === 'playing' ? 'playing' : nextStatus === 'paused' ? 'paused' : 'none'
    );
    if (nextStatus === 'playing') {
      this.enforceNavigatorPlayingState();
    }
    if (nextStatus === 'playing' || nextStatus === 'paused') {
      this.syncMediaSessionPosition();
    }
    this.callbacks.onStateChange?.(nextStatus);
  }

  private finishPreview(): void {
    const cb = this.previewOnEnd;
    this.isPreview = false;
    this.previewOnEnd = null;
    cb?.();
  }

  private computeAiVoiceGain(voiceName: string): number {
    if (!this.volumeNormalizeEnabled) return 1.0;

    let gain =
      this.pitchProfile === 'gol' ? 0.92 : this.pitchProfile === 'bulut' ? 1.08 : 1.0;

    if (voiceName === 'Kore' || voiceName === 'Aoede' || voiceName === 'Puck') {
      gain *= 0.94;
    } else if (voiceName === 'Charon' || voiceName === 'Orus') {
      gain *= 1.07;
    }

    return Math.max(0.75, Math.min(1.25, Number(gain.toFixed(3))));
  }

  private computeBrowserUtteranceVolume(
    text: string,
    voice: SpeechSynthesisVoice | null,
    isDialogue = false
  ): number {
    if (!this.volumeNormalizeEnabled) return 1.0;

    let vol =
      this.pitchProfile === 'gol' ? 0.88 : this.pitchProfile === 'bulut' ? 1.0 : 0.94;

    if (voice && isGoogleVoice(voice)) {
      vol *= 0.95;
    }
    if (isDialogue || /["“”«»—!]/.test(text)) {
      vol *= 0.95;
    }

    return Math.max(0.65, Math.min(1.0, Number(vol.toFixed(3))));
  }

  private getSilentBridgeUrl(): string {
    if (!this.silentBridgeUrl) {
      this.silentBridgeUrl = createSilentBridgeWavBlobUrl();
    }
    return this.silentBridgeUrl;
  }

  private applyAudioRate(audio: HTMLAudioElement, targetRate: number): void {
    const safeRate =
      Number.isFinite(targetRate) && targetRate > 0
        ? Math.max(0.25, Math.min(4, targetRate))
        : 1;
    if (this.isApplyingAudioRate) return;
    this.isApplyingAudioRate = true;
    try {
      audio.preservesPitch = true;
      const legacyAudio = audio as HTMLAudioElement & { webkitPreservesPitch?: boolean };
      if ('webkitPreservesPitch' in legacyAudio) {
        legacyAudio.webkitPreservesPitch = true;
      }
      if (Math.abs(audio.defaultPlaybackRate - safeRate) > 0.001) {
        audio.defaultPlaybackRate = safeRate;
      }
      if (Math.abs(audio.playbackRate - safeRate) > 0.001) {
        audio.playbackRate = safeRate;
      }
    } finally {
      this.isApplyingAudioRate = false;
    }
  }

  private syncPersistentAudioRate(audio: HTMLAudioElement): void {
    if (this.audioMode === 'speech' || this.audioMode === 'preview') {
      this.applyAudioRate(audio, this.rate);
    } else if (this.audioMode === 'bridge') {
      this.applyAudioRate(audio, 1);
    }
  }

  private bindPersistentAudioListeners(audio: HTMLAudioElement): void {
    if (this.persistentAudioBound) return;
    this.persistentAudioBound = true;

    audio.addEventListener('playing', () => {
      this.syncPersistentAudioRate(audio);
      if (this.status === 'playing') {
        this.enforceNavigatorPlayingState();
      }
      if (
        this.audioMode === 'speech' &&
        this.status === 'playing' &&
        this.activeAudioPlaybackId === this.activePlaybackId
      ) {
        this.syncMediaSessionPosition();
      }
    });

    audio.addEventListener('loadedmetadata', () => {
      this.syncPersistentAudioRate(audio);
    });

    audio.addEventListener('loadeddata', () => {
      this.syncPersistentAudioRate(audio);
      if (this.status === 'playing') {
        this.enforceNavigatorPlayingState();
      }
    });

    audio.addEventListener('canplay', () => {
      this.syncPersistentAudioRate(audio);
    });

    audio.addEventListener('ratechange', () => {
      if (
        this.audioMode === 'idle' ||
        this.isSwappingAudioSrc ||
        this.isApplyingAudioRate ||
        this.rateSyncAttemptsForSrc >= 5
      ) {
        return;
      }
      const expectedRate =
        this.audioMode === 'speech' || this.audioMode === 'preview' ? this.rate : 1;
      if (
        Math.abs(audio.playbackRate - expectedRate) > 0.001 ||
        Math.abs(audio.defaultPlaybackRate - expectedRate) > 0.001
      ) {
        this.rateSyncAttemptsForSrc++;
        this.applyAudioRate(audio, expectedRate);
      }
    });

    audio.addEventListener('pause', () => {
      if (this.expectedAudioPause || this.audioMode === 'idle') return;
      if (this.status !== 'playing') return;

      this.enforceNavigatorPlayingState();

      const isRecentSwap =
        this.isSwappingAudioSrc || Date.now() - this.lastAudioSrcSwapAt < 400;
      const isHiddenScreen =
        typeof document !== 'undefined' && document.visibilityState === 'hidden';

      if (this.audioMode === 'bridge' || isRecentSwap || isHiddenScreen) {
        if (audio.paused) {
          void audio.play().catch(() => {});
        }
      }
    });

    audio.addEventListener('ended', () => {
      const mode = this.audioMode;
      const endedPlaybackId = this.activeAudioPlaybackId;
      const endedSentence = this.activeAudioSentence;

      if (mode === 'bridge') {
        if (this.status === 'playing') {
          this.enforceNavigatorPlayingState();
          audio.currentTime = 0;
          void audio.play().catch(() => {});
        }
        return;
      }

      if (mode === 'preview') {
        if (endedPlaybackId !== this.activePlaybackId) return;
        this.pausePersistentAudioToIdle();
        this.finishPreview();
        return;
      }

      if (mode === 'speech') {
        if (
          endedPlaybackId !== this.activePlaybackId ||
          this.status !== 'playing' ||
          !endedSentence
        ) {
          return;
        }
        const nextIdx = endedSentence.index + 1;
        if (nextIdx < this.sentences.length) {
          this.currentIndex = nextIdx;
          this.speakCurrent(false);
        } else {
          // Keep the 1s silent WAV loop active during async chapter transition
          this.switchToSilentBridge(endedPlaybackId);
          FenrirMediaSession.beginChapterTransition();
          this.emitState('stopped');
          this.callbacks.onChapterEnd?.();
        }
      }
    });

    audio.addEventListener('error', () => {
      if (this.audioMode === 'idle' || this.isSwappingAudioSrc) return;
      if (this.audioMode === 'bridge') return;
      if (this.activeAudioPlaybackId !== this.activePlaybackId) return;

      if (this.audioMode === 'preview') {
        this.pausePersistentAudioToIdle();
        this.finishPreview();
        this.callbacks.onError?.(new Error('Önizleme sesi oynatılamadı.'));
        return;
      }

      if (this.audioMode === 'speech') {
        this.pausePersistentAudioToIdle();
        this.emitState('stopped');
        this.callbacks.onError?.(new Error('Ses dosyası oynatılamadı.'));
      }
    });
  }

  private ensurePersistentAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null;
    if (!this.persistentAudio) {
      const audio = document.createElement('audio');
      audio.preload = 'auto';
      audio.setAttribute('playsinline', '');
      audio.setAttribute('webkit-playsinline', '');
      audio.setAttribute('aria-hidden', 'true');
      audio.style.position = 'fixed';
      audio.style.left = '-9999px';
      audio.style.top = '-9999px';
      audio.style.width = '1px';
      audio.style.height = '1px';
      audio.style.opacity = '0';
      audio.style.pointerEvents = 'none';
      if (document.body) {
        document.body.appendChild(audio);
      }
      this.persistentAudio = audio;
    } else if (document.body && !document.body.contains(this.persistentAudio)) {
      document.body.appendChild(this.persistentAudio);
    }
    this.bindPersistentAudioListeners(this.persistentAudio);
    return this.persistentAudio;
  }

  primePlayback(): void {
    FenrirMediaSession.primePlayback();
    const audio = this.ensurePersistentAudio();
    if (audio && isAiVoiceId(this.voiceURI)) {
      this.switchToSilentBridge(this.activePlaybackId || 'prime');
    }
  }

  isBrowserSpeechActive(): boolean {
    return Boolean(!isAiVoiceId(this.voiceURI) && this.status === 'playing' && synth && (synth.speaking || synth.pending));
  }

  isPlaybackProtectedFromPause(): boolean {
    if (this.status !== 'playing') return false;
    if (!isAiVoiceId(this.voiceURI)) {
      return this.isBrowserSpeechActive();
    }
    return (
      this.audioMode === 'bridge' ||
      this.isSwappingAudioSrc ||
      Date.now() - this.lastAudioSrcSwapAt < 800
    );
  }

  private computeEffectiveAudioVolume(voiceName: string): number {
    this.activeAiVoiceName = voiceName;
    if (!this.volumeNormalizeEnabled) {
      return 1.0;
    }
    const gainValue = this.computeAiVoiceGain(voiceName);
    // Apply direct hardware volume leveling (avoids AudioContext suspension when phone screen turns off)
    return Math.max(0.4, Math.min(1.0, Number((gainValue * 0.88).toFixed(3))));
  }

  private applyDirectAudioVolume(audio: HTMLAudioElement, voiceName: string): void {
    audio.volume = this.computeEffectiveAudioVolume(voiceName);
  }

  private async snapshotAudioOutputs(): Promise<void> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.enumerateDevices !== 'function'
    ) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter((d) => d.kind === 'audiooutput');
      this.lastOutputIds = new Set(outputs.map((d) => d.deviceId));
      this.lastOutputCount = outputs.length;
    } catch {
      // Ignore permission / enumeration errors
    }
  }

  handleExternalAudioInterruption(): void {
    if (!this.headphoneProtectEnabled) return;
    if (this.status !== 'playing' && !this.isPreview) return;

    if (this.isPreview) {
      this.cancelPreview();
    } else {
      this.pause();
    }

    const now = Date.now();
    if (now - this.lastHeadphoneAlertAt > 1200) {
      this.lastHeadphoneAlertAt = now;
      this.callbacks.onHeadphoneDisconnect?.();
    }
  }

  private bindDeviceChangeListener(): void {
    if (
      this.deviceListenerBound ||
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.addEventListener !== 'function'
    ) {
      return;
    }
    this.deviceListenerBound = true;
    void this.snapshotAudioOutputs();

    navigator.mediaDevices.addEventListener('devicechange', () => {
      void (async () => {
        if (!this.headphoneProtectEnabled || (this.status !== 'playing' && !this.isPreview)) {
          await this.snapshotAudioOutputs();
          return;
        }

        let shouldPause = false;
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const outputs = devices.filter((d) => d.kind === 'audiooutput');
          if (outputs.length > 0) {
            const currIds = new Set(outputs.map((d) => d.deviceId));

            const prevHadRemoved = Array.from(this.lastOutputIds).some((id) => !currIds.has(id));
            const countDecreased = outputs.length < this.lastOutputCount;
            if (prevHadRemoved || countDecreased) {
              shouldPause = true;
            }

            this.lastOutputIds = currIds;
            this.lastOutputCount = outputs.length;
          }
        } catch {
          shouldPause = false;
        }

        if (shouldPause) {
          this.handleExternalAudioInterruption();
        }
      })();
    });
  }

  private swapPersistentAudioSource(
    audio: HTMLAudioElement,
    nextSrc: string,
    options: {
      mode: 'bridge' | 'speech' | 'preview';
      loop: boolean;
      playbackRate: number;
      volume: number;
      playbackId: string;
      sentence: SpeechSentence | null;
    }
  ): void {
    const prevSpeechUrl = this.currentSpeechUrl;
    this.isSwappingAudioSrc = true;
    this.lastAudioSrcSwapAt = Date.now();
    this.expectedAudioPause = false;
    this.rateSyncAttemptsForSrc = 0;
    this.audioMode = options.mode;
    this.activeAudioPlaybackId = options.playbackId;
    this.activeAudioSentence = options.sentence;
    this.currentSpeechUrl = options.mode === 'bridge' ? null : nextSrc;

    try {
      audio.loop = options.loop;
      audio.volume = options.volume;
      // Set defaultPlaybackRate & playbackRate both before and after changing src:
      // assigning src invokes media load(), which resets playbackRate to defaultPlaybackRate.
      this.applyAudioRate(audio, options.playbackRate);
      if (audio.src !== nextSrc) {
        audio.src = nextSrc;
      }
      this.applyAudioRate(audio, options.playbackRate);
    } finally {
      this.isSwappingAudioSrc = false;
      if (prevSpeechUrl && prevSpeechUrl !== nextSrc && prevSpeechUrl !== this.silentBridgeUrl) {
        URL.revokeObjectURL(prevSpeechUrl);
      }
    }
  }

  private switchToSilentBridge(playbackId: string): void {
    const audio = this.ensurePersistentAudio();
    if (!audio) return;
    const bridgeUrl = this.getSilentBridgeUrl();
    const bridgeVolume = this.computeEffectiveAudioVolume(this.activeAiVoiceName);

    if (this.audioMode !== 'bridge' || audio.src !== bridgeUrl) {
      this.swapPersistentAudioSource(audio, bridgeUrl, {
        mode: 'bridge',
        loop: true,
        playbackRate: 1,
        volume: bridgeVolume,
        playbackId,
        sentence: null
      });
    } else {
      this.activeAudioPlaybackId = playbackId;
      this.activeAudioSentence = null;
      audio.loop = true;
      this.applyAudioRate(audio, 1);
    }

    if (this.status === 'playing') {
      this.enforceNavigatorPlayingState();
    }
    if (audio.paused) {
      void audio.play().catch(() => {});
    }
  }

  private pausePersistentAudioToIdle(): void {
    const prevSpeechUrl = this.currentSpeechUrl;
    this.currentSpeechUrl = null;
    this.audioMode = 'idle';
    this.activeAudioPlaybackId = '';
    this.activeAudioSentence = null;

    if (this.persistentAudio) {
      this.expectedAudioPause = true;
      try {
        if (!this.persistentAudio.paused) {
          this.persistentAudio.pause();
        }
        this.persistentAudio.loop = false;
      } catch {
        // Ignore
      } finally {
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            this.expectedAudioPause = false;
          }, 80);
        } else {
          this.expectedAudioPause = false;
        }
      }
    }

    if (prevSpeechUrl && prevSpeechUrl !== this.silentBridgeUrl) {
      URL.revokeObjectURL(prevSpeechUrl);
    }
  }

  private cancelSpeechInternal(preserveAiBridge = false): boolean {
    const hadActiveSynth = Boolean(synth && (synth.speaking || synth.pending || synth.paused));

    // 1. Invalidate any in-flight session id so stale callbacks become no-ops
    this.playbackCounter++;
    this.activePlaybackId = '';
    this.clearSpeechTimers();

    // 2. Detach old utterance listeners BEFORE calling synth.cancel() to prevent Android race-condition onend/onerror triggers
    this.clearActiveUtteranceRefs();
    this.activeSentenceRef = null;

    // 3. Abort any in-flight AI audio fetch and either preserve keep-alive bridge or pause persistent audio
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    if (preserveAiBridge && isAiVoiceId(this.voiceURI)) {
      this.switchToSilentBridge('transition');
    } else {
      this.pausePersistentAudioToIdle();
    }

    // 4. Cancel browser queue cleanly (including Chromium's paused-queue quirk)
    if (synth) {
      try {
        const wasPaused = synth.paused;
        synth.cancel();
        if (wasPaused) {
          synth.resume();
          synth.cancel();
        }
      } catch {
        // Ignore
      }
    }

    return hadActiveSynth;
  }

  private findNextNonEmptyIndex(fromIndex: number): number {
    for (let i = Math.max(0, fromIndex); i < this.sentences.length; i++) {
      const candidate = this.sentences[i];
      if (!candidate) continue;
      if (hasSpeakableSpeechText(this.formatForSpeech(candidate.text))) {
        return i;
      }
    }
    return -1;
  }

  private base64ToWavUrl(base64: string, mimeType: string): string {
    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  private setCacheEntry(key: string, dataUri: string): void {
    if (this.audioCache.has(key)) {
      this.audioCache.delete(key);
    } else if (this.audioCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey) this.audioCache.delete(oldestKey);
    }
    this.audioCache.set(key, dataUri);
  }

  private resolveEffectiveAiVoice(isDialogue: boolean): AiTurkishVoice {
    if (this.dialogueSeparationEnabled && isDialogue) {
      if (this.dialogueVoiceURI && isAiVoiceId(this.dialogueVoiceURI)) {
        const chosen = AI_TURKISH_VOICES.find((v) => v.id === this.dialogueVoiceURI);
        if (chosen) return chosen;
      }
      const pairedId = COMPLEMENTARY_AI_VOICE[this.voiceURI];
      if (pairedId) {
        const paired = AI_TURKISH_VOICES.find((v) => v.id === pairedId);
        if (paired) return paired;
      }
    }
    return AI_TURKISH_VOICES.find((v) => v.id === this.voiceURI) || AI_TURKISH_VOICES[0];
  }

  private getCachedAiAudioData(
    text: string,
    voiceName: string
  ): { base64: string; mimeType: string } | null {
    const cacheKey = `${voiceName}|${this.pitchProfile}|${text}`;
    const cached = this.audioCache.get(cacheKey);
    if (!cached) return null;
    const [mimeType, base64] = cached.split('::');
    return { base64, mimeType };
  }

  private async fetchAiAudioData(
    text: string,
    voiceName: string,
    signal?: AbortSignal
  ): Promise<{ base64: string; mimeType: string }> {
    const cacheKey = `${voiceName}|${this.pitchProfile}|${text}`;
    const cached = this.getCachedAiAudioData(text, voiceName);
    if (cached) {
      return cached;
    }

    const existingPromise = this.pendingFetches.get(cacheKey);
    if (existingPromise) {
      const packed = await existingPromise;
      const [mimeType, base64] = packed.split('::');
      return { base64, mimeType };
    }

    const fetchPromise = (async () => {
      const res = await apiFetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voiceName,
          pitchProfile: this.pitchProfile
        }),
        signal
      });

      const payload = (await res.json().catch(() => ({}))) as {
        audioBase64?: string;
        mimeType?: string;
        error?: string;
      };

      if (!res.ok || !payload.audioBase64) {
        throw new Error(payload.error || 'Seslendirme verisi alınamadı.');
      }

      const mimeType = payload.mimeType || 'audio/wav';
      const packed = `${mimeType}::${payload.audioBase64}`;
      this.setCacheEntry(cacheKey, packed);
      return packed;
    })();

    this.pendingFetches.set(cacheKey, fetchPromise);
    try {
      const packed = await fetchPromise;
      const [mimeType, base64] = packed.split('::');
      return { base64, mimeType };
    } finally {
      this.pendingFetches.delete(cacheKey);
    }
  }

  private prefetchNextAiSentence(fromIndex: number): void {
    const firstNextIdx = this.findNextNonEmptyIndex(fromIndex + 1);
    if (firstNextIdx === -1) return;
    const targets = [firstNextIdx];
    const secondNextIdx = this.findNextNonEmptyIndex(firstNextIdx + 1);
    if (secondNextIdx !== -1) targets.push(secondNextIdx);

    for (const idx of targets) {
      const nextSentence = this.sentences[idx];
      if (!nextSentence) continue;
      const nextSpoken = this.formatForSpeech(nextSentence.text);
      const nextVoice = this.resolveEffectiveAiVoice(nextSentence.isDialogue);
      void this.fetchAiAudioData(nextSpoken, nextVoice.voiceName).catch(() => {
        // Prefetch failures are non-blocking
      });
    }
  }

  private emitSentenceProgress(sentence: SpeechSentence): void {
    this.syncMediaSessionPosition();
    this.callbacks.onSentenceChange?.(sentence.index, sentence.paragraphIndex);
    this.callbacks.onParagraphChange?.(sentence.paragraphIndex);
  }

  private handleBrowserSentenceComplete(
    sentence: SpeechSentence,
    utterance: SpeechSynthesisUtterance,
    playbackId: string
  ): void {
    if (playbackId !== this.activePlaybackId || this.status !== 'playing') return;

    this.detachUtterance(utterance);
    this.activeSentenceRef = null;
    const nextIdx = sentence.index + 1;
    if (nextIdx < this.sentences.length) {
      this.currentIndex = nextIdx;
      // Advance naturally without calling synth.cancel() to prevent Android queue race conditions
      this.speakCurrent(false);
    } else {
      this.clearSpeechTimers();
      this.clearActiveUtteranceRefs();
      FenrirMediaSession.beginChapterTransition();
      this.emitState('stopped');
      this.callbacks.onChapterEnd?.();
    }
  }

  private async playAudioWithRetry(audio: HTMLAudioElement, playbackId: string): Promise<void> {
    try {
      await audio.play();
    } catch (err: unknown) {
      if (playbackId !== this.activePlaybackId || this.status !== 'playing') {
        throw new DOMException('Playback aborted', 'AbortError');
      }
      if (err instanceof DOMException && err.name === 'AbortError' && !audio.paused) {
        return;
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 180));
      if (playbackId !== this.activePlaybackId || this.status !== 'playing') {
        throw new DOMException('Playback aborted', 'AbortError');
      }
      await audio.play();
    }
  }

  private async speakWithAi(
    sentence: SpeechSentence,
    spokenText: string,
    playbackId: string
  ): Promise<void> {
    const aiVoice = this.resolveEffectiveAiVoice(sentence.isDialogue);
    const controller = new AbortController();
    this.activeAbortController = controller;

    this.emitState('playing');
    this.enforceNavigatorPlayingState();
    this.emitSentenceProgress(sentence);

    const audio = this.ensurePersistentAudio();
    if (!audio) {
      this.emitState('stopped');
      this.callbacks.onError?.(new Error('Ses oynatıcısı başlatılamadı.'));
      return;
    }

    try {
      let audioData = this.getCachedAiAudioData(spokenText, aiVoice.voiceName);
      if (!audioData) {
        // Keep the persistent <audio> element running a 1s silent WAV loop while awaiting network fetch
        this.switchToSilentBridge(playbackId);
        audioData = await this.fetchAiAudioData(
          spokenText,
          aiVoice.voiceName,
          controller.signal
        );
      }

      if (playbackId !== this.activePlaybackId || this.status !== 'playing') {
        return;
      }

      const objectUrl = this.base64ToWavUrl(audioData.base64, audioData.mimeType);
      this.swapPersistentAudioSource(audio, objectUrl, {
        mode: 'speech',
        loop: false,
        playbackRate: this.rate,
        volume: this.computeEffectiveAudioVolume(aiVoice.voiceName),
        playbackId,
        sentence
      });

      this.prefetchNextAiSentence(sentence.index);
      this.enforceNavigatorPlayingState();
      this.applyAudioRate(audio, this.rate);

      await this.playAudioWithRetry(audio, playbackId);
      if (playbackId === this.activePlaybackId && this.status === 'playing') {
        if (this.audioMode === 'speech') {
          this.applyAudioRate(audio, this.rate);
        }
        this.enforceNavigatorPlayingState();
      }
    } catch (err: unknown) {
      if (playbackId !== this.activePlaybackId) return;
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      this.pausePersistentAudioToIdle();
      this.emitState('stopped');
      this.callbacks.onError?.(
        err instanceof Error ? err : new Error('Yapay zeka seslendirme hatası.')
      );
    }
  }

  private speakWithBrowser(
    sentence: SpeechSentence,
    spokenText: string,
    playbackId: string,
    delayBeforeSpeak: boolean
  ): void {
    if (!hasSpeech || !synth) {
      this.emitState('stopped');
      this.callbacks.onError?.(
        new Error(
          'Bu tarayıcı yerel sesli okumayı desteklemiyor. Doğal Türkçe seslerden birini seçebilirsiniz.'
        )
      );
      return;
    }

    const utterance = new SpeechSynthesisUtterance(spokenText);

    // Dialogue separation subtly adjusts tone/rate for quoted dialogue when enabled
    let effectivePitch = this.getSelectedPitchValue();
    let effectiveRate = this.rate;
    let voiceOverrideUri: string | undefined;

    if (this.dialogueSeparationEnabled && sentence.isDialogue) {
      if (
        this.dialogueVoiceURI &&
        this.dialogueVoiceURI !== 'auto' &&
        !isAiVoiceId(this.dialogueVoiceURI)
      ) {
        voiceOverrideUri = this.dialogueVoiceURI;
      } else {
        effectivePitch = Math.min(1.35, Number((effectivePitch + 0.12).toFixed(2)));
        effectiveRate = Math.max(0.75, Math.min(4, Number((effectiveRate * 0.98).toFixed(2))));
      }
    }

    utterance.rate = effectiveRate;
    utterance.pitch = effectivePitch;

    const voice = this.getSelectedBrowserVoice(voiceOverrideUri);
    utterance.volume = this.computeBrowserUtteranceVolume(
      sentence.text,
      voice,
      sentence.isDialogue
    );
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang || 'tr-TR';
    } else {
      utterance.lang = 'tr-TR';
    }

    // Store strong references outside closure so Android Chrome never GC's the utterance mid-playback
    this.clearActiveUtteranceRefs();
    this.activeUtterance = utterance;
    this.activeSentenceRef = sentence;
    this.utteranceStartedFired = false;
    this.utteranceRetried = 0;
    this.utteranceQueuedAt = Date.now();
    this.utteranceStartedAt = 0;
    this.utteranceExpectedMs = Math.max(
      2000,
      Math.round((sentence.baseDurationSec / Math.max(0.5, effectiveRate)) * 1000)
    );
    if (typeof window !== 'undefined') {
      window.__oblivionActiveUtterance = utterance;
    }

    utterance.onstart = () => {
      if (playbackId !== this.activePlaybackId) return;
      this.utteranceStartedFired = true;
      this.utteranceStartedAt = Date.now();
      this.emitState('playing');
    };

    utterance.onend = () => {
      this.handleBrowserSentenceComplete(sentence, utterance, playbackId);
    };

    utterance.onerror = (event) => {
      if (playbackId !== this.activePlaybackId) return;
      const errType = event?.error;
      if (errType === 'canceled' || errType === 'interrupted') {
        if (this.status === 'playing' && this.sentenceRetryCount < 3 && typeof window !== 'undefined') {
          this.sentenceRetryCount++;
          if (this.speechDispatchTimer !== null) {
            window.clearTimeout(this.speechDispatchTimer);
          }
          this.speechDispatchTimer = window.setTimeout(() => {
            this.speechDispatchTimer = null;
            if (playbackId !== this.activePlaybackId || this.status !== 'playing') return;
            this.speakWithBrowser(sentence, spokenText, playbackId, false);
          }, 260);
        }
        return;
      }
      this.clearSpeechTimers();
      this.clearActiveUtteranceRefs();
      this.activeSentenceRef = null;
      this.emitState('stopped');
      this.callbacks.onError?.(new Error(`Sesli okuma hatası: ${errType || 'bilinmeyen hata'}`));
    };

    this.emitState('playing');
    this.emitSentenceProgress(sentence);
    this.startBrowserHeartbeat(playbackId);

    const dispatchSpeak = () => {
      if (playbackId !== this.activePlaybackId || this.status !== 'playing') return;
      this.utteranceQueuedAt = Date.now();
      try {
        synth.speak(utterance);
      } catch (err) {
        this.clearSpeechTimers();
        this.clearActiveUtteranceRefs();
        this.activeSentenceRef = null;
        this.emitState('stopped');
        this.callbacks.onError?.(err instanceof Error ? err : new Error('Sesli okuma başlatılamadı.'));
      }
    };

    const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (delayBeforeSpeak && !isHidden && typeof window !== 'undefined') {
      this.speechDispatchTimer = window.setTimeout(() => {
        this.speechDispatchTimer = null;
        dispatchSpeak();
      }, 35);
    } else {
      dispatchSpeak();
    }
  }

  private speakCurrent(delayBeforeSpeak: boolean): void {
    const nextIdx = this.findNextNonEmptyIndex(this.currentIndex);
    if (nextIdx === -1) {
      this.clearSpeechTimers();
      this.clearActiveUtteranceRefs();
      this.activeSentenceRef = null;
      FenrirMediaSession.beginChapterTransition();
      this.emitState('stopped');
      this.callbacks.onChapterEnd?.();
      return;
    }

    this.currentIndex = nextIdx;
    this.sentenceRetryCount = 0;
    const sentence = this.sentences[nextIdx];
    const spokenText = this.formatForSpeech(sentence.text);
    const playbackId = `pb_${Date.now()}_${++this.playbackCounter}`;
    this.activePlaybackId = playbackId;

    if (isAiVoiceId(this.voiceURI)) {
      void this.speakWithAi(sentence, spokenText, playbackId);
    } else {
      this.speakWithBrowser(sentence, spokenText, playbackId, delayBeforeSpeak);
    }
  }

  private getEffectiveBaseWpm(): number {
    return isAiVoiceId(this.voiceURI) ? 150 : 165;
  }

  setChapterParagraphs(
    paragraphs: string[],
    restoreSentenceIndex?: number | null,
    fallbackParagraphIndex = 0
  ): SpeechSentence[] {
    const built = splitParagraphsIntoSentences(paragraphs, this.getEffectiveBaseWpm());
    this.sentences = built;

    if (built.length === 0) {
      this.currentIndex = 0;
      return built;
    }

    if (
      typeof restoreSentenceIndex === 'number' &&
      !Number.isNaN(restoreSentenceIndex) &&
      restoreSentenceIndex >= 0
    ) {
      this.currentIndex = Math.min(built.length - 1, Math.floor(restoreSentenceIndex));
    } else {
      const pIdx = Math.max(0, Math.floor(fallbackParagraphIndex));
      const matched = built.findIndex((s) => s.paragraphIndex >= pIdx);
      this.currentIndex = matched >= 0 ? matched : 0;
    }

    return built;
  }

  // Backward-compatible method for paragraph-indexed callers
  setParagraphs(paragraphs: string[], startParagraphIndex = 0): void {
    this.setChapterParagraphs(paragraphs, null, startParagraphIndex);
  }

  restoreSentences(sentences: SpeechSentence[], currentSentenceIndex = 0): void {
    this.sentences = sentences.slice();
    if (this.sentences.length === 0) {
      this.currentIndex = 0;
      return;
    }
    this.currentIndex = Math.max(
      0,
      Math.min(this.sentences.length - 1, Math.floor(currentSentenceIndex))
    );
  }

  getSentences(): SpeechSentence[] {
    return this.sentences;
  }

  getTotalSentences(): number {
    return this.sentences.length;
  }

  getCurrentSentenceIndex(): number {
    return this.currentIndex;
  }

  // Returns paragraph index of current sentence for legacy callers
  getCurrentIndex(): number {
    return this.sentences[this.currentIndex]?.paragraphIndex ?? 0;
  }

  getSentenceIndexForParagraph(paragraphIndex: number): number {
    const idx = this.sentences.findIndex((s) => s.paragraphIndex >= paragraphIndex);
    return idx >= 0 ? idx : 0;
  }

  getEstimatedTiming(sentenceIdxOverride?: number): {
    elapsedSec: number;
    totalSec: number;
    currentSentenceIndex: number;
    totalSentences: number;
  } {
    const totalSentences = this.sentences.length;
    if (totalSentences === 0) {
      return { elapsedSec: 0, totalSec: 0, currentSentenceIndex: 0, totalSentences: 0 };
    }

    const activeRate = Math.max(0.5, this.rate || 1);
    const safeIdx = Math.max(
      0,
      Math.min(
        totalSentences - 1,
        typeof sentenceIdxOverride === 'number' ? sentenceIdxOverride : this.currentIndex
      )
    );

    let totalBaseSec = 0;
    let elapsedBaseSec = 0;
    for (let i = 0; i < totalSentences; i++) {
      const d = this.sentences[i].baseDurationSec;
      totalBaseSec += d;
      if (i < safeIdx) {
        elapsedBaseSec += d;
      }
    }

    return {
      elapsedSec: Math.round(elapsedBaseSec / activeRate),
      totalSec: Math.max(1, Math.round(totalBaseSec / activeRate)),
      currentSentenceIndex: safeIdx,
      totalSentences
    };
  }

  playFromSentence(sentenceIndex?: number): void {
    this.finishPreview();
    this.primePlayback();
    if (typeof sentenceIndex === 'number' && !Number.isNaN(sentenceIndex)) {
      this.currentIndex = Math.max(
        0,
        Math.min(Math.max(0, this.sentences.length - 1), Math.floor(sentenceIndex))
      );
    }
    void this.snapshotAudioOutputs();
    const hadActiveSynth = this.cancelSpeechInternal(true);
    this.speakCurrent(hadActiveSynth);
  }

  playFromParagraph(paragraphIndex: number): void {
    const targetSentenceIdx = this.getSentenceIndexForParagraph(paragraphIndex);
    this.playFromSentence(targetSentenceIdx);
  }

  // Backward-compatible play(paragraphs?, startParagraphIndex?)
  play(paragraphs?: string[], startParagraphIndex?: number): void {
    this.finishPreview();
    this.primePlayback();
    if (paragraphs !== undefined) {
      this.setChapterParagraphs(paragraphs, null, startParagraphIndex ?? 0);
    } else if (typeof startParagraphIndex === 'number' && !Number.isNaN(startParagraphIndex)) {
      this.currentIndex = this.getSentenceIndexForParagraph(startParagraphIndex);
    }
    void this.snapshotAudioOutputs();
    const hadActiveSynth = this.cancelSpeechInternal(true);
    this.speakCurrent(hadActiveSynth);
  }

  seekToSentence(sentenceIndex: number): number {
    if (this.sentences.length === 0) return 0;
    const clamped = Math.max(
      0,
      Math.min(this.sentences.length - 1, Math.floor(sentenceIndex))
    );
    this.currentIndex = clamped;
    const target = this.sentences[clamped];

    if (this.status === 'playing') {
      const hadActiveSynth = this.cancelSpeechInternal(true);
      this.speakCurrent(hadActiveSynth);
    } else if (target) {
      this.emitSentenceProgress(target);
    }
    return clamped;
  }

  seekToSeconds(targetSec: number): number {
    if (this.sentences.length === 0) return 0;
    const activeRate = Math.max(0.5, this.rate || 1);
    const targetBaseSec = Math.max(0, targetSec) * activeRate;
    let accumulated = 0;
    let targetIdx = 0;
    for (let i = 0; i < this.sentences.length; i++) {
      const dur = this.sentences[i]?.baseDurationSec ?? 2;
      if (accumulated + dur * 0.5 >= targetBaseSec) {
        targetIdx = i;
        break;
      }
      accumulated += dur;
      targetIdx = i;
    }
    return this.seekToSentence(targetIdx);
  }

  seekBySeconds(deltaSeconds: number): number {
    if (this.sentences.length === 0) return 0;
    const activeRate = Math.max(0.5, this.rate || 1);
    const targetDeltaBase = Math.abs(deltaSeconds) * activeRate;

    let targetIdx = this.currentIndex;
    let accumulated = 0;

    if (deltaSeconds < 0) {
      if (targetIdx > 0) {
        targetIdx--;
        accumulated += this.sentences[targetIdx]?.baseDurationSec ?? 2;
        while (targetIdx > 0 && accumulated < targetDeltaBase) {
          targetIdx--;
          accumulated += this.sentences[targetIdx]?.baseDurationSec ?? 2;
        }
      }
    } else if (deltaSeconds > 0) {
      if (targetIdx < this.sentences.length - 1) {
        accumulated += this.sentences[targetIdx]?.baseDurationSec ?? 2;
        targetIdx++;
        while (targetIdx < this.sentences.length - 1 && accumulated < targetDeltaBase) {
          accumulated += this.sentences[targetIdx]?.baseDurationSec ?? 2;
          targetIdx++;
        }
      }
    }

    return this.seekToSentence(targetIdx);
  }

  /**
   * Word/clause-based seek that is completely independent of playback rate.
   * Jumps ~10-15 words (at least 1 sentence/clause) forward or backward.
   */
  seekByWords(deltaWords = 12): number {
    if (this.sentences.length === 0) return 0;
    const targetWords = Math.max(10, Math.min(15, Math.abs(Math.round(deltaWords)) || 12));
    let targetIdx = this.currentIndex;

    if (deltaWords > 0) {
      if (targetIdx < this.sentences.length - 1) {
        let accumulated = this.sentences[targetIdx]?.wordCount || 1;
        targetIdx++;
        while (
          targetIdx < this.sentences.length - 1 &&
          accumulated < targetWords &&
          accumulated + (this.sentences[targetIdx]?.wordCount || 1) <= 15
        ) {
          accumulated += this.sentences[targetIdx]?.wordCount || 1;
          targetIdx++;
        }
      }
    } else if (deltaWords < 0) {
      if (targetIdx > 0) {
        targetIdx--;
        let accumulated = this.sentences[targetIdx]?.wordCount || 1;
        while (
          targetIdx > 0 &&
          accumulated < targetWords &&
          accumulated + (this.sentences[targetIdx - 1]?.wordCount || 1) <= 15
        ) {
          targetIdx--;
          accumulated += this.sentences[targetIdx]?.wordCount || 1;
        }
      }
    }

    return this.seekToSentence(targetIdx);
  }

  pause(): void {
    if (this.isPreview) {
      this.stopPreview();
      return;
    }
    if (this.status !== 'playing') {
      if (this.audioMode === 'bridge') {
        this.pausePersistentAudioToIdle();
      }
      return;
    }
    this.cancelSpeechInternal(false);
    this.emitState('paused');
  }

  stop(): void {
    this.finishPreview();
    this.cancelSpeechInternal(false);
    FenrirMediaSession.endChapterTransition(false);
    if (this.status === 'stopped') {
      FenrirMediaSession.setPlaybackState('none');
    } else {
      this.emitState('stopped');
    }
  }

  stopPreview(): void {
    if (!this.isPreview) return;
    this.cancelSpeechInternal(false);
    this.finishPreview();
  }

  cancelPreview(): void {
    if (!this.isPreview) return;
    this.isPreview = false;
    this.previewOnEnd = null;
    this.cancelSpeechInternal(false);
  }

  speakPreview(rawText: string, bookId?: string | null, onEnd?: () => void): void {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) {
      onEnd?.();
      return;
    }

    this.primePlayback();
    const hadActiveSynth = this.cancelSpeechInternal(false);
    if (this.status !== 'stopped') {
      this.emitState('stopped');
    }

    const spokenText = this.formatForSpeech(trimmed, bookId ?? this.activeBookId);
    if (!spokenText) {
      onEnd?.();
      return;
    }

    this.finishPreview();
    this.isPreview = true;
    this.previewOnEnd = onEnd || null;

    const playbackId = `prev_${Date.now()}_${++this.playbackCounter}`;
    this.activePlaybackId = playbackId;

    if (isAiVoiceId(this.voiceURI)) {
      const aiVoice =
        AI_TURKISH_VOICES.find((v) => v.id === this.voiceURI) || AI_TURKISH_VOICES[0];
      const controller = new AbortController();
      this.activeAbortController = controller;

      void (async () => {
        try {
          const audio = this.ensurePersistentAudio();
          if (!audio) {
            throw new Error('Ses oynatıcısı başlatılamadı.');
          }
          const { base64, mimeType } = await this.fetchAiAudioData(
            spokenText,
            aiVoice.voiceName,
            controller.signal
          );
          if (playbackId !== this.activePlaybackId || !this.isPreview) return;
          const objectUrl = this.base64ToWavUrl(base64, mimeType);
          this.swapPersistentAudioSource(audio, objectUrl, {
            mode: 'preview',
            loop: false,
            playbackRate: this.rate,
            volume: this.computeEffectiveAudioVolume(aiVoice.voiceName),
            playbackId,
            sentence: null
          });

          this.applyAudioRate(audio, this.rate);
          await audio.play();
          if (
            playbackId === this.activePlaybackId &&
            this.isPreview &&
            this.audioMode === 'preview'
          ) {
            this.applyAudioRate(audio, this.rate);
          }
        } catch (err: unknown) {
          if (playbackId !== this.activePlaybackId) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          this.pausePersistentAudioToIdle();
          this.finishPreview();
          this.callbacks.onError?.(
            err instanceof Error ? err : new Error('Sesli önizleme hatası.')
          );
        }
      })();
      return;
    }

    if (!hasSpeech || !synth) {
      this.finishPreview();
      this.callbacks.onError?.(
        new Error('Bu tarayıcı yerel sesli okumayı desteklemiyor.')
      );
      return;
    }

    const utterance = new SpeechSynthesisUtterance(spokenText);
    utterance.rate = this.rate;
    utterance.pitch = this.getSelectedPitchValue();
    const voice = this.getSelectedBrowserVoice();
    utterance.volume = this.computeBrowserUtteranceVolume(spokenText, voice);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang || 'tr-TR';
    } else {
      utterance.lang = 'tr-TR';
    }

    this.clearActiveUtteranceRefs();
    this.activeUtterance = utterance;
    if (typeof window !== 'undefined') {
      window.__oblivionActiveUtterance = utterance;
    }

    utterance.onend = () => {
      if (playbackId !== this.activePlaybackId) return;
      this.detachUtterance(utterance);
      this.finishPreview();
    };
    utterance.onerror = (event) => {
      if (playbackId !== this.activePlaybackId) return;
      const errType = event?.error;
      this.detachUtterance(utterance);
      this.finishPreview();
      if (errType !== 'canceled' && errType !== 'interrupted') {
        this.callbacks.onError?.(new Error(`Sesli önizleme hatası: ${errType || 'bilinmeyen'}`));
      }
    };

    const runPreview = () => {
      if (playbackId !== this.activePlaybackId || !this.isPreview) return;
      try {
        synth.speak(utterance);
      } catch (err) {
        this.finishPreview();
        this.callbacks.onError?.(
          err instanceof Error ? err : new Error('Sesli önizleme başlatılamadı.')
        );
      }
    };

    if (hadActiveSynth && typeof window !== 'undefined') {
      this.speechDispatchTimer = window.setTimeout(() => {
        this.speechDispatchTimer = null;
        runPreview();
      }, 35);
    } else {
      runPreview();
    }
  }

  setRate(rate: number): number {
    if (!SUPPORTED_RATES.includes(rate as (typeof SUPPORTED_RATES)[number])) {
      return this.rate;
    }
    this.rate = rate;
    this.rateSyncAttemptsForSrc = 0;
    try {
      localStorage.setItem(RATE_STORAGE_KEY, String(rate));
    } catch {
      // Ignore
    }
    if (this.status === 'playing' || this.status === 'paused') {
      this.syncMediaSessionPosition();
    }
    if (isAiVoiceId(this.voiceURI)) {
      if (
        this.persistentAudio &&
        (this.audioMode === 'speech' || this.audioMode === 'preview')
      ) {
        this.applyAudioRate(this.persistentAudio, rate);
      }
    } else if (this.status === 'playing') {
      const hadActiveSynth = this.cancelSpeechInternal(false);
      this.speakCurrent(hadActiveSynth);
    }
    return this.rate;
  }

  setVoice(voiceURI: string): string {
    this.voiceURI = voiceURI || '';
    try {
      if (this.voiceURI) localStorage.setItem(VOICE_STORAGE_KEY, this.voiceURI);
      else localStorage.removeItem(VOICE_STORAGE_KEY);
    } catch {
      // Ignore
    }
    if (this.status === 'playing') {
      const hadActiveSynth = this.cancelSpeechInternal(isAiVoiceId(this.voiceURI));
      this.speakCurrent(hadActiveSynth);
    }
    return this.voiceURI;
  }

  setPitchProfile(profileId: PitchProfileId): PitchProfileId {
    if (!PITCH_PROFILES.some((p) => p.id === profileId)) {
      return this.pitchProfile;
    }
    this.pitchProfile = profileId;
    try {
      localStorage.setItem(PITCH_STORAGE_KEY, profileId);
    } catch {
      // Ignore
    }
    if (this.status === 'playing') {
      const hadActiveSynth = this.cancelSpeechInternal(isAiVoiceId(this.voiceURI));
      this.speakCurrent(hadActiveSynth);
    }
    return this.pitchProfile;
  }

  setDialogueSeparationEnabled(enabled: boolean): boolean {
    this.dialogueSeparationEnabled = Boolean(enabled);
    try {
      localStorage.setItem(DIALOGUE_SEP_KEY, this.dialogueSeparationEnabled ? 'true' : 'false');
    } catch {
      // Ignore
    }
    if (this.status === 'playing') {
      const hadActiveSynth = this.cancelSpeechInternal(isAiVoiceId(this.voiceURI));
      this.speakCurrent(hadActiveSynth);
    }
    return this.dialogueSeparationEnabled;
  }

  setDialogueVoiceURI(voiceURI: string): string {
    this.dialogueVoiceURI = voiceURI || 'auto';
    try {
      localStorage.setItem(DIALOGUE_VOICE_KEY, this.dialogueVoiceURI);
    } catch {
      // Ignore
    }
    if (this.status === 'playing' && this.dialogueSeparationEnabled) {
      const hadActiveSynth = this.cancelSpeechInternal(isAiVoiceId(this.voiceURI));
      this.speakCurrent(hadActiveSynth);
    }
    return this.dialogueVoiceURI;
  }

  getDialogueSeparationEnabled(): boolean {
    return this.dialogueSeparationEnabled;
  }

  getDialogueVoiceURI(): string {
    return this.dialogueVoiceURI;
  }

  setHeadphoneProtectEnabled(enabled: boolean): boolean {
    this.headphoneProtectEnabled = Boolean(enabled);
    try {
      localStorage.setItem(HEADPHONE_PROTECT_KEY, this.headphoneProtectEnabled ? 'true' : 'false');
    } catch {
      // Ignore
    }
    return this.headphoneProtectEnabled;
  }

  setVolumeNormalizeEnabled(enabled: boolean): boolean {
    this.volumeNormalizeEnabled = Boolean(enabled);
    try {
      localStorage.setItem(VOLUME_NORMALIZE_KEY, this.volumeNormalizeEnabled ? 'true' : 'false');
    } catch {
      // Ignore
    }
    if (this.persistentAudio) {
      this.applyDirectAudioVolume(this.persistentAudio, this.activeAiVoiceName);
    }
    return this.volumeNormalizeEnabled;
  }

  getHeadphoneProtectEnabled(): boolean {
    return this.headphoneProtectEnabled;
  }

  getVolumeNormalizeEnabled(): boolean {
    return this.volumeNormalizeEnabled;
  }

  getRate(): number {
    return this.rate;
  }

  getVoiceURI(): string {
    return this.voiceURI;
  }

  getPitchProfile(): PitchProfileId {
    return this.pitchProfile;
  }

  getStatus(): TtsStatus {
    return this.status;
  }
}

export const FenrirTTS = new FenrirTTSEngine();
