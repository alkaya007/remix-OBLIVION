import type { PitchProfile, PitchProfileId, TtsStatus } from '../types';
import { apiFetch } from '../utils/apiAuth';
import {
  isZeroOverwriteAttempt,
  readReadingProgressMirror,
  touchBookActivity
} from './db';
import { FenrirMediaSession } from './mediaSession';
import {
  buildAudioCacheKey,
  buildTextFallbackAudioCacheKey,
  getCachedAudioBlob,
  getCachedAudioBlobByFallback,
  putCachedAudioBlob
} from './offlineAudioCache';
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

export const FREE_CLOUD_VOICE_ID = 'cloud:free-tr';
export const FREE_CLOUD_VOICE_LABEL = 'Ücretsiz Bulut Sesi (Kilit Ekranı Uyumlu)';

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
  onSentenceChange?: (sentenceIndex: number, paragraphIndex: number, isBatchTransition?: boolean) => void;
  onStateChange?: (status: TtsStatus) => void;
  onChapterEnd?: () => void;
  onVoicesChanged?: (voices: SpeechSynthesisVoice[]) => void;
  onError?: (error: Error) => void;
  onHeadphoneDisconnect?: () => void;
  onExternalPause?: () => void;
  onExternalPlay?: () => void;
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
    const saved = localStorage.getItem(VOICE_STORAGE_KEY);
    return saved && saved.trim() ? saved : FREE_CLOUD_VOICE_ID;
  } catch {
    return FREE_CLOUD_VOICE_ID;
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

export function isFreeCloudVoiceId(voiceURI: string): boolean {
  return voiceURI === FREE_CLOUD_VOICE_ID;
}

export function isAiVoiceId(voiceURI: string): boolean {
  return voiceURI.startsWith('ai:');
}

export function isPersistentAudioVoiceId(voiceURI: string): boolean {
  return isAiVoiceId(voiceURI) || isFreeCloudVoiceId(voiceURI);
}

const WAV_SAMPLE_RATE = 8000;
const WAKE_CONFIRM_SAMPLE_RATE = 22050;
// Inaudible ~-84 dB 16-bit PCM micro-dither (peak ±2 / 32767) so Android Chrome's
// silence detector never treats the track as pure digital zero and drops MediaSession focus.
const MICRO_DITHER_PATTERN = [-2, 2, -1, 1] as const;

let cachedKeepAliveBridgeWavUrl: string | null = null;
let cachedWakeConfirmChimeWavUrl: string | null = null;
const cachedWakeCheckWavUrls = new Map<string, string>();

function isProtectedSystemWavUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  if (url === cachedKeepAliveBridgeWavUrl) return true;
  if (url === cachedWakeConfirmChimeWavUrl) return true;
  for (const cached of cachedWakeCheckWavUrls.values()) {
    if (cached === url) return true;
  }
  return false;
}

function writeMonoPcm16WavHeader(
  view: DataView,
  sampleRate: number,
  numSamples: number
): void {
  const dataBytes = numSamples * 2;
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
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeString(36, 'data');
  view.setUint32(40, dataBytes, true);
}

/**
 * Generates and caches a 15-second 8kHz 16-bit mono PCM WAV (~240 KB) filled with
 * inaudible -84 dB micro-dither (±1..±2 PCM). Used with loop=true ONLY while loading
 * a speech block or transitioning between chapters to keep Android MediaSession alive.
 */
export function getKeepAliveBridgeWavUrl(): string {
  if (cachedKeepAliveBridgeWavUrl) {
    return cachedKeepAliveBridgeWavUrl;
  }
  const durationSec = 15;
  const numSamples = WAV_SAMPLE_RATE * durationSec;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  writeMonoPcm16WavHeader(view, WAV_SAMPLE_RATE, numSamples);

  for (let i = 0; i < numSamples; i++) {
    view.setInt16(44 + i * 2, MICRO_DITHER_PATTERN[i & 3], true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  cachedKeepAliveBridgeWavUrl = URL.createObjectURL(blob);
  return cachedKeepAliveBridgeWavUrl;
}

/**
 * Generates and caches a real-duration (default 20s) 8kHz 16-bit mono PCM WAV (~320 KB)
 * for end-of-chapter wake checks:
 * - 0.00s..0.55s: gentle two-tone chime (523 Hz -> 659 Hz, soft envelope, ~0.22 amplitude) when includeChime=true
 * - 0.55s..durationSec: inaudible -84 dB micro-dither bed so Android keeps AVRCP Next/SeekForward routing active.
 */
export function getWakeCheckWavUrl(durationSec = 20, includeChime = true): string {
  const safeDuration = Math.max(5, Math.min(60, Math.round(durationSec)));
  const cacheKey = `${safeDuration}_${includeChime ? 'chime' : 'dither'}`;
  const existing = cachedWakeCheckWavUrls.get(cacheKey);
  if (existing) {
    return existing;
  }

  const numSamples = WAV_SAMPLE_RATE * safeDuration;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  writeMonoPcm16WavHeader(view, WAV_SAMPLE_RATE, numSamples);

  const chimeEndSamples = includeChime ? Math.min(numSamples, Math.round(0.55 * WAV_SAMPLE_RATE)) : 0;
  const twoPi = Math.PI * 2;

  for (let i = 0; i < numSamples; i++) {
    let sample: number = MICRO_DITHER_PATTERN[i & 3];
    if (i < chimeEndSamples) {
      const t = i / WAV_SAMPLE_RATE;
      let chimeFloat = 0;

      // Tone 1: 523 Hz (0.00s - 0.28s) with soft attack/decay
      if (t >= 0.0 && t <= 0.28) {
        const localT = t;
        const dur = 0.28;
        const attack = Math.min(1, localT / 0.03);
        const release = localT > dur - 0.09 ? Math.max(0, (dur - localT) / 0.09) : 1;
        const env = attack * release * release;
        chimeFloat += Math.sin(twoPi * 523 * t) * 0.20 * env;
      }

      // Tone 2: 659 Hz (0.22s - 0.55s) with soft attack/decay
      if (t >= 0.22 && t <= 0.55) {
        const localT = t - 0.22;
        const dur = 0.33;
        const attack = Math.min(1, localT / 0.03);
        const release = localT > dur - 0.14 ? Math.max(0, (dur - localT) / 0.14) : 1;
        const env = attack * release * release;
        chimeFloat += Math.sin(twoPi * 659 * t) * 0.22 * env;
      }

      const pcm = Math.round(chimeFloat * 32767) + sample;
      sample = Math.max(-32767, Math.min(32767, pcm));
    }

    view.setInt16(44 + i * 2, sample, true);
  }

  const MAX_WAKE_CHECK_WAV_CACHE = 12;
  const blob = new Blob([buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  while (cachedWakeCheckWavUrls.size >= MAX_WAKE_CHECK_WAV_CACHE) {
    const oldestEntry = cachedWakeCheckWavUrls.entries().next().value;
    if (!oldestEntry) break;
    const [oldestKey, oldestUrl] = oldestEntry;
    cachedWakeCheckWavUrls.delete(oldestKey);
    try {
      URL.revokeObjectURL(oldestUrl);
    } catch {
      // Ignore revoke errors
    }
  }
  cachedWakeCheckWavUrls.set(cacheKey, url);
  return url;
}

/**
 * Generates and caches once (for the whole session, never revoked) a ~320 ms 22050 Hz 16-bit mono
 * pure PCM WAV confirmation chime for wake-check approval over lock-screen & Bluetooth:
 * - Note 1: C5 (~523.25 Hz), 0..115 ms with smooth 10 ms fade-in & exponential decay
 * - Note 2: E5 (~659.25 Hz), 105..315 ms with smooth 10 ms fade-in & exponential decay
 * - Gentle peak amplitude (~0.24) so it is warm and comfortable at night with zero click/pop.
 */
export function getWakeConfirmChimeWavUrl(): string {
  if (cachedWakeConfirmChimeWavUrl) {
    return cachedWakeConfirmChimeWavUrl;
  }

  const durationSec = 0.32;
  const numSamples = Math.round(WAKE_CONFIRM_SAMPLE_RATE * durationSec);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  writeMonoPcm16WavHeader(view, WAKE_CONFIRM_SAMPLE_RATE, numSamples);

  const twoPi = Math.PI * 2;
  const fadeInSec = 0.01;

  for (let i = 0; i < numSamples; i++) {
    const t = i / WAKE_CONFIRM_SAMPLE_RATE;
    let chimeFloat = 0;

    // Note 1: C5 (523.25 Hz) — 0.000s to 0.115s
    if (t >= 0.0 && t <= 0.115) {
      const localT = t;
      const dur = 0.115;
      const attack = localT < fadeInSec ? 0.5 * (1 - Math.cos((Math.PI * localT) / fadeInSec)) : 1;
      const decay = Math.exp(-5.5 * Math.max(0, localT - fadeInSec));
      const tailWindow = 0.025;
      const release = localT > dur - tailWindow ? Math.max(0, (dur - localT) / tailWindow) : 1;
      chimeFloat += Math.sin(twoPi * 523.25 * localT) * 0.20 * attack * decay * release;
    }

    // Note 2: E5 (659.25 Hz) — 0.105s to 0.315s (gentle overlap for warm ascending feel)
    if (t >= 0.105 && t <= 0.315) {
      const localT = t - 0.105;
      const dur = 0.21;
      const attack = localT < fadeInSec ? 0.5 * (1 - Math.cos((Math.PI * localT) / fadeInSec)) : 1;
      const decay = Math.exp(-6.2 * Math.max(0, localT - fadeInSec));
      const tailWindow = 0.035;
      const release = localT > dur - tailWindow ? Math.max(0, (dur - localT) / tailWindow) : 1;
      chimeFloat += Math.sin(twoPi * 659.25 * localT) * 0.24 * attack * decay * release;
    }

    const dither = MICRO_DITHER_PATTERN[i & 3];
    const pcm = Math.round(chimeFloat * 32767) + dither;
    const clamped = Math.max(-32767, Math.min(32767, pcm));
    view.setInt16(44 + i * 2, clamped, true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  cachedWakeConfirmChimeWavUrl = URL.createObjectURL(blob);
  return cachedWakeConfirmChimeWavUrl;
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

const MAX_CACHE_ENTRIES = 16;
const PREFETCH_BATCH_DEPTH = 10;
const PREFETCH_CONCURRENCY = 2;
const FREE_CLOUD_PREFETCH_CONCURRENCY = 3;
const AI_FETCH_TIMEOUT_MS = 12_000;
const AI_OVERALL_FETCH_GUARD_MS = 26_000;
const AI_FETCH_MAX_RETRIES = 2;
const BLOCK_TARGET_MIN_CHARS = 1400;
const BLOCK_TARGET_MAX_CHARS = 1800;
const BLOCK_HARD_MAX_CHARS = 1950;
const SERVER_MAX_TTS_CHARS = 3900;

export interface AiBatchSlice {
  sentence: SpeechSentence;
  startFrac: number;
  endFrac: number;
}

export interface AiSpeechBatch {
  startIndex: number;
  endIndex: number;
  startParagraphIndex: number;
  endParagraphIndex: number;
  voiceName: string;
  spokenText: string;
  cacheKey: string;
  sentences: SpeechSentence[];
  slices: AiBatchSlice[];
}

export interface CanonicalBatchPlanOptions {
  bookId?: string | null;
  voiceURI: string;
  pitchProfile: PitchProfileId;
  dialogueSeparationEnabled: boolean;
  dialogueVoiceURI: string;
}

export function formatTextForSpeech(rawText: string, bookId?: string | null): string {
  const withRules = applyPronunciationRules(rawText, bookId ?? null);
  const cleaned = sanitizeSpeechText(withRules);
  return hasSpeakableSpeechText(cleaned) ? cleaned : '';
}

export function resolveEffectiveAiVoiceProfile(
  isDialogue: boolean,
  options: Pick<CanonicalBatchPlanOptions, 'voiceURI' | 'dialogueSeparationEnabled' | 'dialogueVoiceURI'>
): { id: string; voiceName: string; engine: 'ai' | 'free_cloud' } {
  if (options.dialogueSeparationEnabled && isDialogue) {
    if (isFreeCloudVoiceId(options.dialogueVoiceURI)) {
      return {
        id: FREE_CLOUD_VOICE_ID,
        voiceName: FREE_CLOUD_VOICE_ID,
        engine: 'free_cloud'
      };
    }
    if (options.dialogueVoiceURI && isAiVoiceId(options.dialogueVoiceURI)) {
      const chosen = AI_TURKISH_VOICES.find((v) => v.id === options.dialogueVoiceURI);
      if (chosen) return { ...chosen, engine: 'ai' };
    }
    if (isAiVoiceId(options.voiceURI)) {
      const pairedId = COMPLEMENTARY_AI_VOICE[options.voiceURI];
      if (pairedId) {
        const paired = AI_TURKISH_VOICES.find((v) => v.id === pairedId);
        if (paired) return { ...paired, engine: 'ai' };
      }
    }
  }
  if (isFreeCloudVoiceId(options.voiceURI)) {
    return {
      id: FREE_CLOUD_VOICE_ID,
      voiceName: FREE_CLOUD_VOICE_ID,
      engine: 'free_cloud'
    };
  }
  const found = AI_TURKISH_VOICES.find((v) => v.id === options.voiceURI) || AI_TURKISH_VOICES[0];
  return { ...found, engine: 'ai' };
}

function buildInternalAiMemoryCacheKey(
  text: string,
  voiceName: string,
  pitchProfile: PitchProfileId
): string {
  if (voiceName === FREE_CLOUD_VOICE_ID) {
    return `${FREE_CLOUD_VOICE_ID}|${text}`;
  }
  return `${voiceName}|${pitchProfile}|${text}`;
}

export function buildAiBatchForSentencesStartingAt(
  sentences: SpeechSentence[],
  startIndex: number,
  options: CanonicalBatchPlanOptions
): AiSpeechBatch {
  const first = sentences[startIndex];
  const firstSpoken = first ? formatTextForSpeech(first.text, options.bookId) : '';
  const firstVoice = resolveEffectiveAiVoiceProfile(Boolean(first?.isDialogue), options);

  if (!first || !firstSpoken) {
    const safeText = firstSpoken || '';
    const fallbackParagraph = first?.paragraphIndex ?? 0;
    return {
      startIndex,
      endIndex: startIndex,
      startParagraphIndex: fallbackParagraph,
      endParagraphIndex: fallbackParagraph,
      voiceName: firstVoice.voiceName,
      spokenText: safeText,
      cacheKey: buildInternalAiMemoryCacheKey(safeText, firstVoice.voiceName, options.pitchProfile),
      sentences: first ? [first] : [],
      slices: first ? [{ sentence: first, startFrac: 0, endFrac: 1 }] : []
    };
  }

  const picked: Array<{ sentence: SpeechSentence; spoken: string }> = [
    { sentence: first, spoken: firstSpoken }
  ];
  let combinedLength = firstSpoken.length;
  let lastParagraphIdx = first.paragraphIndex;

  // Combine consecutive short paragraphs & sentences into continuous 1400-1800 char blocks
  // with natural punctuation transitions so background playback minimizes mid-chapter transitions.
  for (let idx = startIndex + 1; idx < sentences.length; idx++) {
    const candidate = sentences[idx];
    if (!candidate) break;
    const spoken = formatTextForSpeech(candidate.text, options.bookId);
    if (!spoken) continue;

    const candidateVoice = resolveEffectiveAiVoiceProfile(candidate.isDialogue, options);
    if (candidateVoice.voiceName !== firstVoice.voiceName) break;

    const isParagraphTransition = candidate.paragraphIndex !== lastParagraphIdx;
    const prevPiece = picked[picked.length - 1].spoken;
    const needsNaturalStop =
      isParagraphTransition && !/[.!?…,:;]["”»'’)]*$/u.test(prevPiece);
    const separatorOverhead = needsNaturalStop ? 2 : 1; // ". " or " "
    const projectedLen = combinedLength + separatorOverhead + spoken.length;

    if (projectedLen > SERVER_MAX_TTS_CHARS || projectedLen > BLOCK_HARD_MAX_CHARS) break;
    if (combinedLength >= BLOCK_TARGET_MIN_CHARS && projectedLen > BLOCK_TARGET_MAX_CHARS) {
      break;
    }

    picked.push({ sentence: candidate, spoken });
    combinedLength = projectedLen;
    lastParagraphIdx = candidate.paragraphIndex;
    if (combinedLength >= BLOCK_TARGET_MAX_CHARS) break;
  }

  const formattedSegments = picked.map((item, idx) => {
    let segmentText = item.spoken.trim();
    const nextItem = picked[idx + 1];
    const isParagraphBreak = Boolean(
      nextItem && nextItem.sentence.paragraphIndex !== item.sentence.paragraphIndex
    );
    if (isParagraphBreak && !/[.!?…,:;]["”»'’)]*$/u.test(segmentText)) {
      segmentText = `${segmentText}.`;
    }
    const pauseWeight =
      (/[!?…]["”»'’)]*$/u.test(segmentText)
        ? 8
        : /[.]["”»'’)]*$/u.test(segmentText)
          ? 6
          : /[,;:]["”»'’)]*$/u.test(segmentText)
            ? 3
            : 0) + (isParagraphBreak ? 6 : 0);
    return {
      sentence: item.sentence,
      segmentText,
      weight: Math.max(1, segmentText.length + pauseWeight)
    };
  });

  const combinedText = formattedSegments
    .map((s) => s.segmentText)
    .join(' ')
    .slice(0, SERVER_MAX_TTS_CHARS);

  const totalWeight = formattedSegments.reduce((sum, item) => sum + item.weight, 0);
  let cursorWeight = 0;
  const slices: AiBatchSlice[] = formattedSegments.map((item, idx) => {
    const startFrac = cursorWeight / totalWeight;
    cursorWeight += item.weight;
    const endFrac = idx === formattedSegments.length - 1 ? 1 : cursorWeight / totalWeight;
    return { sentence: item.sentence, startFrac, endFrac };
  });

  const firstSentence = picked[0].sentence;
  const lastSentence = picked[picked.length - 1].sentence;

  return {
    startIndex,
    endIndex: lastSentence.index,
    startParagraphIndex: firstSentence.paragraphIndex,
    endParagraphIndex: lastSentence.paragraphIndex,
    voiceName: firstVoice.voiceName,
    spokenText: combinedText,
    cacheKey: buildInternalAiMemoryCacheKey(combinedText, firstVoice.voiceName, options.pitchProfile),
    sentences: picked.map((p) => p.sentence),
    slices
  };
}

export function buildCanonicalAiBatchesForSentences(
  sentences: SpeechSentence[],
  options: CanonicalBatchPlanOptions
): AiSpeechBatch[] {
  const batches: AiSpeechBatch[] = [];
  const findNext = (fromIndex: number): number => {
    for (let i = Math.max(0, fromIndex); i < sentences.length; i++) {
      const candidate = sentences[i];
      if (!candidate) continue;
      if (hasSpeakableSpeechText(formatTextForSpeech(candidate.text, options.bookId))) {
        return i;
      }
    }
    return -1;
  };

  let cursor = findNext(0);
  while (cursor !== -1 && cursor < sentences.length) {
    const batch = buildAiBatchForSentencesStartingAt(sentences, cursor, options);
    if (batch.spokenText) {
      batches.push(batch);
    }
    cursor = findNext(batch.endIndex + 1);
  }
  return batches;
}

export function planCanonicalChapterBatches(
  paragraphs: string[],
  options: CanonicalBatchPlanOptions
): AiSpeechBatch[] {
  const sentences = splitParagraphsIntoSentences(paragraphs);
  return buildCanonicalAiBatchesForSentences(sentences, options);
}

class AiFetchTimeoutError extends Error {
  constructor(message = 'Ses verisi 15 saniye içinde yüklenemedi, okuma duraklatıldı.') {
    super(message);
    this.name = 'AiFetchTimeoutError';
  }
}

class TtsHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'TtsHttpError';
    this.status = status;
  }
}

function isRetryableTtsNetworkOrTimeoutError(err: unknown, parentAborted = false): boolean {
  if (err instanceof AiFetchTimeoutError) return true;
  if (err instanceof TtsHttpError) {
    return err.status === 429 || err.status === 408 || err.status === 425 || err.status >= 500;
  }
  if (err instanceof DOMException && err.name === 'AbortError') {
    return !parentAborted;
  }
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('failed to fetch') ||
      msg.includes('network') ||
      msg.includes('load failed') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('connection') ||
      msg.includes('econnreset')
    );
  }
  return false;
}

function splitBrowserSpokenTextChunks(text: string, maxLen = 155): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const chunks: string[] = [];
  let remaining = cleaned;
  while (remaining.length > maxLen) {
    let splitIdx = -1;
    const minSearch = Math.floor(maxLen * 0.45);
    // Prefer natural clause boundary (comma, semicolon, colon, dash)
    for (let i = maxLen; i >= minSearch; i--) {
      const ch = remaining[i];
      if ((ch === ',' || ch === ';' || ch === ':' || ch === '—' || ch === '–' || ch === ')') && i + 1 < remaining.length) {
        splitIdx = i + 1;
        break;
      }
    }
    if (splitIdx === -1) {
      const lastSpace = remaining.lastIndexOf(' ', maxLen);
      splitIdx = lastSpace >= minSearch ? lastSpace : maxLen;
    }
    const piece = remaining.slice(0, splitIdx).trim();
    if (piece) chunks.push(piece);
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks.length > 0 ? chunks : [cleaned];
}

class FenrirTTSEngine {
  private sentences: SpeechSentence[] = [];
  private cumulativeBaseSec: number[] = [];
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
  private playbackEpoch = 0;
  private isPaused = true;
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
  private speechRetryTimer: number | null = null;
  private browserHeartbeatTimer: number | null = null;
  private browserSubChunks: string[] = [];
  private browserSubChunkIndex = 0;

  private voices: SpeechSynthesisVoice[] = [];
  private callbacks: TtsCallbacks = {};

  private activeBookId: string | null = null;
  private isPreview = false;
  private previewOnEnd: (() => void) | null = null;

  private persistentAudio: HTMLAudioElement | null = null;
  private persistentAudioBound = false;
  private visibilityListenerBound = false;
  private currentSpeechUrl: string | null = null;
  private currentSpeechCacheKey: string | null = null;
  private retiredBlobUrls = new Set<string>();
  private audioMode: 'idle' | 'bridge' | 'speech' | 'preview' | 'wake_check' | 'wake_confirm' = 'idle';
  private activeAudioPlaybackId = '';
  private activeAudioEpoch = 0;
  private activeAudioSentence: SpeechSentence | null = null;
  private activeAudioBatchEndIndex = -1;
  private activeAudioBatchStartParagraphIndex = -1;
  private activeAudioBatchEndParagraphIndex = -1;
  private activeAudioBatchSlices: AiBatchSlice[] = [];
  private isInternalSrcSwap = false;
  private srcSwapToken = 0;
  private internalSrcSwapTimer: number | null = null;
  private lastAudioSrcSwapAt = 0;
  private expectedAudioPause = false;
  private isResuming = false;
  private resumeGuardToken = 0;
  private resumeGuardTimer: number | null = null;
  private lastPauseHandledAt = 0;
  private lastPlayHandledAt = 0;
  private speechPausedDetectedAt = 0;
  private isApplyingAudioRate = false;
  private rateSyncAttemptsForSrc = 0;
  private activeAiVoiceName = 'Fenrir';
  private wakeCheckBridgeActive = false;
  private wakeCheckDurationSec = 20;
  private wakeCheckEpoch = 0;
  private wakeCheckStartedAt = 0;
  private wakeCheckFallbackTimer: number | null = null;
  private wakeCheckLastReportedSec = -1;
  private wakeCheckOnTick: ((secLeft: number) => void) | null = null;
  private wakeCheckOnExpired: (() => void) | null = null;
  private wakeConfirmResolver: (() => void) | null = null;
  private wakeConfirmTimer: number | null = null;
  private nearEndPauseFallbackTimer: number | null = null;
  private chapterTransitionInFlight = false;
  private chapterTransitionTimer: number | null = null;

  private lastOutputIds = new Set<string>();
  private lastOutputCount = 0;
  private deviceListenerBound = false;
  private lastHeadphoneAlertAt = 0;

  private activeAbortController: AbortController | null = null;
  private prefetchAbortController: AbortController | null = null;
  private prefetchPipelineId = 0;
  private audioCache = new Map<string, string>();
  private pendingFetches = new Map<
    string,
    {
      promise: Promise<string>;
      controller: AbortController;
      waiters: number;
    }
  >();
  private prefetchQueue: AiSpeechBatch[] = [];
  private activePrefetchCount = 0;
  private pausedResumeSnapshot: {
    url: string;
    cacheKey: string;
    time: number;
    batchStartIndex: number;
    batchEndIndex: number;
    batchStartParagraphIndex: number;
    batchEndParagraphIndex: number;
    batchSlices: AiBatchSlice[];
    voiceName: string;
    sentenceIndex: number;
  } | null = null;
  private sentencesChapterKey: string | null = null;
  private sentencesVersionKey = '';
  private sentencesVersionSeq = 0;
  private canonicalBatchesCache: {
    sentencesRef: SpeechSentence[];
    versionSeq: number;
    signature: string;
    batches: AiSpeechBatch[];
  } | null = null;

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
    this.bindVisibilityListener();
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

  private getSelectedPitchValue(): number {
    return PITCH_PROFILES.find((p) => p.id === this.pitchProfile)?.pitch ?? 1.0;
  }

  refreshVoices(notify = true): SpeechSynthesisVoice[] {
    if (!synth) return [];
    const raw = synth.getVoices() || [];
    const turkishOnly = raw.filter(isTurkishVoice);
    const sorted = turkishOnly.slice().sort((a, b) => {
      const gDiff = (isGoogleVoice(b) ? 1 : 0) - (isGoogleVoice(a) ? 1 : 0);
      if (gDiff !== 0) return gDiff;
      return (a.name || '').localeCompare(b.name || '', 'tr');
    });

    const prev = this.voices;
    const voicesChanged =
      prev.length !== sorted.length ||
      sorted.some(
        (v, idx) =>
          v.voiceURI !== prev[idx]?.voiceURI ||
          v.name !== prev[idx]?.name ||
          v.lang !== prev[idx]?.lang
      );

    if (voicesChanged) {
      this.voices = sorted;
    }

    if (!isPersistentAudioVoiceId(this.voiceURI)) {
      if (this.voices.length > 0) {
        const exists = this.voices.some((v) => v.voiceURI === this.voiceURI);
        if (!exists && this.voiceURI !== 'browser:default') {
          this.voiceURI = FREE_CLOUD_VOICE_ID;
        }
      } else if (!this.voiceURI) {
        this.voiceURI = FREE_CLOUD_VOICE_ID;
      }
    }

    if (notify && voicesChanged) {
      this.callbacks.onVoicesChanged?.(this.voices);
    }
    return this.voices;
  }

  getVoices(): SpeechSynthesisVoice[] {
    return this.voices.length ? this.voices : this.refreshVoices(false);
  }

  private getSelectedBrowserVoice(overrideUri?: string): SpeechSynthesisVoice | null {
    if (!this.voices.length) this.refreshVoices(false);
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

  private clearNearEndPauseFallbackTimer(): void {
    if (this.nearEndPauseFallbackTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.nearEndPauseFallbackTimer);
      this.nearEndPauseFallbackTimer = null;
    }
  }

  private clearSpeechTimers(): void {
    this.clearNearEndPauseFallbackTimer();
    if (this.speechDispatchTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.speechDispatchTimer);
      this.speechDispatchTimer = null;
    }
    if (this.speechRetryTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.speechRetryTimer);
      this.speechRetryTimer = null;
    }
    if (this.browserHeartbeatTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.browserHeartbeatTimer);
      this.browserHeartbeatTimer = null;
    }
    this.browserSubChunks = [];
    this.browserSubChunkIndex = 0;
  }

  private scaleDelayByRate(baseDelayMs: number, minDelayMs = 0): number {
    const effectiveRate = Number.isFinite(this.rate) && this.rate > 0 ? this.rate : 1;
    return Math.max(minDelayMs, Math.round(baseDelayMs / effectiveRate));
  }

  private isAudioAtOrNearEnd(audio: HTMLAudioElement): boolean {
    if (audio.ended) return true;
    const duration = audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return false;
    const rateScaledMargin = Math.max(0.28, Math.min(0.75, 0.16 * Math.max(1, this.rate)));
    return (
      audio.currentTime >= duration - rateScaledMargin ||
      (duration > 1 && audio.currentTime / duration >= 0.985)
    );
  }

  private syncProgressFromActiveAudioTime(audio: HTMLAudioElement, emitProgress = true): void {
    if (
      this.audioMode !== 'speech' ||
      this.status !== 'playing' ||
      this.activeAudioPlaybackId !== this.activePlaybackId ||
      this.activeAudioBatchSlices.length === 0
    ) {
      return;
    }
    const duration = audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const frac = Math.max(0, Math.min(0.9999, audio.currentTime / duration));
    const matched =
      this.activeAudioBatchSlices.find((s) => frac >= s.startFrac && frac < s.endFrac) ||
      this.activeAudioBatchSlices[this.activeAudioBatchSlices.length - 1];
    if (matched && matched.sentence.index !== this.currentIndex) {
      this.currentIndex = matched.sentence.index;
      this.activeAudioSentence = matched.sentence;
      if (emitProgress) {
        this.emitSentenceProgress(matched.sentence, false);
      }
    }
  }

  private transitionToTruthfulPausedFromZombie(): void {
    const audio = this.persistentAudio;
    if (audio && this.audioMode === 'speech') {
      this.syncProgressFromActiveAudioTime(audio, true);
      if (this.isAudioAtOrNearEnd(audio)) {
        const searchFrom =
          (this.activeAudioBatchEndIndex >= this.currentIndex
            ? this.activeAudioBatchEndIndex
            : this.currentIndex) + 1;
        const nextIdx = this.findNextNonEmptyIndex(searchFrom);
        if (nextIdx !== -1) {
          this.currentIndex = nextIdx;
          const nextSentence = this.sentences[nextIdx];
          if (nextSentence) {
            this.emitSentenceProgress(nextSentence, true);
          }
        }
      }
    }
    this.speechPausedDetectedAt = 0;
    this.setChapterTransitionInFlight(false);
    const preservePausedBlob = this.capturePausedResumeSnapshot();
    this.isPaused = true;
    this.playbackEpoch++;
    this.clearSpeechTimers();
    this.clearWakeCheckCallbacks();
    this.pausePersistentAudioToIdle(preservePausedBlob);
    FenrirMediaSession.endChapterTransition(false, 'paused');
    this.emitState('paused');
  }

  private attemptSelfHealZombiePlayback(audio: HTMLAudioElement): void {
    if (
      this.status !== 'playing' ||
      this.isPaused ||
      this.chapterTransitionInFlight ||
      this.wakeCheckBridgeActive ||
      this.audioMode === 'wake_confirm' ||
      this.activeAbortController !== null ||
      this.isInternalSrcSwap ||
      this.isResuming
    ) {
      return;
    }

    if (this.audioMode === 'speech') {
      this.syncProgressFromActiveAudioTime(audio, true);
      if (this.isAudioAtOrNearEnd(audio)) {
        this.speechPausedDetectedAt = 0;
        this.handleSpeechAudioEnded(
          audio,
          this.activeAudioPlaybackId,
          this.activeAudioSentence,
          this.activeAudioEpoch
        );
        return;
      }
    }

    if (this.speechRetryTimer !== null) {
      if (typeof window !== 'undefined') {
        window.clearTimeout(this.speechRetryTimer);
      }
      this.speechRetryTimer = null;
      this.speechPausedDetectedAt = 0;
      this.speakCurrent(false, true);
      return;
    }

    if (this.audioMode === 'idle') {
      this.transitionToTruthfulPausedFromZombie();
      return;
    }

    if (audio.paused) {
      const epoch = this.playbackEpoch;
      const playbackId = this.activePlaybackId;
      this.speechPausedDetectedAt = 0;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            if (epoch !== this.playbackEpoch || this.isPaused) return;
            this.syncPersistentAudioRate(audio);
            this.enforceNavigatorPlayingState();
          })
          .catch(() => {
            if (
              epoch !== this.playbackEpoch ||
              this.isPaused ||
              playbackId !== this.activePlaybackId ||
              this.status !== 'playing'
            ) {
              return;
            }
            if (!audio.paused && !this.isAudioAtOrNearEnd(audio)) {
              return;
            }
            this.transitionToTruthfulPausedFromZombie();
          });
      }
    }
  }

  private clearWakeCheckCallbacks(): void {
    this.wakeCheckBridgeActive = false;
    this.wakeCheckEpoch = 0;
    this.wakeCheckStartedAt = 0;
    this.wakeCheckLastReportedSec = -1;
    this.wakeCheckOnTick = null;
    this.wakeCheckOnExpired = null;
    if (this.wakeCheckFallbackTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.wakeCheckFallbackTimer);
      this.wakeCheckFallbackTimer = null;
    }
  }

  clearWakeCheck(): void {
    this.clearWakeCheckCallbacks();
  }

  setChapterTransitionInFlight(active: boolean): void {
    if (this.chapterTransitionTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.chapterTransitionTimer);
      this.chapterTransitionTimer = null;
    }
    this.chapterTransitionInFlight = active;
    if (active) {
      this.speechPausedDetectedAt = 0;
      if (typeof window !== 'undefined') {
        this.chapterTransitionTimer = window.setTimeout(() => {
          this.chapterTransitionTimer = null;
          this.chapterTransitionInFlight = false;
        }, 20_000);
      }
    }
  }

  isChapterTransitionInFlight(): boolean {
    return this.chapterTransitionInFlight;
  }

  isLiveNetworkBusy(): boolean {
    return (
      this.chapterTransitionInFlight ||
      this.activeAbortController !== null ||
      this.activePrefetchCount > 0 ||
      this.pendingFetches.size > 0
    );
  }

  private hasWakeCheckWallClockExpired(): boolean {
    if (!this.wakeCheckBridgeActive || this.wakeCheckStartedAt <= 0) return false;
    return Date.now() - this.wakeCheckStartedAt >= this.wakeCheckDurationSec * 1000;
  }

  private beginInternalSrcSwap(timeoutMs = 1200): number {
    const token = ++this.srcSwapToken;
    this.isInternalSrcSwap = true;
    this.lastAudioSrcSwapAt = Date.now();
    if (this.internalSrcSwapTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.internalSrcSwapTimer);
      this.internalSrcSwapTimer = null;
    }
    if (typeof window !== 'undefined') {
      this.internalSrcSwapTimer = window.setTimeout(() => {
        if (this.srcSwapToken === token) {
          this.internalSrcSwapTimer = null;
          this.isInternalSrcSwap = false;
        }
      }, timeoutMs);
    }
    return token;
  }

  private endInternalSrcSwap(token?: number): void {
    if (token !== undefined && token !== this.srcSwapToken) {
      return;
    }
    if (this.internalSrcSwapTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.internalSrcSwapTimer);
      this.internalSrcSwapTimer = null;
    }
    this.isInternalSrcSwap = false;
  }

  private beginResumeGuard(durationMs = 600): number {
    const token = ++this.resumeGuardToken;
    this.isResuming = true;
    if (this.resumeGuardTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.resumeGuardTimer);
      this.resumeGuardTimer = null;
    }
    if (typeof window !== 'undefined') {
      this.resumeGuardTimer = window.setTimeout(() => {
        if (this.resumeGuardToken === token) {
          this.resumeGuardTimer = null;
          this.isResuming = false;
        }
      }, durationMs);
    }
    return token;
  }

  private endResumeGuard(token?: number): void {
    if (token !== undefined && token !== this.resumeGuardToken) {
      return;
    }
    if (this.resumeGuardTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.resumeGuardTimer);
      this.resumeGuardTimer = null;
    }
    this.isResuming = false;
  }

  private syncWakeCheckProgressFromAudio(audio: HTMLAudioElement): void {
    if (
      this.audioMode !== 'wake_check' ||
      !this.wakeCheckBridgeActive ||
      this.wakeCheckEpoch !== this.playbackEpoch ||
      this.isPaused
    ) {
      return;
    }

    const duration = this.wakeCheckDurationSec;
    const wallElapsedSec =
      this.wakeCheckStartedAt > 0
        ? Math.max(0, (Date.now() - this.wakeCheckStartedAt) / 1000)
        : 0;
    if (wallElapsedSec >= duration) {
      this.handleWakeCheckTrackEnded(this.wakeCheckEpoch);
      return;
    }

    const rawPos = Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0;
    const pos = Math.min(duration, Math.max(rawPos, wallElapsedSec));
    const secLeft = Math.max(0, Math.ceil(duration - pos));

    FenrirMediaSession.updatePositionState({
      duration,
      position: pos,
      playbackRate: 1
    });

    if (secLeft !== this.wakeCheckLastReportedSec) {
      this.wakeCheckLastReportedSec = secLeft;
      this.wakeCheckOnTick?.(secLeft);
    }
  }

  private handleWakeCheckTrackEnded(endedEpoch: number): void {
    if (
      !this.wakeCheckBridgeActive ||
      endedEpoch !== this.wakeCheckEpoch ||
      endedEpoch !== this.playbackEpoch ||
      this.isPaused
    ) {
      return;
    }
    const onExpired = this.wakeCheckOnExpired;
    this.clearWakeCheckCallbacks();
    this.audioMode = 'idle';
    onExpired?.();
  }

  private runBackgroundPlaybackTick(): void {
    if (this.isPaused) return;

    if (this.wakeCheckBridgeActive && this.audioMode === 'wake_check') {
      if (this.hasWakeCheckWallClockExpired()) {
        this.handleWakeCheckTrackEnded(this.wakeCheckEpoch);
        return;
      }
      const audio = this.persistentAudio;
      if (audio) {
        if (audio.ended || (Number.isFinite(audio.currentTime) && audio.currentTime >= this.wakeCheckDurationSec - 0.05)) {
          this.handleWakeCheckTrackEnded(this.wakeCheckEpoch);
          return;
        }
        this.syncWakeCheckProgressFromAudio(audio);
      }
      FenrirMediaSession.reinforcePlayingState();
      return;
    }

    if (this.status !== 'playing') return;

    if (isPersistentAudioVoiceId(this.voiceURI)) {
      const audio = this.persistentAudio;
      if (!audio) return;

      if (this.audioMode === 'speech') {
        this.syncProgressFromActiveAudioTime(audio, true);
        // 4x speed Android Chrome safety net: <audio> can stop 0.05-0.15s before duration without firing 'ended'
        if (
          !this.isInternalSrcSwap &&
          !this.isResuming &&
          this.activeAbortController === null &&
          (audio.ended || (audio.paused && this.isAudioAtOrNearEnd(audio)))
        ) {
          this.speechPausedDetectedAt = 0;
          this.handleSpeechAudioEnded(
            audio,
            this.activeAudioPlaybackId,
            this.activeAudioSentence,
            this.activeAudioEpoch
          );
          return;
        }
      }

      if (
        !this.chapterTransitionInFlight &&
        !this.wakeCheckBridgeActive &&
        this.audioMode !== 'wake_confirm' &&
        this.activeAbortController === null &&
        !this.isInternalSrcSwap &&
        !this.isResuming &&
        (audio.paused || this.audioMode === 'idle')
      ) {
        const now = Date.now();
        if (this.speechPausedDetectedAt === 0) {
          this.speechPausedDetectedAt = now;
        } else if (now - this.speechPausedDetectedAt >= 2000) {
          this.attemptSelfHealZombiePlayback(audio);
        }
      } else {
        this.speechPausedDetectedAt = 0;
      }
      return;
    }

    if (!synth) return;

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
      const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (isHidden) {
        // Android Chrome cannot reliably sustain Web Speech Synthesis in background;
        // transition truthfully to paused instead of pretending to advance silently.
        if (elapsedSinceStart > 1800) {
          this.cancelSpeechInternal(false);
          this.emitState('paused');
        }
        return;
      }

      const tooEarlyForCompletion =
        this.utteranceStartedFired &&
        elapsedSinceStart < Math.min(1200, this.utteranceExpectedMs * 0.45);

      const advanceBrowserChunkOrSentence = () => {
        if (
          this.browserSubChunks.length > 0 &&
          this.browserSubChunkIndex + 1 < this.browserSubChunks.length
        ) {
          this.detachUtterance(utterance);
          this.speakWithBrowser(
            sentence,
            formatTextForSpeech(sentence.text, this.activeBookId),
            playbackId,
            false,
            this.browserSubChunkIndex + 1,
            this.browserSubChunks
          );
          return;
        }
        this.handleBrowserSentenceComplete(sentence, utterance, playbackId);
      };

      if (tooEarlyForCompletion && this.sentenceRetryCount < 3) {
        this.sentenceRetryCount++;
        this.speakWithBrowser(
          sentence,
          formatTextForSpeech(sentence.text, this.activeBookId),
          playbackId,
          false,
          this.browserSubChunkIndex,
          this.browserSubChunks.length > 0 ? this.browserSubChunks : undefined
        );
        return;
      }

      const backgroundDropThresholdMs = Math.max(2200, this.utteranceExpectedMs * 1.15);
      if (elapsedSinceStart > backgroundDropThresholdMs) {
        advanceBrowserChunkOrSentence();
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
      if (
        this.browserSubChunks.length > 0 &&
        this.browserSubChunkIndex + 1 < this.browserSubChunks.length
      ) {
        this.detachUtterance(utterance);
        this.speakWithBrowser(
          sentence,
          formatTextForSpeech(sentence.text, this.activeBookId),
          playbackId,
          false,
          this.browserSubChunkIndex + 1,
          this.browserSubChunks
        );
      } else {
        this.handleBrowserSentenceComplete(sentence, utterance, playbackId);
      }
    }
  }

  private bindVisibilityListener(): void {
    if (this.visibilityListenerBound || typeof document === 'undefined') return;
    this.visibilityListenerBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (this.status === 'playing' && isPersistentAudioVoiceId(this.voiceURI)) {
          const fromEnd =
            this.activeAudioBatchEndIndex >= this.currentIndex
              ? this.activeAudioBatchEndIndex
              : this.currentIndex;
          this.prefetchNextAiSegments(fromEnd);
        }
        return;
      }

      // Page became visible again: re-sync audio playback, UI progress, and prefetch depth
      if (this.isPaused) {
        FenrirMediaSession.setPlaybackState('paused');
        this.syncMediaSessionPosition();
        return;
      }

      if (this.wakeCheckBridgeActive && this.audioMode === 'wake_check') {
        if (this.hasWakeCheckWallClockExpired()) {
          this.handleWakeCheckTrackEnded(this.wakeCheckEpoch);
          return;
        }
        const audio = this.persistentAudio;
        if (audio) {
          if (audio.ended || (Number.isFinite(audio.currentTime) && audio.currentTime >= this.wakeCheckDurationSec - 0.05)) {
            this.handleWakeCheckTrackEnded(this.wakeCheckEpoch);
            return;
          }
          this.syncWakeCheckProgressFromAudio(audio);
        }
        this.enforceNavigatorPlayingState();
        return;
      }

      if (this.status === 'playing') {
        if (isPersistentAudioVoiceId(this.voiceURI)) {
          const audio = this.persistentAudio;
          if (audio) {
            this.syncPersistentAudioRate(audio);
            if (this.audioMode === 'speech') {
              this.syncProgressFromActiveAudioTime(audio, false);
            }
            if (this.audioMode === 'speech' && this.isAudioAtOrNearEnd(audio)) {
              this.speechPausedDetectedAt = 0;
              this.handleSpeechAudioEnded(
                audio,
                this.activeAudioPlaybackId,
                this.activeAudioSentence,
                this.activeAudioEpoch
              );
            } else if (
              !this.chapterTransitionInFlight &&
              (this.speechRetryTimer !== null ||
                ((audio.paused || this.audioMode === 'idle') &&
                  !this.isPaused &&
                  this.activeAbortController === null &&
                  !this.isInternalSrcSwap &&
                  !this.isResuming &&
                  this.audioMode !== 'wake_confirm'))
            ) {
              this.attemptSelfHealZombiePlayback(audio);
            }
          }
          if (this.status === 'playing' && !this.isPaused) {
            this.enforceNavigatorPlayingState();
            this.syncMediaSessionPosition();
            const activeSentence = this.sentences[this.currentIndex];
            if (activeSentence) {
              this.emitSentenceProgress(activeSentence, true);
            }
            const fromEnd =
              this.activeAudioBatchEndIndex >= this.currentIndex
                ? this.activeAudioBatchEndIndex
                : this.currentIndex;
            this.prefetchNextAiSegments(fromEnd);
          }
        } else if (
          synth &&
          !synth.speaking &&
          !synth.pending &&
          !synth.paused &&
          this.speechDispatchTimer === null &&
          Date.now() - this.utteranceQueuedAt > 1500
        ) {
          this.cancelSpeechInternal(false);
          this.isPaused = true;
          this.emitState('paused');
        }
      } else if (this.status === 'paused') {
        FenrirMediaSession.setPlaybackState('paused');
        this.syncMediaSessionPosition();
      }
    });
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
      playbackRate: 1
    });
  }

  private enforceNavigatorPlayingState(): void {
    if (this.status !== 'playing' && !this.wakeCheckBridgeActive) return;
    // Do not pretend browser speechSynthesis holds a real background media session when hidden
    if (
      !this.wakeCheckBridgeActive &&
      !isPersistentAudioVoiceId(this.voiceURI) &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return;
    }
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
    return getKeepAliveBridgeWavUrl();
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
    } else if (
      this.audioMode === 'bridge' ||
      this.audioMode === 'wake_check' ||
      this.audioMode === 'wake_confirm'
    ) {
      this.applyAudioRate(audio, 1);
    }
  }

  private bindPersistentAudioListeners(audio: HTMLAudioElement): void {
    if (this.persistentAudioBound) return;
    this.persistentAudioBound = true;

    audio.addEventListener('play', () => {
      if (
        this.isInternalSrcSwap ||
        this.audioMode === 'preview' ||
        this.audioMode === 'wake_confirm'
      ) {
        return;
      }
      if (!this.isPaused && (this.status === 'playing' || this.wakeCheckBridgeActive)) return;

      // OS / Bluetooth directly triggered DOM play while engine was paused/stopped
      const now = Date.now();
      if (now - this.lastPlayHandledAt < 120) return;
      this.lastPlayHandledAt = now;

      // If <audio> already holds our preserved paused speech blob, let it continue playing
      // natively and synchronize engine + MediaSession immediately instead of pausing it!
      if (
        this.audioMode === 'idle' &&
        this.pausedResumeSnapshot &&
        audio.src === this.pausedResumeSnapshot.url &&
        audio.readyState >= 1
      ) {
        this.isPaused = false;
        const epoch = ++this.playbackEpoch;
        if (this.tryInstantResumeFromPausedSnapshot(this.currentIndex, epoch)) {
          this.callbacks.onExternalPlay?.();
          return;
        }
      }

      if (this.audioMode === 'idle') {
        this.expectedAudioPause = true;
        try {
          audio.pause();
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
      this.callbacks.onExternalPlay?.();
    });

    audio.addEventListener('playing', () => {
      if (this.isPaused && this.audioMode !== 'preview') {
        // Distinguish a late play() settling right after synchronous pause() (<120ms)
        // from a genuine OS/Bluetooth headset resume directly on <audio>.
        const sincePauseMs = Date.now() - this.lastPauseHandledAt;
        if (
          sincePauseMs > 120 &&
          this.pausedResumeSnapshot &&
          audio.src === this.pausedResumeSnapshot.url &&
          audio.readyState >= 1
        ) {
          this.isPaused = false;
          const epoch = ++this.playbackEpoch;
          if (this.tryInstantResumeFromPausedSnapshot(this.currentIndex, epoch)) {
            this.callbacks.onExternalPlay?.();
            return;
          }
        }
        // Guard against any late audio.play() settling after a synchronous pause(), without revoking paused blob
        this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
        return;
      }
      this.clearNearEndPauseFallbackTimer();
      this.syncPersistentAudioRate(audio);
      if (this.status === 'playing' || this.wakeCheckBridgeActive) {
        this.enforceNavigatorPlayingState();
      }
      if (
        this.audioMode === 'speech' &&
        this.status === 'playing' &&
        !this.isPaused &&
        this.activeAudioPlaybackId === this.activePlaybackId
      ) {
        this.applyAudioRate(audio, this.rate);
        this.setChapterTransitionInFlight(false);
        FenrirMediaSession.endChapterTransition(true);
        this.syncMediaSessionPosition();
      } else if (this.audioMode === 'wake_check' && this.wakeCheckBridgeActive) {
        this.syncWakeCheckProgressFromAudio(audio);
      }
    });

    audio.addEventListener('loadedmetadata', () => {
      this.syncPersistentAudioRate(audio);
    });

    audio.addEventListener('loadeddata', () => {
      this.syncPersistentAudioRate(audio);
      if (!this.isPaused && (this.status === 'playing' || this.wakeCheckBridgeActive)) {
        this.enforceNavigatorPlayingState();
      }
    });

    audio.addEventListener('canplay', () => {
      this.syncPersistentAudioRate(audio);
    });

    audio.addEventListener('ratechange', () => {
      if (
        this.audioMode === 'idle' ||
        this.isInternalSrcSwap ||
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

    audio.addEventListener('timeupdate', () => {
      if (this.isPaused) return;
      if (this.audioMode === 'wake_check' && this.wakeCheckBridgeActive) {
        this.syncWakeCheckProgressFromAudio(audio);
        return;
      }
      if (this.audioMode === 'speech' && this.status === 'playing') {
        if (!audio.paused) {
          this.speechPausedDetectedAt = 0;
        }
        // Always update live sentence index even when screen is off (GlobalTts already skips React re-renders while hidden)
        this.syncProgressFromActiveAudioTime(audio, true);
        if (
          !this.isInternalSrcSwap &&
          !this.isResuming &&
          this.activeAbortController === null &&
          (audio.ended || (audio.paused && this.isAudioAtOrNearEnd(audio)))
        ) {
          this.handleSpeechAudioEnded(
            audio,
            this.activeAudioPlaybackId,
            this.activeAudioSentence,
            this.activeAudioEpoch
          );
        }
      }
    });

    audio.addEventListener('pause', () => {
      // Ignore our own pause(), src-swap transient pauses, active Bluetooth resume handshake ghost pauses,
      // preview/bridge/wake_confirm pauses, foreground fetch transitions, and natural track-end pauses.
      if (
        this.expectedAudioPause ||
        this.isInternalSrcSwap ||
        this.isResuming ||
        this.audioMode === 'idle' ||
        this.audioMode === 'preview' ||
        this.audioMode === 'bridge' ||
        this.audioMode === 'wake_confirm' ||
        this.activeAbortController !== null ||
        audio.ended
      ) {
        return;
      }
      if (this.isPaused) return;

      if (this.audioMode === 'speech') {
        this.syncProgressFromActiveAudioTime(audio, true);
        // At 3x-4x speed on Android Chrome, pause can fire slightly before duration instead of ended.
        // Never treat a near-end pause as an external Bluetooth pause; wait briefly (220ms) for native 'ended',
        // and fall back to handleSpeechAudioEnded if 'ended' never arrives.
        if (this.isAudioAtOrNearEnd(audio)) {
          const pausedPlaybackId = this.activeAudioPlaybackId;
          const pausedSentence = this.activeAudioSentence;
          const pausedEpoch = this.activeAudioEpoch;
          this.clearNearEndPauseFallbackTimer();
          if (audio.ended) {
            this.handleSpeechAudioEnded(audio, pausedPlaybackId, pausedSentence, pausedEpoch);
          } else if (typeof window !== 'undefined') {
            this.nearEndPauseFallbackTimer = window.setTimeout(() => {
              this.nearEndPauseFallbackTimer = null;
              if (
                this.audioMode === 'speech' &&
                !this.isPaused &&
                this.status === 'playing' &&
                pausedEpoch === this.playbackEpoch &&
                pausedPlaybackId === this.activePlaybackId &&
                this.activeAudioEpoch === pausedEpoch &&
                this.activeAudioPlaybackId === pausedPlaybackId &&
                audio.paused &&
                this.isAudioAtOrNearEnd(audio)
              ) {
                this.handleSpeechAudioEnded(audio, pausedPlaybackId, pausedSentence, pausedEpoch);
              }
            }, 220);
          } else {
            this.handleSpeechAudioEnded(audio, pausedPlaybackId, pausedSentence, pausedEpoch);
          }
          return;
        }
      }

      // Genuine external OS / Bluetooth headset pause directly on <audio>
      const now = Date.now();
      if (now - this.lastPauseHandledAt < 120) return;
      this.lastPauseHandledAt = now;

      if (this.audioMode === 'wake_check' && this.wakeCheckBridgeActive) {
        this.callbacks.onExternalPause?.();
        return;
      }

      // Preserve active blob & exact timestamp BEFORE transitioning to idle so headset Play resumes instantly
      const preservePausedBlob = this.capturePausedResumeSnapshot();

      // Immediately synchronize engine, abort in-flight fetches, and notify globalTts
      this.speechPausedDetectedAt = 0;
      this.setChapterTransitionInFlight(false);
      this.isPaused = true;
      this.playbackEpoch++;
      this.clearWakeCheckCallbacks();
      this.cancelSpeechInternal(false, true, preservePausedBlob);
      FenrirMediaSession.endChapterTransition(false, 'paused');
      this.emitState('paused');
      this.callbacks.onExternalPause?.();
    });

    audio.addEventListener('ended', () => {
      this.clearNearEndPauseFallbackTimer();
      const mode = this.audioMode;
      const endedPlaybackId = this.activeAudioPlaybackId;
      const endedEpoch = this.activeAudioEpoch;
      const endedSentence = this.activeAudioSentence;

      if (mode === 'wake_check') {
        this.handleWakeCheckTrackEnded(endedEpoch);
        return;
      }

      if (mode === 'wake_confirm') {
        this.resolveWakeConfirmChime();
        queueMicrotask(() => {
          if (
            this.audioMode === 'wake_confirm' &&
            !this.isPaused &&
            this.activeAudioEpoch === endedEpoch &&
            isPersistentAudioVoiceId(this.voiceURI)
          ) {
            this.switchToSilentBridge(endedPlaybackId);
          }
        });
        return;
      }

      if (mode === 'bridge') {
        if (!this.isPaused && this.status === 'playing' && endedEpoch === this.playbackEpoch) {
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
        this.handleSpeechAudioEnded(audio, endedPlaybackId, endedSentence, endedEpoch);
      }
    });

    audio.addEventListener('error', () => {
      if (this.audioMode === 'idle' || this.isInternalSrcSwap) return;
      if (this.audioMode === 'wake_confirm') {
        this.resolveWakeConfirmChime();
        return;
      }
      if (this.audioMode === 'bridge' || this.audioMode === 'wake_check') return;
      if (this.activeAudioPlaybackId !== this.activePlaybackId) return;

      if (this.audioMode === 'preview') {
        this.pausePersistentAudioToIdle();
        this.finishPreview();
        this.callbacks.onError?.(new Error('Önizleme sesi oynatılamadı.'));
        return;
      }

      if (this.audioMode === 'speech') {
        const failedEpoch = this.activeAudioEpoch;
        const failedCacheKey = this.currentSpeechCacheKey;
        if (
          failedEpoch === this.playbackEpoch &&
          !this.isPaused &&
          this.status === 'playing' &&
          this.scheduleSpeechRecoveryRetry(failedEpoch, failedCacheKey)
        ) {
          return;
        }
        this.isPaused = true;
        this.playbackEpoch++;
        this.pausePersistentAudioToIdle();
        this.emitState('paused');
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
    this.isPaused = false;
    FenrirMediaSession.primePlayback();
    const audio = this.ensurePersistentAudio();
    if (audio && isPersistentAudioVoiceId(this.voiceURI)) {
      if (
        this.pausedResumeSnapshot &&
        audio.src === this.pausedResumeSnapshot.url &&
        audio.readyState >= 1
      ) {
        return;
      }
      this.switchToSilentBridge(this.activePlaybackId || 'prime');
    }
  }

  /**
   * Starts the 15s inaudible-dither keep-alive bridge during loading or chapter transition.
   * NEVER starts if playback is paused.
   */
  keepAliveBridgeForTransition(): void {
    if (this.isPaused) return;
    const audio = this.ensurePersistentAudio();
    if (audio && isPersistentAudioVoiceId(this.voiceURI)) {
      this.switchToSilentBridge(`transition_${this.playbackEpoch}`);
    }
    FenrirMediaSession.reinforcePlayingState();
  }

  private resolveWakeConfirmChime(): void {
    if (this.wakeConfirmTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.wakeConfirmTimer);
      this.wakeConfirmTimer = null;
    }
    const resolver = this.wakeConfirmResolver;
    this.wakeConfirmResolver = null;
    resolver?.();
  }

  /**
   * Plays the soft ~320 ms PCM WAV confirmation chime immediately on the single persistent <audio>
   * element at a guaranteed 1.0x rate (preservesPitch = true), even if the user reads at 3.5x.
   * Always resolves on ended, error, cancellation, or within a 450 ms hard safety timeout.
   */
  playWakeConfirmChime(): Promise<void> {
    this.resolveWakeConfirmChime();
    this.clearWakeCheckCallbacks();
    this.isPaused = false;

    const audio = this.ensurePersistentAudio();
    if (!audio) {
      return Promise.resolve();
    }

    const chimeUrl = getWakeConfirmChimeWavUrl();
    const epoch = ++this.playbackEpoch;
    const playbackId = `wake_confirm_${Date.now()}_${++this.playbackCounter}`;
    this.activePlaybackId = playbackId;

    const swapToken = this.swapPersistentAudioSource(
      audio,
      chimeUrl,
      {
        mode: 'wake_confirm',
        loop: false,
        playbackRate: 1,
        volume: 1.0,
        playbackId,
        epoch,
        sentence: null
      },
      true
    );

    // Strictly enforce 1.0x playbackRate & preservesPitch = true before playing
    this.applyAudioRate(audio, 1);
    try {
      audio.currentTime = 0;
    } catch {
      // Ignore seek errors before metadata loads
    }

    FenrirMediaSession.setPlaybackState('playing');
    FenrirMediaSession.reinforcePlayingState();

    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (this.wakeConfirmTimer !== null && typeof window !== 'undefined') {
          window.clearTimeout(this.wakeConfirmTimer);
          this.wakeConfirmTimer = null;
        }
        if (this.wakeConfirmResolver === finish) {
          this.wakeConfirmResolver = null;
        }
        resolve();
      };

      this.wakeConfirmResolver = finish;

      if (typeof window !== 'undefined') {
        this.wakeConfirmTimer = window.setTimeout(() => {
          this.wakeConfirmTimer = null;
          finish();
          queueMicrotask(() => {
            if (
              this.audioMode === 'wake_confirm' &&
              !this.isPaused &&
              this.activeAudioEpoch === epoch &&
              isPersistentAudioVoiceId(this.voiceURI)
            ) {
              this.switchToSilentBridge(playbackId);
            }
          });
        }, 450);
      }

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            this.endInternalSrcSwap(swapToken);
            if (
              this.audioMode === 'wake_confirm' &&
              epoch === this.playbackEpoch &&
              !this.isPaused
            ) {
              this.applyAudioRate(audio, 1);
            }
          })
          .catch(() => {
            this.endInternalSrcSwap(swapToken);
            if (
              epoch === this.playbackEpoch &&
              !this.isPaused &&
              isPersistentAudioVoiceId(this.voiceURI)
            ) {
              this.switchToSilentBridge(playbackId);
            }
            finish();
          });
      } else {
        this.endInternalSrcSwap(swapToken);
      }
    });
  }

  /**
   * Starts fetching/warming the audio batch for `sentenceIndex` (default 0) in the background
   * without disturbing the persistent <audio> element (used during parallel wake-confirm chime).
   */
  prefetchSentenceAudio(sentenceIndex = 0): void {
    if (!isPersistentAudioVoiceId(this.voiceURI) || this.sentences.length === 0 || this.isPaused) {
      return;
    }
    const targetIdx = this.findNextNonEmptyIndex(sentenceIndex);
    if (targetIdx === -1) return;
    const { batch } = this.getCanonicalAiBatchForSentence(targetIdx);
    if (!this.getCachedAiAudioUrl(batch.cacheKey) && !this.hasLivePendingFetch(batch.cacheKey)) {
      if (!this.prefetchAbortController || this.prefetchAbortController.signal.aborted) {
        this.prefetchAbortController = new AbortController();
      }
      const signal = this.prefetchAbortController.signal;
      void this.fetchAiAudioUrlWithRetry(
        batch,
        signal,
        AI_FETCH_MAX_RETRIES,
        AI_FETCH_TIMEOUT_MS
      ).catch(() => {});
    }
    this.prefetchNextAiSegments(batch.endIndex);
  }

  /**
   * Plays a real-duration (20s) WAV track with an optional soft two-tone chime at 0..0.55s
   * followed by inaudible -84 dB dither directly on the single persistent <audio> element.
   * Keeps Android Bluetooth AVRCP Next/SeekForward routing alive with screen off and relies
   * on the native <audio> ended event for exact expiration even under Android Doze.
   */
  playWakeCheckTrack(
    onTickSecondsLeft: (secLeft: number) => void,
    onExpired: () => void,
    options?: { durationSec?: number; includeChime?: boolean }
  ): void {
    const durationSec = Math.max(5, Math.min(60, Math.round(options?.durationSec ?? 20)));
    const includeChime = options?.includeChime !== false;

    const epoch = ++this.playbackEpoch;
    this.isPaused = false;
    this.playbackCounter++;
    this.activePlaybackId = `wake_check_${epoch}`;
    this.clearSpeechTimers();
    this.clearActiveUtteranceRefs();
    this.activeSentenceRef = null;
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    this.clearPrefetchPipeline();

    this.clearWakeCheckCallbacks();
    this.wakeCheckBridgeActive = true;
    this.wakeCheckDurationSec = durationSec;
    this.wakeCheckEpoch = epoch;
    this.wakeCheckStartedAt = Date.now();
    this.wakeCheckLastReportedSec = durationSec;
    this.wakeCheckOnTick = onTickSecondsLeft;
    this.wakeCheckOnExpired = onExpired;

    // Wall-clock fallback timer in case autoplay/audio-focus is rejected with screen off
    if (typeof window !== 'undefined') {
      this.wakeCheckFallbackTimer = window.setTimeout(() => {
        this.wakeCheckFallbackTimer = null;
        if (
          this.wakeCheckBridgeActive &&
          this.wakeCheckEpoch === epoch &&
          epoch === this.playbackEpoch &&
          !this.isPaused
        ) {
          this.handleWakeCheckTrackEnded(epoch);
        }
      }, durationSec * 1000 + 150);
    }

    const audio = this.ensurePersistentAudio();
    if (!audio) {
      onTickSecondsLeft(durationSec);
      return;
    }

    const wakeUrl = getWakeCheckWavUrl(durationSec, includeChime);
    const swapToken = this.swapPersistentAudioSource(
      audio,
      wakeUrl,
      {
        mode: 'wake_check',
        loop: false,
        playbackRate: 1,
        volume: 1.0,
        playbackId: this.activePlaybackId,
        epoch,
        sentence: null
      },
      true
    );

    try {
      audio.currentTime = 0;
    } catch {
      // Ignore seek errors before metadata loads
    }

    FenrirMediaSession.setPlaybackState('playing');
    FenrirMediaSession.updatePositionState({
      duration: durationSec,
      position: 0,
      playbackRate: 1
    });
    onTickSecondsLeft(durationSec);

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      void playPromise
        .then(() => {
          if (epoch !== this.playbackEpoch || this.isPaused) {
            if (this.isPaused || this.status === 'stopped') {
              this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
            }
            return;
          }
          this.endInternalSrcSwap(swapToken);
          this.applyAudioRate(audio, 1);
          this.enforceNavigatorPlayingState();
        })
        .catch(() => {
          if (epoch !== this.playbackEpoch || this.isPaused) return;
          this.endInternalSrcSwap(swapToken);
          if (typeof window !== 'undefined') {
            window.setTimeout(() => {
              if (epoch !== this.playbackEpoch || this.isPaused || this.audioMode !== 'wake_check') {
                return;
              }
              void audio.play().catch(() => {});
            }, 120);
          }
        });
    } else {
      this.endInternalSrcSwap(swapToken);
    }
  }

  /**
   * Cleanly ends a wake check (on 20s timeout or user cancel) into paused state,
   * releasing Wake Lock and syncing MediaSession to 'paused'.
   */
  pauseForWakeCheckEnd(): void {
    this.setChapterTransitionInFlight(false);
    this.isPaused = true;
    this.playbackEpoch++;
    this.lastPauseHandledAt = Date.now();
    this.clearWakeCheckCallbacks();
    this.cancelSpeechInternal(false, true);
    FenrirMediaSession.endChapterTransition(false);
    if (this.status === 'paused') {
      FenrirMediaSession.setPlaybackState('paused');
    } else {
      this.emitState('paused');
    }
  }

  isBrowserSpeechActive(): boolean {
    return Boolean(!isPersistentAudioVoiceId(this.voiceURI) && this.status === 'playing' && synth && (synth.speaking || synth.pending));
  }

  isPlaybackProtectedFromPause(): boolean {
    if (this.wakeCheckBridgeActive) return true;
    if (this.status !== 'playing' || this.isPaused) return false;
    if (!isPersistentAudioVoiceId(this.voiceURI)) {
      return this.isBrowserSpeechActive();
    }
    return (
      this.audioMode === 'bridge' ||
      this.isInternalSrcSwap ||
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

  private isUrlHeldInCache(url: string): boolean {
    for (const cachedUrl of this.audioCache.values()) {
      if (cachedUrl === url) return true;
    }
    return false;
  }

  private isUrlBoundToAudioElement(url: string): boolean {
    const audio = this.persistentAudio;
    if (!audio) return false;
    return audio.src === url || audio.currentSrc === url;
  }

  private flushRetiredBlobUrls(): void {
    if (this.retiredBlobUrls.size === 0) return;
    const preservedPausedUrl = this.pausedResumeSnapshot?.url ?? null;
    for (const url of Array.from(this.retiredBlobUrls)) {
      if (
        url !== this.currentSpeechUrl &&
        url !== preservedPausedUrl &&
        !this.isUrlBoundToAudioElement(url) &&
        !isProtectedSystemWavUrl(url) &&
        !this.isUrlHeldInCache(url)
      ) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore
        }
        this.retiredBlobUrls.delete(url);
      }
    }
  }

  private retireOrRevokeBlobUrl(url: string | null | undefined): void {
    if (!url || !url.startsWith('blob:') || isProtectedSystemWavUrl(url)) return;
    const preservedPausedUrl = this.pausedResumeSnapshot?.url ?? null;
    if (
      url === this.currentSpeechUrl ||
      url === preservedPausedUrl ||
      this.isUrlBoundToAudioElement(url) ||
      this.isUrlHeldInCache(url)
    ) {
      this.retiredBlobUrls.add(url);
      return;
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore
    }
  }

  private clearPausedResumeSnapshot(): void {
    const oldUrl = this.pausedResumeSnapshot?.url;
    this.pausedResumeSnapshot = null;
    if (oldUrl) {
      this.retireOrRevokeBlobUrl(oldUrl);
      this.flushRetiredBlobUrls();
    }
  }

  private swapPersistentAudioSource(
    audio: HTMLAudioElement,
    nextSrc: string,
    options: {
      mode: 'bridge' | 'speech' | 'preview' | 'wake_check' | 'wake_confirm';
      loop: boolean;
      playbackRate: number;
      volume: number;
      playbackId: string;
      epoch?: number;
      sentence: SpeechSentence | null;
      cacheKey?: string;
      batchEndIndex?: number;
      batchStartParagraphIndex?: number;
      batchEndParagraphIndex?: number;
      batchSlices?: AiBatchSlice[];
    },
    holdSwapGuardUntilPlaySettles = false
  ): number {
    const prevSpeechUrl = this.currentSpeechUrl;
    const prevSpeechCacheKey = this.currentSpeechCacheKey;
    const nextSpeechCacheKey = options.mode === 'speech' ? (options.cacheKey ?? null) : null;
    const swapToken = this.beginInternalSrcSwap(holdSwapGuardUntilPlaySettles ? 4000 : 1200);
    this.clearNearEndPauseFallbackTimer();
    this.expectedAudioPause = false;
    this.rateSyncAttemptsForSrc = 0;
    this.audioMode = options.mode;
    this.activeAudioPlaybackId = options.playbackId;
    this.activeAudioEpoch =
      typeof options.epoch === 'number' ? options.epoch : this.playbackEpoch;
    this.activeAudioSentence = options.sentence;
    this.activeAudioBatchEndIndex =
      typeof options.batchEndIndex === 'number'
        ? options.batchEndIndex
        : options.sentence
        ? options.sentence.index
        : -1;
    this.activeAudioBatchStartParagraphIndex =
      typeof options.batchStartParagraphIndex === 'number'
        ? options.batchStartParagraphIndex
        : options.sentence
        ? options.sentence.paragraphIndex
        : -1;
    this.activeAudioBatchEndParagraphIndex =
      typeof options.batchEndParagraphIndex === 'number'
        ? options.batchEndParagraphIndex
        : options.sentence
        ? options.sentence.paragraphIndex
        : -1;
    this.activeAudioBatchSlices = options.batchSlices ? options.batchSlices.slice() : [];
    this.currentSpeechUrl =
      options.mode === 'bridge' ||
      options.mode === 'wake_check' ||
      options.mode === 'wake_confirm'
        ? null
        : nextSrc;
    this.currentSpeechCacheKey = nextSpeechCacheKey;

    // Release already-played speech chunk from audioCache so its Blob URL is promptly revoked
    if (
      prevSpeechCacheKey &&
      prevSpeechUrl &&
      prevSpeechUrl !== nextSrc &&
      prevSpeechCacheKey !== nextSpeechCacheKey &&
      this.audioCache.get(prevSpeechCacheKey) === prevSpeechUrl
    ) {
      this.audioCache.delete(prevSpeechCacheKey);
    }

    try {
      audio.loop = options.loop;
      audio.volume = options.volume;
      // Set defaultPlaybackRate & playbackRate both before and after changing src:
      // assigning src invokes media load(), which resets playbackRate to defaultPlaybackRate.
      this.applyAudioRate(audio, options.playbackRate);
      if (audio.src !== nextSrc) {
        audio.src = nextSrc;
      } else {
        try {
          audio.currentTime = 0;
        } catch {
          // Ignore seek errors before metadata loads
        }
      }
      this.applyAudioRate(audio, options.playbackRate);
    } finally {
      if (!holdSwapGuardUntilPlaySettles) {
        this.endInternalSrcSwap(swapToken);
      }
      if (prevSpeechUrl && prevSpeechUrl !== nextSrc) {
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            this.retireOrRevokeBlobUrl(prevSpeechUrl);
            this.flushRetiredBlobUrls();
          }, 1500);
        } else {
          this.retireOrRevokeBlobUrl(prevSpeechUrl);
          this.flushRetiredBlobUrls();
        }
      } else {
        this.flushRetiredBlobUrls();
      }
    }
    return swapToken;
  }

  private switchToSilentBridge(playbackId: string): void {
    // NEVER spin up the keep-alive bridge while paused
    if (this.isPaused) return;
    const audio = this.ensurePersistentAudio();
    if (!audio) return;
    const bridgeUrl = this.getSilentBridgeUrl();
    const bridgeVolume = this.computeEffectiveAudioVolume(this.activeAiVoiceName);
    const epoch = this.playbackEpoch;
    let swapToken: number | undefined;

    if (this.audioMode !== 'bridge' || audio.src !== bridgeUrl) {
      swapToken = this.swapPersistentAudioSource(
        audio,
        bridgeUrl,
        {
          mode: 'bridge',
          loop: true,
          playbackRate: 1,
          volume: bridgeVolume,
          playbackId,
          epoch,
          sentence: null
        },
        true
      );
    } else {
      this.activeAudioPlaybackId = playbackId;
      this.activeAudioEpoch = epoch;
      this.activeAudioSentence = null;
      this.activeAudioBatchEndIndex = -1;
      this.activeAudioBatchStartParagraphIndex = -1;
      this.activeAudioBatchEndParagraphIndex = -1;
      this.activeAudioBatchSlices = [];
      audio.loop = true;
      this.applyAudioRate(audio, 1);
    }

    if (!this.isPaused && (this.status === 'playing' || this.wakeCheckBridgeActive)) {
      this.enforceNavigatorPlayingState();
    }
    if (audio.paused && !this.isPaused) {
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            if (epoch !== this.playbackEpoch || this.isPaused) {
              if (this.isPaused || this.status === 'stopped') {
                this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
              }
              return;
            }
            if (swapToken !== undefined) this.endInternalSrcSwap(swapToken);
          })
          .catch(() => {
            if (swapToken !== undefined) this.endInternalSrcSwap(swapToken);
            if (
              epoch !== this.playbackEpoch ||
              this.isPaused ||
              this.audioMode !== 'bridge' ||
              typeof window === 'undefined'
            ) {
              return;
            }
            window.setTimeout(() => {
              if (
                epoch !== this.playbackEpoch ||
                this.isPaused ||
                this.audioMode !== 'bridge' ||
                !audio.paused
              ) {
                return;
              }
              const retryPromise = audio.play();
              if (retryPromise && typeof retryPromise.then === 'function') {
                void retryPromise
                  .then(() => {
                    if (epoch !== this.playbackEpoch || this.isPaused) {
                      if (this.isPaused || this.status === 'stopped') {
                        this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
                      }
                      return;
                    }
                  })
                  .catch(() => {});
              }
            }, 120);
          });
      } else if (swapToken !== undefined) {
        this.endInternalSrcSwap(swapToken);
      }
    } else if (swapToken !== undefined) {
      this.endInternalSrcSwap(swapToken);
    }
  }

  private pausePersistentAudioToIdle(preservePausedBlob = false): void {
    const prevSpeechUrl = this.currentSpeechUrl;
    this.clearNearEndPauseFallbackTimer();
    this.endInternalSrcSwap();
    this.currentSpeechUrl = null;
    this.currentSpeechCacheKey = null;
    this.audioMode = 'idle';
    this.activeAudioPlaybackId = '';
    this.activeAudioEpoch = 0;
    this.activeAudioSentence = null;
    this.activeAudioBatchEndIndex = -1;
    this.activeAudioBatchStartParagraphIndex = -1;
    this.activeAudioBatchEndParagraphIndex = -1;
    this.activeAudioBatchSlices = [];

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

    if (prevSpeechUrl && !preservePausedBlob) {
      this.retireOrRevokeBlobUrl(prevSpeechUrl);
    }
    if (!preservePausedBlob) {
      this.flushRetiredBlobUrls();
    }
  }

  private clearPrefetchPipeline(): void {
    this.prefetchPipelineId++;
    this.activePrefetchCount = 0;
    this.prefetchQueue = [];
    if (this.prefetchAbortController) {
      this.prefetchAbortController.abort();
      this.prefetchAbortController = null;
    }
  }

  private cancelSpeechInternal(
    preserveAiBridge = false,
    resetPrefetch = false,
    preservePausedBlob = false
  ): boolean {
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
    if (resetPrefetch) {
      this.clearPrefetchPipeline();
    }
    if (preserveAiBridge && !this.isPaused && isPersistentAudioVoiceId(this.voiceURI)) {
      this.switchToSilentBridge('transition');
    } else {
      this.clearWakeCheckCallbacks();
      this.pausePersistentAudioToIdle(preservePausedBlob);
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
      if (hasSpeakableSpeechText(formatTextForSpeech(candidate.text, this.activeBookId))) {
        return i;
      }
    }
    return -1;
  }

  private setCacheEntry(key: string, blobUrl: string): void {
    if (this.audioCache.has(key)) {
      const existing = this.audioCache.get(key);
      this.audioCache.delete(key);
      if (existing && existing !== blobUrl) {
        this.retireOrRevokeBlobUrl(existing);
      }
    } else {
      while (this.audioCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = this.audioCache.keys().next().value;
        if (!oldestKey) break;
        const evictedUrl = this.audioCache.get(oldestKey);
        this.audioCache.delete(oldestKey);
        if (evictedUrl && evictedUrl !== blobUrl) {
          this.retireOrRevokeBlobUrl(evictedUrl);
        }
      }
    }
    this.audioCache.set(key, blobUrl);
    this.flushRetiredBlobUrls();
  }

  private getCanonicalBatchPlanOptions(): CanonicalBatchPlanOptions {
    return {
      bookId: this.activeBookId,
      voiceURI: this.voiceURI,
      pitchProfile: this.pitchProfile,
      dialogueSeparationEnabled: this.dialogueSeparationEnabled,
      dialogueVoiceURI: this.dialogueVoiceURI
    };
  }

  private resolveEffectiveAiVoice(
    isDialogue: boolean
  ): { id: string; voiceName: string; engine: 'ai' | 'free_cloud' } {
    return resolveEffectiveAiVoiceProfile(isDialogue, {
      voiceURI: this.voiceURI,
      dialogueSeparationEnabled: this.dialogueSeparationEnabled,
      dialogueVoiceURI: this.dialogueVoiceURI
    });
  }

  private buildAiCacheKey(text: string, voiceName: string): string {
    return buildInternalAiMemoryCacheKey(text, voiceName, this.pitchProfile);
  }

  private getCachedAiAudioUrl(cacheKey: string): string | null {
    const cachedUrl = this.audioCache.get(cacheKey);
    if (!cachedUrl) return null;
    // Refresh LRU order so active & upcoming Blob URLs are never evicted prematurely
    this.audioCache.delete(cacheKey);
    this.audioCache.set(cacheKey, cachedUrl);
    return cachedUrl;
  }

  private buildAiBatchStartingAt(startIndex: number): AiSpeechBatch {
    return buildAiBatchForSentencesStartingAt(
      this.sentences,
      startIndex,
      this.getCanonicalBatchPlanOptions()
    );
  }

  private getCanonicalAiBatches(): AiSpeechBatch[] {
    const options = this.getCanonicalBatchPlanOptions();
    const signature = `${options.bookId ?? ''}|${options.voiceURI}|${options.pitchProfile}|${options.dialogueSeparationEnabled ? '1' : '0'}|${options.dialogueVoiceURI}|${this.sentences.length}|${this.sentencesVersionKey}`;
    if (
      this.canonicalBatchesCache &&
      (this.canonicalBatchesCache.sentencesRef === this.sentences ||
        this.canonicalBatchesCache.versionSeq === this.sentencesVersionSeq) &&
      this.canonicalBatchesCache.signature === signature
    ) {
      return this.canonicalBatchesCache.batches;
    }
    const batches = buildCanonicalAiBatchesForSentences(this.sentences, options);
    this.canonicalBatchesCache = {
      sentencesRef: this.sentences,
      versionSeq: this.sentencesVersionSeq,
      signature,
      batches
    };
    return batches;
  }

  /**
   * Resolves the canonical chapter batch containing sentenceIndex so mid-chapter pause/resume
   * and scrubbing ALWAYS hit the exact same Cache API keys downloaded from sentence 0.
   */
  private getCanonicalAiBatchForSentence(sentenceIndex: number): {
    batch: AiSpeechBatch;
    initialSeekFraction: number;
  } {
    const batches = this.getCanonicalAiBatches();
    for (const batch of batches) {
      if (sentenceIndex >= batch.startIndex && sentenceIndex <= batch.endIndex) {
        if (sentenceIndex <= batch.startIndex) {
          return { batch, initialSeekFraction: 0 };
        }
        const matchedSlice =
          batch.slices.find((s) => s.sentence.index === sentenceIndex) ||
          batch.slices.find((s) => s.sentence.index >= sentenceIndex);
        const rawFrac = matchedSlice ? matchedSlice.startFrac : 0;
        const clampedFrac = Math.max(0, Math.min(0.96, rawFrac));
        return { batch, initialSeekFraction: clampedFrac };
      }
    }
    return {
      batch: this.buildAiBatchStartingAt(sentenceIndex),
      initialSeekFraction: 0
    };
  }

  private applyInitialAudioSeekFraction(
    audio: HTMLAudioElement,
    fraction: number,
    playbackId: string,
    epoch: number
  ): void {
    if (!Number.isFinite(fraction) || fraction <= 0.005) return;
    const applySeek = () => {
      if (
        epoch !== this.playbackEpoch ||
        this.isPaused ||
        playbackId !== this.activePlaybackId ||
        this.audioMode !== 'speech'
      ) {
        return;
      }
      if (Number.isFinite(audio.duration) && audio.duration > 0.5) {
        try {
          const targetTime = Math.max(0, Math.min(audio.duration - 0.15, fraction * audio.duration));
          audio.currentTime = targetTime;
        } catch {
          // Ignore seek errors on unready media
        }
      }
    };

    if (audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0.5) {
      applySeek();
      return;
    }

    const onReady = () => {
      audio.removeEventListener('loadedmetadata', onReady);
      audio.removeEventListener('canplay', onReady);
      applySeek();
    };
    audio.addEventListener('loadedmetadata', onReady, { once: true });
    audio.addEventListener('canplay', onReady, { once: true });
  }

  private async fetchAiAudioUrl(
    text: string,
    voiceName: string,
    signal?: AbortSignal
  ): Promise<string> {
    const cacheKey = this.buildAiCacheKey(text, voiceName);
    const cachedUrl = this.getCachedAiAudioUrl(cacheKey);
    if (cachedUrl) {
      return cachedUrl;
    }

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let entry = this.pendingFetches.get(cacheKey);
    if (entry && entry.controller.signal.aborted) {
      this.pendingFetches.delete(cacheKey);
      entry = undefined;
    }
    if (!entry) {
      const sharedController = new AbortController();
      const persistentCacheUrl = buildAudioCacheKey({
        voice: voiceName,
        pitch: voiceName === FREE_CLOUD_VOICE_ID ? '' : this.pitchProfile,
        text
      });
      const textFallbackCacheUrl = buildTextFallbackAudioCacheKey(text);

      const fetchPromise = (async () => {
        // 1. Check exact rate-independent Cache API key first
        try {
          const cachedBlob = await getCachedAudioBlob(persistentCacheUrl);
          if (cachedBlob && cachedBlob.size > 0) {
            const cachedBlobUrl = URL.createObjectURL(cachedBlob);
            this.setCacheEntry(cacheKey, cachedBlobUrl);
            return cachedBlobUrl;
          }
        } catch {
          // Ignore persistent cache errors and continue
        }

        // 2. If explicitly offline, immediately try text-only fallback key before attempting network
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (isOffline) {
          try {
            const fallbackBlob = await getCachedAudioBlobByFallback(textFallbackCacheUrl);
            if (fallbackBlob && fallbackBlob.size > 0) {
              const fallbackBlobUrl = URL.createObjectURL(fallbackBlob);
              this.setCacheEntry(cacheKey, fallbackBlobUrl);
              return fallbackBlobUrl;
            }
          } catch {
            // Continue to standard flow
          }
        }

        try {
          if (voiceName === FREE_CLOUD_VOICE_ID) {
            const res = await apiFetch('/api/tts/free', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text, tl: 'tr' }),
              signal: sharedController.signal
            });

            if (!res.ok) {
              const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
              throw new TtsHttpError(
                errPayload.error || 'Ücretsiz bulut seslendirme verisi alınamadı.',
                res.status
              );
            }

            const rawBlob = await res.blob();
            if (!rawBlob || rawBlob.size === 0) {
              throw new Error('Ücretsiz bulut seslendirme boş ses döndürdü.');
            }

            const mp3Blob =
              rawBlob.type && rawBlob.type.includes('audio/')
                ? rawBlob
                : new Blob([rawBlob], { type: 'audio/mpeg' });
            const blobUrl = URL.createObjectURL(mp3Blob);
            this.setCacheEntry(cacheKey, blobUrl);
            void putCachedAudioBlob(persistentCacheUrl, mp3Blob, {
              fallbackUrl: textFallbackCacheUrl
            }).catch(() => {});
            return blobUrl;
          }

          const res = await apiFetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text,
              voiceName,
              pitchProfile: this.pitchProfile
            }),
            signal: sharedController.signal
          });

          if (!res.ok) {
            const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
            throw new TtsHttpError(
              errPayload.error || 'Seslendirme verisi alınamadı.',
              res.status
            );
          }

          const rawBlob = await res.blob();
          if (!rawBlob || rawBlob.size === 0) {
            throw new Error('Seslendirme verisi boş döndü.');
          }

          const responseMime = (res.headers.get('content-type') || rawBlob.type || 'audio/mpeg')
            .split(';')[0]
            .trim()
            .toLowerCase();
          const audioBlob =
            rawBlob.type && rawBlob.type.startsWith('audio/')
              ? rawBlob
              : new Blob([rawBlob], {
                  type: responseMime.startsWith('audio/') ? responseMime : 'audio/mpeg'
                });
          const blobUrl = URL.createObjectURL(audioBlob);
          this.setCacheEntry(cacheKey, blobUrl);
          void putCachedAudioBlob(persistentCacheUrl, audioBlob, {
            fallbackUrl: textFallbackCacheUrl
          }).catch(() => {});
          return blobUrl;
        } catch (networkErr) {
          if (sharedController.signal.aborted) {
            throw networkErr;
          }
          // 3. On network/fetch error (e.g. "Failed to fetch" in airplane mode), recover via text fallback key
          try {
            const fallbackBlob = await getCachedAudioBlobByFallback(textFallbackCacheUrl);
            if (fallbackBlob && fallbackBlob.size > 0) {
              const fallbackBlobUrl = URL.createObjectURL(fallbackBlob);
              this.setCacheEntry(cacheKey, fallbackBlobUrl);
              return fallbackBlobUrl;
            }
          } catch {
            // Ignore fallback lookup errors
          }
          throw networkErr;
        }
      })();

      entry = {
        promise: fetchPromise,
        controller: sharedController,
        waiters: 0
      };
      this.pendingFetches.set(cacheKey, entry);
      void fetchPromise
        .catch(() => {})
        .finally(() => {
          if (this.pendingFetches.get(cacheKey) === entry) {
            this.pendingFetches.delete(cacheKey);
          }
        });
    }

    const activeEntry = entry;
    activeEntry.waiters += 1;

    return await new Promise<string>((resolve, reject) => {
      let settled = false;

      const releaseWaiter = () => {
        if (settled) return;
        settled = true;
        if (signal) {
          signal.removeEventListener('abort', onCallerAbort);
        }
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      };

      const onCallerAbort = () => {
        releaseWaiter();
        if (activeEntry.waiters === 0) {
          if (this.pendingFetches.get(cacheKey) === activeEntry) {
            this.pendingFetches.delete(cacheKey);
          }
          activeEntry.controller.abort();
        }
        reject(new DOMException('Aborted', 'AbortError'));
      };

      if (signal) {
        if (signal.aborted) {
          onCallerAbort();
          return;
        }
        signal.addEventListener('abort', onCallerAbort, { once: true });
      }

      activeEntry.promise.then(
        (url) => {
          if (settled) return;
          releaseWaiter();
          resolve(url);
        },
        (err) => {
          if (settled) return;
          releaseWaiter();
          reject(err);
        }
      );
    });
  }

  /**
   * Pre-warms a text batch into the engine's in-memory Blob URL cache (`audioCache`)
   * using the exact same cache key format as `buildAiCacheKey`.
   * By default checks Cache API first (and network unless `options.cacheOnly` is true).
   */
  async prewarmTextBatchToMemoryCache(
    text: string,
    voiceName?: string,
    options?: {
      cacheOnly?: boolean;
      signal?: AbortSignal;
      pitchProfile?: PitchProfileId;
    }
  ): Promise<boolean> {
    const normalizedText = String(text || '').trim();
    if (!normalizedText || !isPersistentAudioVoiceId(this.voiceURI)) {
      return false;
    }
    if (options?.signal?.aborted) {
      return false;
    }

    const effectiveVoiceName =
      voiceName ||
      (isFreeCloudVoiceId(this.voiceURI)
        ? FREE_CLOUD_VOICE_ID
        : (AI_TURKISH_VOICES.find((v) => v.id === this.voiceURI) || AI_TURKISH_VOICES[0])
            .voiceName);
    const effectivePitch = options?.pitchProfile ?? this.pitchProfile;
    const cacheKey = buildInternalAiMemoryCacheKey(
      normalizedText,
      effectiveVoiceName,
      effectivePitch
    );

    if (this.getCachedAiAudioUrl(cacheKey)) {
      return true;
    }

    const persistentCacheUrl = buildAudioCacheKey({
      voice: effectiveVoiceName,
      pitch: effectiveVoiceName === FREE_CLOUD_VOICE_ID ? '' : effectivePitch,
      text: normalizedText
    });
    const textFallbackCacheUrl = buildTextFallbackAudioCacheKey(normalizedText);

    try {
      const cachedBlob =
        (await getCachedAudioBlob(persistentCacheUrl)) ||
        (await getCachedAudioBlobByFallback(textFallbackCacheUrl));
      if (cachedBlob && cachedBlob.size > 0) {
        if (options?.signal?.aborted) return false;
        const blobUrl = URL.createObjectURL(cachedBlob);
        this.setCacheEntry(cacheKey, blobUrl);
        return true;
      }
    } catch {
      // Ignore persistent cache lookup errors
    }

    if (options?.cacheOnly) {
      return false;
    }
    if (effectivePitch !== this.pitchProfile) {
      return false;
    }

    try {
      const url = await this.fetchAiAudioUrl(normalizedText, effectiveVoiceName, options?.signal);
      return Boolean(url);
    } catch {
      return false;
    }
  }

  /**
   * Convenience wrapper that computes the canonical first batch of an upcoming chapter
   * and promotes its Blob URL into the engine's RAM `audioCache` for instant 0ms handoff.
   */
  async prewarmChapterFirstBatchToMemoryCache(
    paragraphs: string[],
    bookId?: string | null,
    options?: {
      cacheOnly?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<boolean> {
    if (!Array.isArray(paragraphs) || paragraphs.length === 0) return false;
    if (!isPersistentAudioVoiceId(this.voiceURI)) return false;
    const planOptions: CanonicalBatchPlanOptions = {
      ...this.getCanonicalBatchPlanOptions(),
      bookId: bookId !== undefined ? bookId : this.activeBookId
    };
    const batches = planCanonicalChapterBatches(paragraphs, planOptions);
    const firstBatch = batches[0];
    if (!firstBatch || !firstBatch.spokenText) return false;
    return this.prewarmTextBatchToMemoryCache(firstBatch.spokenText, firstBatch.voiceName, options);
  }

  private async fetchAiAudioUrlWithTimeout(
    batch: AiSpeechBatch,
    controller: AbortController,
    timeoutMs = AI_FETCH_TIMEOUT_MS
  ): Promise<string> {
    let timerId: number | null = null;
    let timedOut = false;

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      if (typeof window === 'undefined') return;
      timerId = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new AiFetchTimeoutError());
      }, timeoutMs);
    });

    try {
      return await Promise.race([
        this.fetchAiAudioUrl(batch.spokenText, batch.voiceName, controller.signal),
        timeoutPromise
      ]);
    } catch (err) {
      if (timedOut) {
        throw new AiFetchTimeoutError();
      }
      throw err;
    } finally {
      if (timerId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerId);
      }
    }
  }

  private async fetchAiAudioUrlWithRetry(
    batch: AiSpeechBatch,
    parentSignal: AbortSignal,
    maxRetries = AI_FETCH_MAX_RETRIES,
    timeoutMs = AI_FETCH_TIMEOUT_MS
  ): Promise<string> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (parentSignal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const cached = this.getCachedAiAudioUrl(batch.cacheKey);
      if (cached) {
        return cached;
      }

      const attemptController = new AbortController();
      const onParentAbort = () => attemptController.abort();
      parentSignal.addEventListener('abort', onParentAbort, { once: true });

      try {
        return await this.fetchAiAudioUrlWithTimeout(batch, attemptController, timeoutMs);
      } catch (err: unknown) {
        lastError = err;
        if (parentSignal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        const canRetry =
          attempt < maxRetries &&
          isRetryableTtsNetworkOrTimeoutError(err, parentSignal.aborted);
        if (!canRetry) {
          throw err;
        }
        const isRateLimit = err instanceof TtsHttpError && err.status === 429;
        const retryDelayMs =
          attempt === 0
            ? isRateLimit
              ? 1600
              : 1200
            : isRateLimit
              ? 3000
              : 2500;
        await this.waitAbortableMs(retryDelayMs, parentSignal);
      } finally {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
    throw lastError instanceof Error ? lastError : new AiFetchTimeoutError();
  }

  private hasLivePendingFetch(cacheKey: string): boolean {
    const entry = this.pendingFetches.get(cacheKey);
    if (!entry) return false;
    if (entry.controller.signal.aborted) {
      this.pendingFetches.delete(cacheKey);
      return false;
    }
    return true;
  }

  private pumpPrefetchQueue(): void {
    if (!isPersistentAudioVoiceId(this.voiceURI) || this.isPaused) return;
    const epoch = this.playbackEpoch;
    const pipelineId = this.prefetchPipelineId;
    if (!this.prefetchAbortController || this.prefetchAbortController.signal.aborted) {
      this.prefetchAbortController = new AbortController();
    }
    const signal = this.prefetchAbortController.signal;

    const maxConcurrency = isFreeCloudVoiceId(this.voiceURI)
      ? FREE_CLOUD_PREFETCH_CONCURRENCY
      : PREFETCH_CONCURRENCY;
    while (this.activePrefetchCount < maxConcurrency && this.prefetchQueue.length > 0) {
      if (
        this.isPaused ||
        epoch !== this.playbackEpoch ||
        pipelineId !== this.prefetchPipelineId ||
        signal.aborted
      ) {
        break;
      }
      const nextBatch = this.prefetchQueue.shift();
      if (!nextBatch) break;
      if (
        this.getCachedAiAudioUrl(nextBatch.cacheKey) ||
        this.hasLivePendingFetch(nextBatch.cacheKey)
      ) {
        continue;
      }

      this.activePrefetchCount++;
      void this.fetchAiAudioUrlWithRetry(
        nextBatch,
        signal,
        AI_FETCH_MAX_RETRIES,
        AI_FETCH_TIMEOUT_MS
      )
        .catch(() => {
          // Prefetch failures are non-blocking; foreground play handles errors & retries
        })
        .finally(() => {
          if (pipelineId === this.prefetchPipelineId) {
            this.activePrefetchCount = Math.max(0, this.activePrefetchCount - 1);
          }
          if (!this.isPaused && this.status === 'playing' && this.prefetchQueue.length > 0) {
            this.pumpPrefetchQueue();
          }
        });
    }
  }

  private prefetchNextAiSegments(fromEndIndex: number): void {
    if (!isPersistentAudioVoiceId(this.voiceURI) || this.sentences.length === 0 || this.isPaused) {
      return;
    }

    const upcomingBatches: AiSpeechBatch[] = [];
    let cursor = fromEndIndex + 1;

    // Keep up to 10 upcoming 1400-1800 char blocks queued & prefetched (2 concurrent workers)
    while (upcomingBatches.length < PREFETCH_BATCH_DEPTH) {
      const nextIdx = this.findNextNonEmptyIndex(cursor);
      if (nextIdx === -1) break;
      const { batch } = this.getCanonicalAiBatchForSentence(nextIdx);
      upcomingBatches.push(batch);
      cursor = batch.endIndex + 1;
    }

    if (upcomingBatches.length === 0) return;

    const upcomingKeys = new Set(upcomingBatches.map((b) => b.cacheKey));
    const missing = upcomingBatches.filter(
      (b) =>
        !this.getCachedAiAudioUrl(b.cacheKey) &&
        !this.hasLivePendingFetch(b.cacheKey)
    );
    if (missing.length > 0) {
      const remainingQueue = this.prefetchQueue.filter((b) => !upcomingKeys.has(b.cacheKey));
      this.prefetchQueue = [...missing, ...remainingQueue].slice(0, PREFETCH_BATCH_DEPTH + 2);
    }
    this.pumpPrefetchQueue();
  }

  private emitSentenceProgress(sentence: SpeechSentence, isBatchTransition = false): void {
    this.syncMediaSessionPosition();
    this.callbacks.onSentenceChange?.(sentence.index, sentence.paragraphIndex, isBatchTransition);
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
      this.callbacks.onChapterEnd?.();
    }
  }

  private isPausedOrStopped(): boolean {
    return this.isPaused || this.status === 'stopped';
  }

  private async playAudioWithRetry(
    audio: HTMLAudioElement,
    playbackId: string,
    epoch: number
  ): Promise<void> {
    if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
      throw new DOMException('Playback aborted', 'AbortError');
    }
    try {
      await audio.play();
      if (epoch !== this.playbackEpoch || this.isPaused) {
        if (this.isPausedOrStopped()) {
          this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
        }
        throw new DOMException('Playback aborted', 'AbortError');
      }
    } catch (err: unknown) {
      if (
        epoch !== this.playbackEpoch ||
        this.isPaused ||
        playbackId !== this.activePlaybackId ||
        this.status !== 'playing'
      ) {
        throw new DOMException('Playback aborted', 'AbortError');
      }
      if (err instanceof DOMException && err.name === 'AbortError' && !audio.paused) {
        return;
      }
      // Automatic 120ms retry for Bluetooth audio focus wake-up delays (AbortError / NotAllowedError)
      await new Promise<void>((resolve) => window.setTimeout(resolve, 120));
      if (
        epoch !== this.playbackEpoch ||
        this.isPaused ||
        playbackId !== this.activePlaybackId ||
        this.status !== 'playing'
      ) {
        throw new DOMException('Playback aborted', 'AbortError');
      }
      if (!audio.paused) {
        return;
      }
      await audio.play();
      if (epoch !== this.playbackEpoch || this.isPaused) {
        if (this.isPausedOrStopped()) {
          this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
        }
        throw new DOMException('Playback aborted', 'AbortError');
      }
    }
  }

  private handleSpeechAudioEnded(
    audio: HTMLAudioElement,
    endedPlaybackId: string,
    endedSentence: SpeechSentence | null,
    endedEpoch: number
  ): void {
    if (
      endedEpoch !== this.playbackEpoch ||
      this.isPaused ||
      endedPlaybackId !== this.activePlaybackId ||
      this.status !== 'playing' ||
      !endedSentence
    ) {
      return;
    }

    this.clearNearEndPauseFallbackTimer();

    const searchFrom =
      (this.activeAudioBatchEndIndex >= endedSentence.index
        ? this.activeAudioBatchEndIndex
        : endedSentence.index) + 1;
    const nextIdx = this.findNextNonEmptyIndex(searchFrom);

    if (nextIdx === -1) {
      // Keep 15s dither keep-alive bridge & MediaSession 'playing' across chapter end
      // so GlobalTts can transition seamlessly to next chapter or 20s wake-check track.
      this.switchToSilentBridge(endedPlaybackId);
      FenrirMediaSession.beginChapterTransition();
      this.callbacks.onChapterEnd?.();
      return;
    }

    this.currentIndex = nextIdx;
    this.sentenceRetryCount = 0;
    this.speechPausedDetectedAt = 0;
    const { batch: nextBatch } = this.getCanonicalAiBatchForSentence(nextIdx);
    const playbackId = `pb_${Date.now()}_${++this.playbackCounter}`;
    const epoch = this.playbackEpoch;
    this.activePlaybackId = playbackId;
    const nextLeadSentence = nextBatch.sentences[0] ?? this.sentences[nextIdx];
    if (nextLeadSentence) {
      this.activeAudioSentence = nextLeadSentence;
      // CRITICAL: Commit & broadcast Block 2's starting sentence IMMEDIATELY BEFORE cache/fetch/play
      // so any subsequent network or autoplay pause NEVER falls back to Block 1 / Sentence 1 (00:00).
      this.emitSentenceProgress(nextLeadSentence, true);
    }

    const cachedUrl = this.getCachedAiAudioUrl(nextBatch.cacheKey);
    if (cachedUrl) {
      // Zero-bridge direct transition inside the ended event call stack (no awaits, no bridge WAV)
      this.enforceNavigatorPlayingState();
      const swapToken = this.swapPersistentAudioSource(
        audio,
        cachedUrl,
        {
          mode: 'speech',
          loop: false,
          playbackRate: this.rate,
          volume: this.computeEffectiveAudioVolume(nextBatch.voiceName),
          playbackId,
          epoch,
          sentence: nextBatch.sentences[0],
          cacheKey: nextBatch.cacheKey,
          batchEndIndex: nextBatch.endIndex,
          batchStartParagraphIndex: nextBatch.startParagraphIndex,
          batchEndParagraphIndex: nextBatch.endParagraphIndex,
          batchSlices: nextBatch.slices
        },
        true
      );
      this.applyAudioRate(audio, this.rate);
      this.prefetchNextAiSegments(nextBatch.endIndex);

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            if (epoch !== this.playbackEpoch || this.isPaused) {
              if (this.isPaused || this.status === 'stopped') {
                this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
              }
              return;
            }
            this.endInternalSrcSwap(swapToken);
            if (playbackId === this.activePlaybackId && this.status === 'playing') {
              if (this.audioMode === 'speech') {
                this.applyAudioRate(audio, this.rate);
                this.setChapterTransitionInFlight(false);
                FenrirMediaSession.endChapterTransition(true);
              }
              this.enforceNavigatorPlayingState();
            }
          })
          .catch(() => {
            if (
              epoch !== this.playbackEpoch ||
              this.isPaused ||
              playbackId !== this.activePlaybackId ||
              this.status !== 'playing'
            ) {
              this.endInternalSrcSwap(swapToken);
              return;
            }
            void this.playAudioWithRetry(audio, playbackId, epoch)
              .then(() => {
                this.endInternalSrcSwap(swapToken);
                if (
                  epoch === this.playbackEpoch &&
                  !this.isPaused &&
                  playbackId === this.activePlaybackId &&
                  this.status === 'playing' &&
                  this.audioMode === 'speech'
                ) {
                  this.applyAudioRate(audio, this.rate);
                  this.setChapterTransitionInFlight(false);
                  FenrirMediaSession.endChapterTransition(true);
                  this.enforceNavigatorPlayingState();
                }
              })
              .catch((err: unknown) => {
                this.endInternalSrcSwap(swapToken);
                if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
                  return;
                }
                if (err instanceof DOMException && err.name === 'AbortError' && !audio.paused) {
                  return;
                }
                const isNotAllowed = err instanceof DOMException && err.name === 'NotAllowedError';
                if (!isNotAllowed && this.scheduleSpeechRecoveryRetry(epoch, nextBatch.cacheKey)) {
                  return;
                }
                // Truthful pause at the ALREADY-COMMITTED Block 2 sentence (never zombie 'playing')
                this.setChapterTransitionInFlight(false);
                this.isPaused = true;
                this.playbackEpoch++;
                this.pausePersistentAudioToIdle();
                FenrirMediaSession.endChapterTransition(false, 'paused');
                this.emitState('paused');
                if (!isNotAllowed) {
                  this.callbacks.onError?.(
                    err instanceof Error ? err : new Error('Ses dosyası oynatılamadı.')
                  );
                }
              });
          });
      } else {
        this.endInternalSrcSwap(swapToken);
        if (this.audioMode === 'speech' && this.status === 'playing' && !this.isPaused) {
          this.applyAudioRate(audio, this.rate);
          this.setChapterTransitionInFlight(false);
          FenrirMediaSession.endChapterTransition(true);
        }
      }
      return;
    }

    // Next segment is not in RAM cache yet: immediately (0ms) switch to silent keep-alive bridge
    // so Android never sees a dead-air pause window while Cache API or network resolves.
    this.switchToSilentBridge(playbackId);
    this.prefetchNextAiSegments(nextBatch.endIndex);
    void this.awaitAndPlayAiBatch(audio, nextBatch, playbackId, epoch);
  }

  private waitAbortableMs(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      if (typeof window === 'undefined') {
        resolve();
        return;
      }
      const onAbort = () => {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      const timer = window.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async awaitAndPlayAiBatch(
    audio: HTMLAudioElement,
    batch: AiSpeechBatch,
    playbackId: string,
    epoch: number,
    initialSeekFraction = 0
  ): Promise<void> {
    if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
      return;
    }

    const controller = new AbortController();
    this.activeAbortController = controller;
    let overallGuardTimer: number | null = null;
    let overallTimedOut = false;

    const clearOverallGuardTimer = () => {
      if (overallGuardTimer !== null && typeof window !== 'undefined') {
        window.clearTimeout(overallGuardTimer);
        overallGuardTimer = null;
      }
    };

    if (typeof window !== 'undefined') {
      overallGuardTimer = window.setTimeout(() => {
        overallGuardTimer = null;
        overallTimedOut = true;
        controller.abort();
      }, AI_OVERALL_FETCH_GUARD_MS);
    }

    // Immediately (0ms) engage the 15s dither keep-alive bridge if not already active so Android
    // never drops audio focus or suspends background audio during Cache API or network awaits.
    if (
      epoch === this.playbackEpoch &&
      !this.isPaused &&
      playbackId === this.activePlaybackId &&
      this.status === 'playing' &&
      this.audioMode !== 'bridge'
    ) {
      this.switchToSilentBridge(playbackId);
    }

    try {
      let blobUrl = '';
      try {
        blobUrl = await this.fetchAiAudioUrlWithRetry(
          batch,
          controller.signal,
          AI_FETCH_MAX_RETRIES,
          AI_FETCH_TIMEOUT_MS
        );
      } finally {
        clearOverallGuardTimer();
      }

      if (
        epoch !== this.playbackEpoch ||
        this.isPaused ||
        playbackId !== this.activePlaybackId ||
        this.status !== 'playing'
      ) {
        return;
      }

      const swapToken = this.swapPersistentAudioSource(
        audio,
        blobUrl,
        {
          mode: 'speech',
          loop: false,
          playbackRate: this.rate,
          volume: this.computeEffectiveAudioVolume(batch.voiceName),
          playbackId,
          epoch,
          sentence: batch.sentences[0],
          cacheKey: batch.cacheKey,
          batchEndIndex: batch.endIndex,
          batchStartParagraphIndex: batch.startParagraphIndex,
          batchEndParagraphIndex: batch.endParagraphIndex,
          batchSlices: batch.slices
        },
        true
      );

      if (initialSeekFraction > 0.005) {
        this.applyInitialAudioSeekFraction(audio, initialSeekFraction, playbackId, epoch);
      }

      this.prefetchNextAiSegments(batch.endIndex);
      this.enforceNavigatorPlayingState();
      this.applyAudioRate(audio, this.rate);

      try {
        await this.playAudioWithRetry(audio, playbackId, epoch);
      } finally {
        this.endInternalSrcSwap(swapToken);
      }

      if (
        epoch === this.playbackEpoch &&
        !this.isPaused &&
        playbackId === this.activePlaybackId &&
        this.status === 'playing'
      ) {
        if (this.audioMode === 'speech') {
          this.applyAudioRate(audio, this.rate);
          this.setChapterTransitionInFlight(false);
          FenrirMediaSession.endChapterTransition(true);
        }
        this.enforceNavigatorPlayingState();
      }
    } catch (err: unknown) {
      clearOverallGuardTimer();
      if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
        return;
      }
      if (
        !overallTimedOut &&
        err instanceof DOMException &&
        err.name === 'AbortError' &&
        controller.signal.aborted
      ) {
        return;
      }
      const isNotAllowed = err instanceof DOMException && err.name === 'NotAllowedError';
      this.setChapterTransitionInFlight(false);
      this.isPaused = true;
      this.playbackEpoch++;
      this.pausePersistentAudioToIdle();
      FenrirMediaSession.endChapterTransition(false, 'paused');
      this.emitState('paused');
      if (!isNotAllowed) {
        this.callbacks.onError?.(
          overallTimedOut
            ? new AiFetchTimeoutError()
            : err instanceof Error
              ? err
              : new Error('Yapay zeka seslendirme hatası.')
        );
      }
    } finally {
      clearOverallGuardTimer();
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  private async speakWithAi(
    sentence: SpeechSentence,
    playbackId: string,
    epoch: number
  ): Promise<void> {
    if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
      return;
    }

    const { batch, initialSeekFraction } = this.getCanonicalAiBatchForSentence(sentence.index);

    this.emitState('playing');
    this.enforceNavigatorPlayingState();
    this.emitSentenceProgress(sentence, true);

    const audio = this.ensurePersistentAudio();
    if (!audio) {
      this.isPaused = true;
      this.emitState('stopped');
      this.callbacks.onError?.(new Error('Ses oynatıcısı başlatılamadı.'));
      return;
    }

    const cachedUrl = this.getCachedAiAudioUrl(batch.cacheKey);
    if (cachedUrl) {
      if (epoch !== this.playbackEpoch || this.isPaused) return;
      const swapToken = this.swapPersistentAudioSource(
        audio,
        cachedUrl,
        {
          mode: 'speech',
          loop: false,
          playbackRate: this.rate,
          volume: this.computeEffectiveAudioVolume(batch.voiceName),
          playbackId,
          epoch,
          sentence: batch.sentences[0],
          cacheKey: batch.cacheKey,
          batchEndIndex: batch.endIndex,
          batchStartParagraphIndex: batch.startParagraphIndex,
          batchEndParagraphIndex: batch.endParagraphIndex,
          batchSlices: batch.slices
        },
        true
      );

      if (initialSeekFraction > 0.005) {
        this.applyInitialAudioSeekFraction(audio, initialSeekFraction, playbackId, epoch);
      }

      this.prefetchNextAiSegments(batch.endIndex);
      this.enforceNavigatorPlayingState();
      this.applyAudioRate(audio, this.rate);

      try {
        await this.playAudioWithRetry(audio, playbackId, epoch);
        this.endInternalSrcSwap(swapToken);
        if (
          epoch === this.playbackEpoch &&
          !this.isPaused &&
          playbackId === this.activePlaybackId &&
          this.status === 'playing'
        ) {
          if (this.audioMode === 'speech') {
            this.applyAudioRate(audio, this.rate);
            this.setChapterTransitionInFlight(false);
            FenrirMediaSession.endChapterTransition(true);
          }
          this.enforceNavigatorPlayingState();
        }
      } catch (err: unknown) {
        this.endInternalSrcSwap(swapToken);
        if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
          return;
        }
        if (err instanceof DOMException && err.name === 'AbortError' && !audio.paused) {
          return;
        }
        const isNotAllowed = err instanceof DOMException && err.name === 'NotAllowedError';
        if (!isNotAllowed && this.scheduleSpeechRecoveryRetry(epoch, batch.cacheKey)) {
          return;
        }
        this.setChapterTransitionInFlight(false);
        this.isPaused = true;
        this.playbackEpoch++;
        this.pausePersistentAudioToIdle();
        FenrirMediaSession.endChapterTransition(false, 'paused');
        this.emitState('paused');
        if (!isNotAllowed) {
          this.callbacks.onError?.(
            err instanceof Error ? err : new Error('Yapay zeka seslendirme hatası.')
          );
        }
      }
      return;
    }

    // Engage 15s dither keep-alive bridge immediately (0ms) inside awaitAndPlayAiBatch on cache miss
    this.prefetchNextAiSegments(batch.endIndex);
    await this.awaitAndPlayAiBatch(audio, batch, playbackId, epoch, initialSeekFraction);
  }

  private scheduleSpeechRecoveryRetry(
    epoch: number,
    evictCacheKey?: string | null
  ): boolean {
    if (
      epoch !== this.playbackEpoch ||
      this.isPaused ||
      this.status !== 'playing' ||
      this.sentenceRetryCount >= 2 ||
      typeof window === 'undefined'
    ) {
      return false;
    }
    this.sentenceRetryCount++;
    const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const retryDelayMs = isHidden ? 0 : this.sentenceRetryCount === 1 ? 900 : 1800;

    if (evictCacheKey) {
      const evictedUrl = this.audioCache.get(evictCacheKey);
      this.audioCache.delete(evictCacheKey);
      if (evictedUrl) {
        this.retiredBlobUrls.add(evictedUrl);
      }
    }

    if (this.speechRetryTimer !== null) {
      window.clearTimeout(this.speechRetryTimer);
      this.speechRetryTimer = null;
    }

    // When screen is off, never rely on a long setTimeout that Android Doze freezes while audio is silent
    if (retryDelayMs === 0) {
      queueMicrotask(() => {
        if (epoch !== this.playbackEpoch || this.isPaused || this.status !== 'playing') {
          return;
        }
        this.speakCurrent(false, true);
      });
      return true;
    }

    if (isPersistentAudioVoiceId(this.voiceURI)) {
      this.switchToSilentBridge(`retry_${epoch}_${this.sentenceRetryCount}`);
    }

    this.speechRetryTimer = window.setTimeout(() => {
      this.speechRetryTimer = null;
      if (epoch !== this.playbackEpoch || this.isPaused || this.status !== 'playing') {
        return;
      }
      this.speakCurrent(false, true);
    }, retryDelayMs);
    return true;
  }

  private speakWithBrowser(
    sentence: SpeechSentence,
    spokenText: string,
    playbackId: string,
    delayBeforeSpeak: boolean,
    subChunkIndex = 0,
    subChunksOverride?: string[]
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

    // Sub-chunk long sentences (<=155 chars) strictly for Web Speech Synthesis so Chrome/Android's
    // ~15-second silent utterance cutoff never truncates speech, without altering SpeechSentence indices.
    const chunks = subChunksOverride ?? splitBrowserSpokenTextChunks(spokenText, 155);
    const activeChunkText = chunks[subChunkIndex] ?? spokenText;
    this.browserSubChunks = chunks;
    this.browserSubChunkIndex = subChunkIndex;

    const utterance = new SpeechSynthesisUtterance(activeChunkText);

    // Dialogue separation subtly adjusts tone/rate for quoted dialogue when enabled
    let effectivePitch = this.getSelectedPitchValue();
    let effectiveRate = this.rate;
    let voiceOverrideUri: string | undefined;

    if (this.dialogueSeparationEnabled && sentence.isDialogue) {
      if (
        this.dialogueVoiceURI &&
        this.dialogueVoiceURI !== 'auto' &&
        !isPersistentAudioVoiceId(this.dialogueVoiceURI)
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
    const chunkWeightRatio =
      spokenText.length > 0 ? Math.max(0.15, Math.min(1, activeChunkText.length / spokenText.length)) : 1;
    this.utteranceExpectedMs = Math.max(
      1800,
      Math.round(((sentence.baseDurationSec * chunkWeightRatio) / Math.max(0.5, effectiveRate)) * 1000)
    );
    if (typeof window !== 'undefined') {
      window.__oblivionActiveUtterance = utterance;
    }

    utterance.onstart = () => {
      if (playbackId !== this.activePlaybackId) return;
      this.utteranceStartedFired = true;
      this.utteranceStartedAt = Date.now();
      this.setChapterTransitionInFlight(false);
      FenrirMediaSession.endChapterTransition(true);
      this.emitState('playing');
    };

    utterance.onend = () => {
      if (playbackId !== this.activePlaybackId || this.status !== 'playing') return;
      if (subChunkIndex + 1 < chunks.length) {
        this.detachUtterance(utterance);
        this.speakWithBrowser(sentence, spokenText, playbackId, false, subChunkIndex + 1, chunks);
        return;
      }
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
            this.speakWithBrowser(sentence, spokenText, playbackId, false, subChunkIndex, chunks);
          }, this.scaleDelayByRate(260, 45));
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
    if (subChunkIndex === 0) {
      this.emitSentenceProgress(sentence, true);
    }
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
    const scaledDelayMs = this.scaleDelayByRate(35, 0);
    if (delayBeforeSpeak && subChunkIndex === 0 && !isHidden && scaledDelayMs > 0 && typeof window !== 'undefined') {
      this.speechDispatchTimer = window.setTimeout(() => {
        this.speechDispatchTimer = null;
        dispatchSpeak();
      }, scaledDelayMs);
    } else {
      dispatchSpeak();
    }
  }

  private speakCurrent(delayBeforeSpeak: boolean, preserveRetryCount = false): void {
    this.clearWakeCheckCallbacks();
    if (this.isPaused) return;
    const nextIdx = this.findNextNonEmptyIndex(this.currentIndex);
    if (nextIdx === -1) {
      this.clearSpeechTimers();
      this.clearActiveUtteranceRefs();
      this.activeSentenceRef = null;
      FenrirMediaSession.beginChapterTransition();
      this.callbacks.onChapterEnd?.();
      return;
    }

    this.currentIndex = nextIdx;
    if (!preserveRetryCount) {
      this.sentenceRetryCount = 0;
    }
    const sentence = this.sentences[nextIdx];
    const playbackId = `pb_${Date.now()}_${++this.playbackCounter}`;
    const epoch = this.playbackEpoch;
    this.activePlaybackId = playbackId;
    if (this.activeBookId) {
      touchBookActivity(this.activeBookId, { throttleMs: 10000 });
    }

    if (isPersistentAudioVoiceId(this.voiceURI)) {
      void this.speakWithAi(sentence, playbackId, epoch);
    } else {
      const spokenText = formatTextForSpeech(sentence.text, this.activeBookId);
      this.speakWithBrowser(sentence, spokenText, playbackId, delayBeforeSpeak);
    }
  }

  private getEffectiveBaseWpm(): number {
    return isPersistentAudioVoiceId(this.voiceURI) ? 150 : 165;
  }

  private rebuildTimingPrefixSums(): void {
    const n = this.sentences.length;
    const prefix = new Array<number>(n + 1);
    prefix[0] = 0;
    for (let i = 0; i < n; i++) {
      prefix[i + 1] = prefix[i] + (this.sentences[i]?.baseDurationSec ?? 0);
    }
    this.cumulativeBaseSec = prefix;
  }

  private computeSentencesVersionKey(
    sentences: SpeechSentence[],
    chapterKey: string | null
  ): string {
    const len = sentences.length;
    if (len === 0) return `${chapterKey ?? ''}|0`;
    const first = sentences[0];
    const mid = sentences[len >> 1];
    const last = sentences[len - 1];
    return `${chapterKey ?? ''}|${len}|${first.paragraphIndex}:${first.text.slice(0, 24)}|${mid.paragraphIndex}:${mid.text.slice(0, 24)}|${last.paragraphIndex}:${last.text.slice(0, 24)}`;
  }

  getSentencesIdentity(): {
    chapterKey: string | null;
    count: number;
    versionKey: string;
    versionSeq: number;
  } {
    return {
      chapterKey: this.sentencesChapterKey,
      count: this.sentences.length,
      versionKey: this.sentencesVersionKey,
      versionSeq: this.sentencesVersionSeq
    };
  }

  matchesSentencesIdentity(
    sentences: SpeechSentence[],
    chapterKey?: string | null,
    expectedVersionKey?: string | null
  ): boolean {
    if (this.sentences === sentences) {
      if (chapterKey !== undefined && chapterKey !== null && this.sentencesChapterKey !== null) {
        return this.sentencesChapterKey === chapterKey;
      }
      return true;
    }
    if (this.sentences.length !== sentences.length) {
      return false;
    }
    if (
      chapterKey !== undefined &&
      chapterKey !== null &&
      this.sentencesChapterKey !== null &&
      this.sentencesChapterKey !== chapterKey
    ) {
      return false;
    }
    const targetKey =
      expectedVersionKey ||
      this.computeSentencesVersionKey(sentences, chapterKey ?? this.sentencesChapterKey);
    return this.sentencesVersionKey !== '' && this.sentencesVersionKey === targetKey;
  }

  setChapterParagraphs(
    paragraphs: string[],
    restoreSentenceIndex?: number | null,
    fallbackParagraphIndex = 0,
    chapterKey?: string | null
  ): SpeechSentence[] {
    this.clearPausedResumeSnapshot();
    this.canonicalBatchesCache = null;
    this.clearPrefetchPipeline();
    const built = splitParagraphsIntoSentences(paragraphs, this.getEffectiveBaseWpm());
    this.sentences = built;
    this.sentencesChapterKey = chapterKey ?? null;
    this.sentencesVersionSeq++;
    this.sentencesVersionKey = this.computeSentencesVersionKey(built, this.sentencesChapterKey);
    this.rebuildTimingPrefixSums();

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

  restoreSentences(
    sentences: SpeechSentence[],
    currentSentenceIndex = 0,
    chapterKey?: string | null
  ): SpeechSentence[] {
    if (this.matchesSentencesIdentity(sentences, chapterKey)) {
      if (this.sentences.length === 0) {
        this.currentIndex = 0;
      } else {
        this.currentIndex = Math.max(
          0,
          Math.min(this.sentences.length - 1, Math.floor(currentSentenceIndex))
        );
      }
      return this.sentences;
    }

    this.clearPausedResumeSnapshot();
    this.canonicalBatchesCache = null;
    this.sentences = sentences.slice();
    this.sentencesChapterKey = chapterKey ?? null;
    this.sentencesVersionSeq++;
    this.sentencesVersionKey = this.computeSentencesVersionKey(
      this.sentences,
      this.sentencesChapterKey
    );
    this.rebuildTimingPrefixSums();
    if (this.sentences.length === 0) {
      this.currentIndex = 0;
      return this.sentences;
    }
    this.currentIndex = Math.max(
      0,
      Math.min(this.sentences.length - 1, Math.floor(currentSentenceIndex))
    );
    return this.sentences;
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

  getActiveAudioParagraphRange(): {
    startParagraphIndex: number;
    endParagraphIndex: number;
  } | null {
    if (
      this.activeAudioBatchStartParagraphIndex < 0 ||
      this.activeAudioBatchEndParagraphIndex < 0
    ) {
      return null;
    }
    return {
      startParagraphIndex: this.activeAudioBatchStartParagraphIndex,
      endParagraphIndex: this.activeAudioBatchEndParagraphIndex
    };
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

    if (this.cumulativeBaseSec.length !== totalSentences + 1) {
      this.rebuildTimingPrefixSums();
    }
    const totalBaseSec = this.cumulativeBaseSec[totalSentences] ?? 0;
    const elapsedBaseSec = this.cumulativeBaseSec[safeIdx] ?? 0;

    return {
      elapsedSec: Math.round(elapsedBaseSec / activeRate),
      totalSec: Math.max(1, Math.round(totalBaseSec / activeRate)),
      currentSentenceIndex: safeIdx,
      totalSentences
    };
  }

  private capturePausedResumeSnapshot(): boolean {
    if (
      !this.isPreview &&
      this.audioMode === 'speech' &&
      this.persistentAudio &&
      !this.isAudioAtOrNearEnd(this.persistentAudio) &&
      this.currentSpeechUrl &&
      this.currentSpeechCacheKey &&
      this.activeAudioSentence &&
      this.activeAudioBatchSlices.length > 0 &&
      isPersistentAudioVoiceId(this.voiceURI)
    ) {
      this.syncProgressFromActiveAudioTime(this.persistentAudio, false);
      const currentVoice = this.resolveEffectiveAiVoice(Boolean(this.activeAudioSentence.isDialogue));
      if (this.pausedResumeSnapshot && this.pausedResumeSnapshot.url !== this.currentSpeechUrl) {
        this.clearPausedResumeSnapshot();
      }
      this.pausedResumeSnapshot = {
        url: this.currentSpeechUrl,
        cacheKey: this.currentSpeechCacheKey,
        time: Number.isFinite(this.persistentAudio.currentTime)
          ? this.persistentAudio.currentTime
          : 0,
        batchStartIndex: this.activeAudioBatchSlices[0]?.sentence.index ?? this.activeAudioSentence.index,
        batchEndIndex: this.activeAudioBatchEndIndex,
        batchStartParagraphIndex: this.activeAudioBatchStartParagraphIndex,
        batchEndParagraphIndex: this.activeAudioBatchEndParagraphIndex,
        batchSlices: this.activeAudioBatchSlices.slice(),
        voiceName: currentVoice.voiceName,
        sentenceIndex: this.currentIndex
      };
      return true;
    }
    return false;
  }

  hasPausedResumeSnapshotFor(sentenceIndex?: number): boolean {
    const snap = this.pausedResumeSnapshot;
    const audio = this.persistentAudio;
    if (!snap || !audio || !isPersistentAudioVoiceId(this.voiceURI)) {
      return false;
    }
    if (audio.src !== snap.url || audio.readyState < 1 || this.isAudioAtOrNearEnd(audio)) {
      return false;
    }
    const targetIdx = typeof sentenceIndex === 'number' ? sentenceIndex : this.currentIndex;
    return targetIdx >= snap.batchStartIndex && targetIdx <= snap.batchEndIndex;
  }

  isEffectivelyPlaying(): boolean {
    if (this.status !== 'playing' || this.isPaused) return false;
    if (!isPersistentAudioVoiceId(this.voiceURI)) return true;
    const audio = this.persistentAudio;
    if (!audio) return false;
    if (!audio.paused && !audio.ended) {
      if (this.audioMode === 'speech' && this.isAudioAtOrNearEnd(audio)) {
        return false;
      }
      return true;
    }
    // Allow brief loading window while an active chapter transition, fetch, or src swap is genuinely in progress
    return (
      this.chapterTransitionInFlight ||
      this.activeAbortController !== null ||
      this.isInternalSrcSwap
    );
  }

  private attachResumePlayRecovery(
    audio: HTMLAudioElement,
    playPromise: Promise<void> | undefined | null,
    playbackId: string,
    epoch: number,
    swapToken?: number
  ): void {
    const finishSuccess = () => {
      if (swapToken !== undefined) {
        this.endInternalSrcSwap(swapToken);
      }
      if (epoch !== this.playbackEpoch || this.isPaused) {
        if (this.isPaused || this.status === 'stopped') {
          this.pausePersistentAudioToIdle(Boolean(this.pausedResumeSnapshot));
        }
        return;
      }
      if (playbackId === this.activePlaybackId && this.status === 'playing') {
        if (this.audioMode === 'speech') {
          this.applyAudioRate(audio, this.rate);
          this.setChapterTransitionInFlight(false);
          FenrirMediaSession.endChapterTransition(true);
        }
        this.enforceNavigatorPlayingState();
      }
    };

    if (!playPromise || typeof playPromise.then !== 'function') {
      finishSuccess();
      return;
    }

    void playPromise
      .then(finishSuccess)
      .catch(() => {
        if (swapToken !== undefined) {
          this.endInternalSrcSwap(swapToken);
        }
        if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
          return;
        }
        if (!audio.paused) {
          finishSuccess();
          return;
        }
        // First tap rejected (e.g. Bluetooth audio focus wake-up AbortError / NotAllowedError):
        // Automatically retry audio.play() once after 120ms without forcing a 2nd headset press.
        if (typeof window === 'undefined') {
          return;
        }
        window.setTimeout(() => {
          if (epoch !== this.playbackEpoch || this.isPaused || playbackId !== this.activePlaybackId) {
            return;
          }
          if (!audio.paused) {
            finishSuccess();
            return;
          }
          this.beginResumeGuard(600);
          const retryPromise = audio.play();
          if (retryPromise && typeof retryPromise.then === 'function') {
            void retryPromise
              .then(finishSuccess)
              .catch(() => {
                if (
                  epoch !== this.playbackEpoch ||
                  this.isPaused ||
                  playbackId !== this.activePlaybackId
                ) {
                  return;
                }
                if (!audio.paused) {
                  finishSuccess();
                  return;
                }
                // Automatic retry also failed: cleanly reload & play currentIndex from Cache API / TTS
                this.clearPausedResumeSnapshot();
                this.endResumeGuard();
                this.playbackEpoch++;
                const hadActiveSynth = this.cancelSpeechInternal(true);
                this.speakCurrent(hadActiveSynth);
              });
          } else {
            finishSuccess();
          }
        }, 120);
      });
  }

  private tryInstantResumeFromPausedSnapshot(
    targetSentenceIndex: number,
    epoch = this.playbackEpoch
  ): boolean {
    const snap = this.pausedResumeSnapshot;
    if (!snap) return false;
    if (!isPersistentAudioVoiceId(this.voiceURI)) {
      this.clearPausedResumeSnapshot();
      return false;
    }
    const audio = this.persistentAudio;
    if (
      !audio ||
      !audio.src ||
      audio.src !== snap.url ||
      audio.readyState < 1 ||
      this.isAudioAtOrNearEnd(audio)
    ) {
      this.clearPausedResumeSnapshot();
      return false;
    }
    if (
      targetSentenceIndex < snap.batchStartIndex ||
      targetSentenceIndex > snap.batchEndIndex
    ) {
      this.clearPausedResumeSnapshot();
      return false;
    }

    // Protect initial Bluetooth resume window (600ms) against delayed/ghost Android <audio> pause events
    this.beginResumeGuard(600);
    this.endInternalSrcSwap();
    this.expectedAudioPause = false;
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }

    // Bind currentSpeechUrl BEFORE clearing snapshot so the resumed Blob URL is retained while playing
    // and safely retired/revoked once playback advances past it.
    const playbackId = `pb_${Date.now()}_${++this.playbackCounter}`;
    this.activePlaybackId = playbackId;

    this.audioMode = 'speech';
    this.currentSpeechUrl = snap.url;
    this.currentSpeechCacheKey = snap.cacheKey;
    this.clearPausedResumeSnapshot();
    this.activeAudioPlaybackId = playbackId;
    this.activeAudioEpoch = epoch;
    this.activeAudioSentence =
      this.sentences[snap.batchStartIndex] ?? this.sentences[targetSentenceIndex] ?? null;
    this.activeAudioBatchEndIndex = snap.batchEndIndex;
    this.activeAudioBatchStartParagraphIndex = snap.batchStartParagraphIndex;
    this.activeAudioBatchEndParagraphIndex = snap.batchEndParagraphIndex;
    this.activeAudioBatchSlices = snap.batchSlices;

    try {
      audio.loop = false;
      audio.volume = this.computeEffectiveAudioVolume(snap.voiceName);
      this.applyAudioRate(audio, this.rate);
      if (targetSentenceIndex !== snap.sentenceIndex && Number.isFinite(audio.duration) && audio.duration > 0.5) {
        const targetSlice =
          snap.batchSlices.find((s) => s.sentence.index === targetSentenceIndex) ||
          snap.batchSlices.find((s) => s.sentence.index >= targetSentenceIndex);
        if (targetSlice) {
          audio.currentTime = Math.max(
            0,
            Math.min(audio.duration - 0.15, targetSlice.startFrac * audio.duration)
          );
        }
      } else if (
        Number.isFinite(snap.time) &&
        snap.time > 0.5 &&
        (audio.currentTime || 0) < 0.1
      ) {
        const maxTime =
          Number.isFinite(audio.duration) && audio.duration > 0.2
            ? audio.duration - 0.1
            : snap.time;
        audio.currentTime = Math.min(maxTime, snap.time);
      }
    } catch {
      // Ignore property restore issues
    }

    // Immediately sync MediaSession to 'playing' and call audio.play() SYNCHRONOUSLY (zero awaits)
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // Ignore
      }
    }
    const playPromise = audio.paused ? audio.play() : null;

    const activeSentence = this.sentences[targetSentenceIndex] ?? this.activeAudioSentence;
    this.emitState('playing');
    this.enforceNavigatorPlayingState();
    if (activeSentence) {
      this.emitSentenceProgress(activeSentence, true);
    }
    this.prefetchNextAiSegments(snap.batchEndIndex);

    this.attachResumePlayRecovery(audio, playPromise, playbackId, epoch);
    return true;
  }

  /**
   * Synchronous fast-path when pausedResumeSnapshot was cleared (e.g. after a seek or external reset)
   * but the canonical audio batch for targetSentenceIndex is already cached in memory.
   */
  private tryInstantResumeFromMemoryCache(
    targetSentenceIndex: number,
    epoch: number
  ): boolean {
    if (!isPersistentAudioVoiceId(this.voiceURI) || this.sentences.length === 0) {
      return false;
    }
    const nextIdx = this.findNextNonEmptyIndex(targetSentenceIndex);
    if (nextIdx === -1) return false;

    const { batch, initialSeekFraction } = this.getCanonicalAiBatchForSentence(nextIdx);
    const cachedUrl = this.getCachedAiAudioUrl(batch.cacheKey);
    if (!cachedUrl) return false;

    const audio = this.ensurePersistentAudio();
    if (!audio) return false;

    this.beginResumeGuard(600);
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }

    this.currentIndex = nextIdx;
    this.sentenceRetryCount = 0;
    const playbackId = `pb_${Date.now()}_${++this.playbackCounter}`;
    this.activePlaybackId = playbackId;

    const swapToken = this.swapPersistentAudioSource(
      audio,
      cachedUrl,
      {
        mode: 'speech',
        loop: false,
        playbackRate: this.rate,
        volume: this.computeEffectiveAudioVolume(batch.voiceName),
        playbackId,
        epoch,
        sentence: batch.sentences[0],
        cacheKey: batch.cacheKey,
        batchEndIndex: batch.endIndex,
        batchStartParagraphIndex: batch.startParagraphIndex,
        batchEndParagraphIndex: batch.endParagraphIndex,
        batchSlices: batch.slices
      },
      true
    );

    if (initialSeekFraction > 0.005) {
      this.applyInitialAudioSeekFraction(audio, initialSeekFraction, playbackId, epoch);
    }
    this.applyAudioRate(audio, this.rate);

    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // Ignore
      }
    }
    // Synchronous audio.play() immediately inside the Bluetooth play gesture
    const playPromise = audio.play();

    this.emitState('playing');
    this.enforceNavigatorPlayingState();
    const activeSentence = this.sentences[nextIdx] ?? batch.sentences[0];
    if (activeSentence) {
      this.emitSentenceProgress(activeSentence, true);
    }
    this.prefetchNextAiSegments(batch.endIndex);

    this.attachResumePlayRecovery(audio, playPromise, playbackId, epoch, swapToken);
    return true;
  }

  /**
   * Single-tap Bluetooth-safe resume flow:
   * 1. Calls audio.play() SYNCHRONOUSLY before any async/UI work on the preserved single <audio> element
   * 2. Guards against ghost Android Bluetooth onpause events via isResuming (600ms)
   * 3. Automatically retries audio.play() once after 120ms on rejection, then falls back to Cache API / TTS
   */
  resume(sentenceIndex?: number): void {
    this.finishPreview();
    this.endInternalSrcSwap();
    this.expectedAudioPause = false;
    this.isPaused = false;
    const epoch = ++this.playbackEpoch;
    this.lastPlayHandledAt = Date.now();
    this.clearWakeCheckCallbacks();
    if (typeof sentenceIndex === 'number' && !Number.isNaN(sentenceIndex)) {
      this.currentIndex = Math.max(
        0,
        Math.min(Math.max(0, this.sentences.length - 1), Math.floor(sentenceIndex))
      );
    }

    // Path 1: Resume directly on preserved paused <audio> with zero awaits / zero src reload
    if (this.tryInstantResumeFromPausedSnapshot(this.currentIndex, epoch)) {
      if (this.activeBookId) {
        touchBookActivity(this.activeBookId);
      }
      void this.snapshotAudioOutputs();
      return;
    }

    // Path 2: Resume directly from in-memory Blob URL cache synchronously on the single <audio>
    this.clearPausedResumeSnapshot();
    if (this.tryInstantResumeFromMemoryCache(this.currentIndex, epoch)) {
      if (this.activeBookId) {
        touchBookActivity(this.activeBookId);
      }
      void this.snapshotAudioOutputs();
      return;
    }

    // Path 3: Audio needs Cache API or network load — unlock single <audio> synchronously with dither bridge
    this.beginResumeGuard(600);
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // Ignore
      }
    }
    this.primePlayback();
    if (this.activeBookId) {
      touchBookActivity(this.activeBookId);
    }
    void this.snapshotAudioOutputs();
    const hadActiveSynth = this.cancelSpeechInternal(true);
    this.speakCurrent(hadActiveSynth);
  }

  playFromSentence(sentenceIndex?: number): void {
    this.resume(sentenceIndex);
  }

  playFromParagraph(paragraphIndex: number): void {
    const targetSentenceIdx = this.getSentenceIndexForParagraph(paragraphIndex);
    this.playFromSentence(targetSentenceIdx);
  }

  // Backward-compatible play(paragraphs?, startParagraphIndex?)
  play(paragraphs?: string[], startParagraphIndex?: number): void {
    this.finishPreview();
    this.isPaused = false;
    const epoch = ++this.playbackEpoch;
    this.lastPlayHandledAt = Date.now();
    this.clearWakeCheckCallbacks();
    if (paragraphs !== undefined) {
      this.clearPausedResumeSnapshot();
      this.canonicalBatchesCache = null;
      this.setChapterParagraphs(paragraphs, null, startParagraphIndex ?? 0);
    } else if (typeof startParagraphIndex === 'number' && !Number.isNaN(startParagraphIndex)) {
      this.currentIndex = this.getSentenceIndexForParagraph(startParagraphIndex);
    }

    if (paragraphs === undefined && this.tryInstantResumeFromPausedSnapshot(this.currentIndex, epoch)) {
      if (this.activeBookId) {
        touchBookActivity(this.activeBookId);
      }
      void this.snapshotAudioOutputs();
      return;
    }

    this.clearPausedResumeSnapshot();
    if (paragraphs === undefined && this.tryInstantResumeFromMemoryCache(this.currentIndex, epoch)) {
      if (this.activeBookId) {
        touchBookActivity(this.activeBookId);
      }
      void this.snapshotAudioOutputs();
      return;
    }

    this.beginResumeGuard(650);
    if (this.activeBookId) {
      touchBookActivity(this.activeBookId);
    }
    void this.snapshotAudioOutputs();
    this.primePlayback();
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

    if (this.status === 'playing' && !this.isPaused) {
      this.playbackEpoch++;
      const hadActiveSynth = this.cancelSpeechInternal(true, true);
      this.speakCurrent(hadActiveSynth);
    } else {
      this.clearPrefetchPipeline();
      if (target) {
        this.emitSentenceProgress(target, true);
      }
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
    if (
      this.isPaused &&
      this.status === 'paused' &&
      !this.isEffectivelyPlaying()
    ) {
      // Already paused: keep preserved <audio> + MediaSession 'paused' untouched
      FenrirMediaSession.setPlaybackState('paused');
      return;
    }
    const now = Date.now();
    this.lastPauseHandledAt = now;
    this.speechPausedDetectedAt = 0;
    this.endResumeGuard();

    if (this.persistentAudio && this.audioMode === 'speech') {
      this.syncProgressFromActiveAudioTime(this.persistentAudio, true);
      if (this.isAudioAtOrNearEnd(this.persistentAudio)) {
        const searchFrom =
          (this.activeAudioBatchEndIndex >= this.currentIndex
            ? this.activeAudioBatchEndIndex
            : this.currentIndex) + 1;
        const nextIdx = this.findNextNonEmptyIndex(searchFrom);
        if (nextIdx !== -1) {
          this.currentIndex = nextIdx;
          const nextSentence = this.sentences[nextIdx];
          if (nextSentence) {
            this.emitSentenceProgress(nextSentence, true);
          }
        }
      }
    }

    // Preserve active speech audio blob & exact timestamp on the single persistent <audio>
    // so headset Play resumes directly in 1 tap without recreating <audio> or clearing src
    const preservePausedBlob = this.capturePausedResumeSnapshot();

    // Synchronously invalidate all in-flight fetches, retries, and wake checks
    this.setChapterTransitionInFlight(false);
    this.isPaused = true;
    this.playbackEpoch++;
    this.clearWakeCheckCallbacks();
    this.resolveWakeConfirmChime();

    if (this.isPreview) {
      this.stopPreview();
      return;
    }

    this.cancelSpeechInternal(false, true, preservePausedBlob);
    FenrirMediaSession.endChapterTransition(false, 'paused');

    if (this.status === 'paused') {
      FenrirMediaSession.setPlaybackState('paused');
      this.syncMediaSessionPosition();
    } else {
      this.emitState('paused');
    }
  }

  stop(): void {
    this.setChapterTransitionInFlight(false);
    this.endResumeGuard();
    this.clearPausedResumeSnapshot();
    this.isPaused = true;
    this.playbackEpoch++;
    this.lastPauseHandledAt = Date.now();
    this.clearWakeCheckCallbacks();
    this.resolveWakeConfirmChime();
    this.finishPreview();
    this.cancelSpeechInternal(false, true, false);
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

    const spokenText = formatTextForSpeech(trimmed, bookId ?? this.activeBookId);
    if (!spokenText) {
      onEnd?.();
      return;
    }

    this.finishPreview();
    this.isPreview = true;
    this.previewOnEnd = onEnd || null;

    const playbackId = `prev_${Date.now()}_${++this.playbackCounter}`;
    this.activePlaybackId = playbackId;

    if (isPersistentAudioVoiceId(this.voiceURI)) {
      const voiceName = isFreeCloudVoiceId(this.voiceURI)
        ? FREE_CLOUD_VOICE_ID
        : (AI_TURKISH_VOICES.find((v) => v.id === this.voiceURI) || AI_TURKISH_VOICES[0])
            .voiceName;
      const controller = new AbortController();
      this.activeAbortController = controller;

      void (async () => {
        try {
          const audio = this.ensurePersistentAudio();
          if (!audio) {
            throw new Error('Ses oynatıcısı başlatılamadı.');
          }
          const previewBatch: AiSpeechBatch = {
            startIndex: 0,
            endIndex: 0,
            startParagraphIndex: 0,
            endParagraphIndex: 0,
            voiceName,
            spokenText,
            cacheKey: this.buildAiCacheKey(spokenText, voiceName),
            sentences: [],
            slices: []
          };
          const objectUrl = await this.fetchAiAudioUrlWithRetry(
            previewBatch,
            controller.signal,
            AI_FETCH_MAX_RETRIES,
            AI_FETCH_TIMEOUT_MS
          );
          if (playbackId !== this.activePlaybackId || !this.isPreview) return;
          this.swapPersistentAudioSource(audio, objectUrl, {
            mode: 'preview',
            loop: false,
            playbackRate: this.rate,
            volume: this.computeEffectiveAudioVolume(voiceName),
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

    const previewDelayMs = this.scaleDelayByRate(35, 0);
    if (hadActiveSynth && previewDelayMs > 0 && typeof window !== 'undefined') {
      this.speechDispatchTimer = window.setTimeout(() => {
        this.speechDispatchTimer = null;
        runPreview();
      }, previewDelayMs);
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
    if (isPersistentAudioVoiceId(this.voiceURI)) {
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
    this.clearPausedResumeSnapshot();
    this.canonicalBatchesCache = null;
    try {
      if (this.voiceURI) localStorage.setItem(VOICE_STORAGE_KEY, this.voiceURI);
      else localStorage.removeItem(VOICE_STORAGE_KEY);
    } catch {
      // Ignore
    }
    this.clearPrefetchPipeline();
    if (this.status === 'playing' && !this.isPaused) {
      this.playbackEpoch++;
      const hadActiveSynth = this.cancelSpeechInternal(isPersistentAudioVoiceId(this.voiceURI), true);
      this.speakCurrent(hadActiveSynth);
    }
    return this.voiceURI;
  }

  setPitchProfile(profileId: PitchProfileId): PitchProfileId {
    if (!PITCH_PROFILES.some((p) => p.id === profileId)) {
      return this.pitchProfile;
    }
    this.pitchProfile = profileId;
    this.clearPausedResumeSnapshot();
    this.canonicalBatchesCache = null;
    try {
      localStorage.setItem(PITCH_STORAGE_KEY, profileId);
    } catch {
      // Ignore
    }
    this.clearPrefetchPipeline();
    if (this.status === 'playing' && !this.isPaused) {
      this.playbackEpoch++;
      const hadActiveSynth = this.cancelSpeechInternal(isPersistentAudioVoiceId(this.voiceURI), true);
      this.speakCurrent(hadActiveSynth);
    }
    return this.pitchProfile;
  }

  setDialogueSeparationEnabled(enabled: boolean): boolean {
    this.dialogueSeparationEnabled = Boolean(enabled);
    this.clearPausedResumeSnapshot();
    this.canonicalBatchesCache = null;
    try {
      localStorage.setItem(DIALOGUE_SEP_KEY, this.dialogueSeparationEnabled ? 'true' : 'false');
    } catch {
      // Ignore
    }
    this.clearPrefetchPipeline();
    if (this.status === 'playing' && !this.isPaused) {
      this.playbackEpoch++;
      const hadActiveSynth = this.cancelSpeechInternal(isPersistentAudioVoiceId(this.voiceURI), true);
      this.speakCurrent(hadActiveSynth);
    }
    return this.dialogueSeparationEnabled;
  }

  setDialogueVoiceURI(voiceURI: string): string {
    this.dialogueVoiceURI = voiceURI || 'auto';
    this.clearPausedResumeSnapshot();
    this.canonicalBatchesCache = null;
    try {
      localStorage.setItem(DIALOGUE_VOICE_KEY, this.dialogueVoiceURI);
    } catch {
      // Ignore
    }
    this.clearPrefetchPipeline();
    if (this.status === 'playing' && !this.isPaused && this.dialogueSeparationEnabled) {
      this.playbackEpoch++;
      const hadActiveSynth = this.cancelSpeechInternal(isPersistentAudioVoiceId(this.voiceURI), true);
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
