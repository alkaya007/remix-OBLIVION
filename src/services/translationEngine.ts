import type { Book, BookTermRule, ChapterContent, ChapterMeta, TranslationStyleId } from '../types';
import { apiFetch } from '../utils/apiAuth';
import { sanitizeChapterHtml } from '../utils/htmlSanitizer';
import { recordApiTelemetry } from './apiTelemetry';
import {
  buildGlossaryPromptBlock,
  extractGlossaryFromChapter,
  getBookGlossary,
  upsertGlossaryEntries
} from './autoGlossary';
import { buildAndDownloadBookEpub } from './backgroundScraper';
import * as FenrirDB from './db';
import {
  getEarliestCooldownWaitMs,
  getLocalKeyPoolSnapshot,
  getOrderedReadyLocalKeyEntries,
  getTotalConfiguredLocalKeyCount,
  hasConfiguredLocalKeys,
  markLocalKeyActive,
  markLocalKeyCooldown,
  markLocalKeyDailyExhausted,
  markLocalKeyInvalid,
  subscribeLocalKeysReady,
  type OrderedLocalKeyEntry
} from './localKeyPool';
import {
  countPlainWordsFromHtml,
  evaluateTranslationQuality,
  extractPlainLengthFromHtml
} from './translationQuality';
import { DEFAULT_TRANSLATION_STYLE } from './translationStyles';

export type TranslationScope = 'all' | 'next10';
export type TranslationJobStatus = 'idle' | 'translating' | 'paused' | 'completed';
export type TranslationPauseReason = 'manual' | 'offline' | 'rate_limit' | 'error';

export interface TranslationJob {
  bookId: string;
  bookTitle: string;
  status: TranslationJobStatus;
  pauseReason?: TranslationPauseReason;
  scope: TranslationScope;
  done: number;
  total: number;
  sessionDone: number;
  sessionTotal: number;
  currentChapterIndex: number;
  currentChapterTitle: string;
  currentChunkIndex: number;
  totalChunks: number;
  usedModel: string | null;
  activeKeyLabel: string | null;
  cooldownRemainingSec: number;
  statusDetail: string | null;
  errorMessage: string | null;
  errorDetail: string | null;
  errorCode: string | null;
  queuedBookIds: string[];
  startedAt: number;
  updatedAt: number;
}

export interface BookTranslatedEvent {
  bookId: string;
  chapterIndex?: number;
  completed?: boolean;
  epubDownloadedFilename?: string;
  epubBlockedReason?: string;
}

export interface StartTranslationOptions {
  scope?: TranslationScope;
  startFromChapterIndex?: number;
  targetIndices?: number[];
  autoDownloadTranslatedEpub?: boolean;
  model?: string;
}

export interface SingleChapterRetranslateProgress {
  chunkIndex: number;
  totalChunks: number;
  statusText: string;
}

export interface RetranslateSingleChapterOptions {
  signal?: AbortSignal;
  style?: TranslationStyleId;
  model?: string;
  onProgress?: (progress: SingleChapterRetranslateProgress) => void;
}

export interface BrokenTranslationIssue {
  index: number;
  title: string;
  reason: string;
}

export interface BrokenTranslationScanResult {
  scannedCount: number;
  faultyCount: number;
  faultyIndices: number[];
  issues: BrokenTranslationIssue[];
}

export interface ApiModelDiagnostic {
  model: string;
  status: number | string;
  message: string;
}

export interface ApiConnectionTestResult {
  ok: boolean;
  workingModel?: string | null;
  model?: string;
  latencyMs?: number;
  keyLabel?: string;
  availableModels?: string[];
  diagnostics?: ApiModelDiagnostic[];
  code?: string;
  error?: string;
  detail?: string;
}

interface QueuedTranslationRequest {
  bookId: string;
  style?: TranslationStyleId;
  scope: TranslationScope;
  startFromChapterIndex?: number;
  targetIndices?: number[];
  autoDownloadTranslatedEpub?: boolean;
  model?: string;
}

interface ChunkApiSuccess {
  translatedText: string;
  translatedTitle: string | null;
  usedModel: string;
  latencyMs?: number;
}

interface ChunkApiErrorBody {
  code?: string;
  error?: string;
  detail?: string;
  retryAfterSec?: number;
  isDailyQuota?: boolean;
}

class ChunkRequestError extends Error {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly detail: string;
  public readonly retryAfterSec?: number;
  public readonly isDailyQuota?: boolean;

  constructor(params: {
    code: string;
    httpStatus: number;
    message: string;
    detail: string;
    retryAfterSec?: number;
    isDailyQuota?: boolean;
  }) {
    super(params.message);
    this.name = 'ChunkRequestError';
    this.code = params.code;
    this.httpStatus = params.httpStatus;
    this.detail = params.detail;
    this.retryAfterSec = params.retryAfterSec;
    this.isDailyQuota = params.isDailyQuota;
  }
}

class UserAbortError extends Error {
  constructor() {
    super('Çeviri kullanıcı tarafından durduruldu.');
    this.name = 'UserAbortError';
  }
}

const CHUNK_TARGET_MIN_CHARS = 5500;
const CHUNK_TARGET_MAX_CHARS = 6500;
const CHUNK_HARD_LIMIT_CHARS = 7400;
const INTER_CHUNK_DELAY_MS = 2000;
const MAX_GLOSSARY_TERMS_PER_CHUNK = 20;
const CLIENT_FETCH_TIMEOUT_MS = 65_000;
const MAX_CONSECUTIVE_429_PER_CHUNK = 4;
const TRANSIENT_RETRY_DELAYS_MS = [2000, 5000] as const;
const OVERLOADED_RETRY_DELAYS_SEC = [10, 20, 30, 45] as const;

const SELECTED_MODEL_STORAGE_KEY = 'oblivion_translation_selected_model_v2';
const AVAILABLE_MODELS_STORAGE_KEY = 'oblivion_translation_available_models_v2';
const VALID_CLIENT_MODEL_RE = /^(gemini|gemma)-[a-z0-9.-]+$/;

let currentJob: TranslationJob | null = null;
let activeAbortController: AbortController | null = null;
let isRunnerActive = false;
let isSingleChapterRetranslating = false;
let pendingQueue: QueuedTranslationRequest[] = [];
let lastPausedRequest: QueuedTranslationRequest | null = null;
let lastWorkingModel: string | null = null;
let onlineListenerBound = false;
let keyReadyListenerBound = false;

export function getSelectedTranslationModel(): string {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = (window.localStorage.getItem(SELECTED_MODEL_STORAGE_KEY) || '').trim().toLowerCase();
    if (!raw || raw === 'auto') return 'auto';
    if (VALID_CLIENT_MODEL_RE.test(raw)) return raw;
  } catch {
    // Ignore storage read failures
  }
  return 'auto';
}

export function setSelectedTranslationModel(model: string): void {
  const normalized = String(model || 'auto').trim().toLowerCase();
  const valueToSave =
    normalized === 'auto' || !VALID_CLIENT_MODEL_RE.test(normalized) ? 'auto' : normalized;
  lastWorkingModel = null;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SELECTED_MODEL_STORAGE_KEY, valueToSave);
    } catch {
      // Ignore storage write failures
    }
  }
}

export function getCachedAvailableTranslationModels(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(AVAILABLE_MODELS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim().toLowerCase())
          .filter((item) => VALID_CLIENT_MODEL_RE.test(item))
      )
    );
  } catch {
    return [];
  }
}

export function setCachedAvailableTranslationModels(models: string[]): void {
  if (typeof window === 'undefined' || !Array.isArray(models)) return;
  const cleaned = Array.from(
    new Set(
      models
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => VALID_CLIENT_MODEL_RE.test(item))
    )
  );
  try {
    window.localStorage.setItem(AVAILABLE_MODELS_STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    // Ignore storage write failures
  }
}

const jobListeners = new Set<() => void>();
const bookTranslatedListeners = new Set<(event: BookTranslatedEvent) => void>();

function emitJobChange(): void {
  jobListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  });
}

function emitBookTranslated(event: BookTranslatedEvent): void {
  bookTranslatedListeners.forEach((fn) => {
    try {
      fn(event);
    } catch {
      // Ignore subscriber errors
    }
  });
}

function setCurrentJob(next: TranslationJob | null): void {
  currentJob = next ? { ...next, updatedAt: Date.now() } : null;
  emitJobChange();
}

function patchCurrentJob(patch: Partial<TranslationJob>): void {
  if (!currentJob) return;
  currentJob = {
    ...currentJob,
    ...patch,
    queuedBookIds: pendingQueue.map((q) => q.bookId),
    updatedAt: Date.now()
  };
  emitJobChange();
}

export function getTranslationJobSnapshot(): TranslationJob | null {
  return currentJob;
}

export function subscribeTranslationJob(listener: () => void): () => void {
  jobListeners.add(listener);
  return () => {
    jobListeners.delete(listener);
  };
}

export function subscribeBookTranslated(listener: (event: BookTranslatedEvent) => void): () => void {
  bookTranslatedListeners.add(listener);
  return () => {
    bookTranslatedListeners.delete(listener);
  };
}

function ensureGlobalListeners(): void {
  if (!onlineListenerBound && typeof window !== 'undefined') {
    onlineListenerBound = true;
    window.addEventListener('online', () => {
      if (currentJob && currentJob.status === 'paused' && currentJob.pauseReason === 'offline') {
        resumeBookTranslation(currentJob.bookId);
      }
    });
  }
  if (!keyReadyListenerBound) {
    keyReadyListenerBound = true;
    subscribeLocalKeysReady(() => {
      if (
        currentJob &&
        currentJob.status === 'paused' &&
        (currentJob.pauseReason === 'rate_limit' || currentJob.errorCode === 'INVALID_KEY' || currentJob.errorCode === 'NO_API_KEY')
      ) {
        resumeBookTranslation(currentJob.bookId);
      }
    });
  }
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal.aborted) return Promise.reject(new UserAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new UserAbortError());
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitWithLiveCountdown(
  seconds: number,
  reasonPrefix: string,
  signal: AbortSignal,
  options?: {
    suppressJobPatch?: boolean;
    onStatusUpdate?: (statusText: string) => void;
  }
): Promise<void> {
  const totalSec = Math.max(1, Math.ceil(seconds));
  for (let remaining = totalSec; remaining > 0; remaining--) {
    if (signal.aborted) throw new UserAbortError();
    const detail = `${reasonPrefix}: ${remaining} sn...`;
    if (options?.suppressJobPatch) {
      options.onStatusUpdate?.(detail);
    } else {
      patchCurrentJob({
        cooldownRemainingSec: remaining,
        statusDetail: detail
      });
    }
    await sleepAbortable(1000, signal);
  }
  if (!options?.suppressJobPatch) {
    patchCurrentJob({
      cooldownRemainingSec: 0
    });
  }
}

// --- HTML <-> Paragraph Chunking Helpers ---

interface ExtractedChapterParagraphs {
  paragraphs: string[];
  imagePlaceholders: Map<string, string>;
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SCENE_DIVIDER_RE = /^[*=\-~_•·.─━═—–\s]{3,}$/;
const IMAGE_TOKEN_ONLY_RE = /^(?:\[\[IMG_\d+\]\]\s*)+$/;
const TURKISH_STOPWORDS = new Set([
  've',
  'bir',
  'bu',
  'da',
  'de',
  'ile',
  'için',
  'ama',
  'gibi',
  'çok',
  'daha',
  'olan',
  'olarak',
  'değil',
  'var',
  'yok',
  'dedi',
  'diye',
  'sonra',
  'önce',
  'kendi',
  'benim',
  'onun',
  'şey',
  'kadar',
  'bile',
  'şimdi',
  'ancak',
  'fakat',
  'ise',
  'ki',
  'mi',
  'mı',
  'mu',
  'mü',
  'bana',
  'sana',
  'ona',
  'beni',
  'seni',
  'onu',
  'çünkü',
  'eğer',
  'artık',
  'yine',
  'hep',
  'hiç',
  'nasıl',
  'neden',
  'burada',
  'orada',
  'zaman'
]);
const ENGLISH_STOPWORDS = new Set([
  'the',
  'and',
  'that',
  'with',
  'from',
  'this',
  'have',
  'were',
  'they',
  'their',
  'what',
  'when',
  'where',
  'would',
  'could',
  'should',
  'there',
  'about',
  'into',
  'through',
  'was',
  'had',
  'his',
  'her',
  'she',
  'you',
  'your',
  'are',
  'not',
  'but',
  'for',
  'out',
  'all',
  'one',
  'him',
  'them',
  'then',
  'said',
  'been',
  'which'
]);

function normalizeParagraphLine(raw: string): string {
  const cleaned = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (SCENE_DIVIDER_RE.test(cleaned) && !/[\p{L}\p{N}]/u.test(cleaned)) {
    return '***';
  }
  return cleaned;
}

function isNonTranslatableText(text: string): boolean {
  const stripped = (text || '')
    .replace(/\[\[IMG_\d+\]\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return true;
  if (IMAGE_TOKEN_ONLY_RE.test(text.trim())) return true;
  if (SCENE_DIVIDER_RE.test(stripped) && !/[\p{L}\p{N}]/u.test(stripped)) return true;
  // Pure punctuation, symbols, or digits with zero letters
  return !/\p{L}/u.test(stripped);
}

function isAlreadyTurkishText(text: string, isTitle = false): boolean {
  const stripped = (text || '')
    .replace(/\[\[IMG_\d+\]\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped || isNonTranslatableText(stripped)) return false;

  const letters = stripped.match(/\p{L}/gu) || [];
  const letterCount = letters.length;
  if (letterCount === 0) return false;

  const trChars = (stripped.match(/[çğıöşüÇĞİÖŞÜ]/g) || []).length;
  const words = stripped
    .toLocaleLowerCase('tr-TR')
    .split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 2);

  let trHits = 0;
  let enHits = 0;
  for (const w of words) {
    if (TURKISH_STOPWORDS.has(w)) trHits++;
    if (ENGLISH_STOPWORDS.has(w)) enHits++;
  }

  if (isTitle) {
    if (enHits > 0) return false;
    if (/^(?:bölüm|kısım|prolog|önsöz|epilog)\b/i.test(stripped) && (trChars >= 1 || words.length <= 5)) {
      return true;
    }
    return trChars >= 2 && trHits >= 1;
  }

  if (letterCount < 25) {
    return trChars >= 2 && enHits === 0 && trHits >= 1;
  }

  const trCharRatio = trChars / letterCount;
  if (trChars >= 4 && trCharRatio >= 0.035 && enHits <= Math.max(1, Math.floor(trHits * 0.35))) {
    return true;
  }
  if (words.length >= 12 && trHits >= 4 && trHits >= enHits * 3 && trChars >= 2) {
    return true;
  }
  if (words.length >= 10 && trHits >= 4 && enHits === 0) {
    return true;
  }
  return false;
}

function peelNonTranslatableEdges(chunk: string): {
  leading: string[];
  core: string;
  trailing: string[];
} {
  const blocks = chunk
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  let start = 0;
  while (start < blocks.length && isNonTranslatableText(blocks[start])) {
    start++;
  }
  let end = blocks.length;
  while (end > start && isNonTranslatableText(blocks[end - 1])) {
    end--;
  }

  return {
    leading: blocks.slice(0, start),
    core: blocks.slice(start, end).join('\n\n'),
    trailing: blocks.slice(end)
  };
}

function extractParagraphsFromHtml(html: string): ExtractedChapterParagraphs {
  const imagePlaceholders = new Map<string, string>();
  const raw = (html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .trim();
  if (!raw) {
    return { paragraphs: [], imagePlaceholders };
  }

  let imgCounter = 0;
  const withPlaceholders = raw.replace(/<img\b[^>]*>/gi, (match) => {
    const token = `[[IMG_${imgCounter++}]]`;
    imagePlaceholders.set(token, match);
    return `\n${token}\n`;
  });

  if (typeof DOMParser !== 'undefined' && /<[a-z][\s\S]*>/i.test(withPlaceholders)) {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(`<div>${withPlaceholders}</div>`, 'text/html');
      const root = doc.body.firstElementChild;
      if (root) {
        const blocks: string[] = [];
        const walk = (el: Element) => {
          if (/^HR$/i.test(el.tagName)) {
            blocks.push('***');
            return;
          }
          const children = Array.from(el.children);
          const hasBlockChild = children.some((c) =>
            /^(P|DIV|BLOCKQUOTE|H[1-6]|LI|SECTION|ARTICLE|PRE|HR)$/i.test(c.tagName)
          );
          if (!hasBlockChild) {
            const clone = el.cloneNode(true) as Element;
            clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
            const text = (clone.textContent || '')
              .replace(/\r\n?/g, '\n')
              .split('\n')
              .map((line) => normalizeParagraphLine(line))
              .filter(Boolean)
              .join('\n');
            if (text) blocks.push(text);
            return;
          }

          for (const node of Array.from(el.childNodes)) {
            if (node.nodeType === Node.TEXT_NODE) {
              const t = normalizeParagraphLine(node.textContent || '');
              if (t) blocks.push(t);
            } else if (node.nodeType === Node.ELEMENT_NODE) {
              walk(node as Element);
            }
          }
        };
        walk(root);
        if (blocks.length > 0) {
          return { paragraphs: blocks, imagePlaceholders };
        }
      }
    } catch {
      // Fall back to plain splitting below
    }
  }

  const plain = withPlaceholders
    .replace(/<\/(?:p|div|h[1-6]|blockquote|li)>/gi, '\n\n')
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n***\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\r\n?/g, '\n');

  const paragraphs = plain
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split('\n')
        .map((line) => normalizeParagraphLine(line))
        .filter(Boolean)
        .join('\n')
    )
    .filter(Boolean);

  return { paragraphs, imagePlaceholders };
}

function splitLongParagraph(paragraph: string, maxChars: number): string[] {
  if (paragraph.length <= maxChars) return [paragraph];
  const parts: string[] = [];
  let remaining = paragraph.trim();

  while (remaining.length > maxChars) {
    let splitAt = -1;
    const windowText = remaining.slice(0, maxChars);

    // Prefer newline, then sentence end, then comma/space
    const nlIdx = windowText.lastIndexOf('\n');
    if (nlIdx >= Math.floor(maxChars * 0.45)) {
      splitAt = nlIdx + 1;
    } else {
      const sentenceMatches = [...windowText.matchAll(/[.!?…]["”’')]*\s+/g)];
      if (sentenceMatches.length > 0) {
        const lastMatch = sentenceMatches[sentenceMatches.length - 1];
        if (typeof lastMatch.index === 'number' && lastMatch.index >= Math.floor(maxChars * 0.35)) {
          splitAt = lastMatch.index + lastMatch[0].length;
        }
      }
    }

    if (splitAt === -1) {
      const spaceIdx = windowText.lastIndexOf(' ');
      splitAt = spaceIdx > Math.floor(maxChars * 0.3) ? spaceIdx + 1 : maxChars;
    }

    const head = remaining.slice(0, splitAt).trim();
    if (head) parts.push(head);
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) parts.push(remaining);
  return parts;
}

function buildSmartChunks(paragraphs: string[]): string[] {
  const normalizedUnits: string[] = [];
  for (const para of paragraphs) {
    if (para.length > CHUNK_TARGET_MAX_CHARS) {
      normalizedUnits.push(...splitLongParagraph(para, CHUNK_TARGET_MAX_CHARS - 200));
    } else {
      normalizedUnits.push(para);
    }
  }

  const chunks: string[] = [];
  let currentParts: string[] = [];
  let currentLen = 0;

  const flush = () => {
    if (currentParts.length > 0) {
      chunks.push(currentParts.join('\n\n'));
      currentParts = [];
      currentLen = 0;
    }
  };

  for (const unit of normalizedUnits) {
    const separatorLen = currentParts.length > 0 ? 2 : 0;
    const projectedLen = currentLen + separatorLen + unit.length;

    if (projectedLen > CHUNK_TARGET_MAX_CHARS && currentParts.length > 0) {
      flush();
    }

    currentParts.push(unit);
    currentLen += (currentParts.length > 1 ? 2 : 0) + unit.length;

    // Flush neatly once chunk enters the optimal 5500–6500 char RPD-saving sweet spot
    if (currentLen >= CHUNK_TARGET_MIN_CHARS) {
      flush();
    }
  }

  flush();
  return chunks.filter((c) => c.trim().length > 0);
}

function splitChunkInHalf(chunk: string): [string, string] | null {
  const trimmed = chunk.trim();
  if (trimmed.length < 360) return null;

  const paragraphs = trimmed.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  if (paragraphs.length >= 2) {
    const midTarget = trimmed.length / 2;
    let bestIdx = 1;
    let bestDist = Infinity;
    let accLen = 0;
    for (let i = 0; i < paragraphs.length - 1; i++) {
      accLen += paragraphs[i].length + 2;
      const dist = Math.abs(accLen - midTarget);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i + 1;
      }
    }
    const left = paragraphs.slice(0, bestIdx).join('\n\n').trim();
    const right = paragraphs.slice(bestIdx).join('\n\n').trim();
    if (left && right) return [left, right];
  }

  const halfLen = Math.floor(trimmed.length / 2);
  const sentenceMatches = [...trimmed.matchAll(/[.!?…]["”’')]*\s+/g)];
  let splitIdx = -1;
  let bestDist = Infinity;
  for (const m of sentenceMatches) {
    if (typeof m.index !== 'number') continue;
    const endPos = m.index + m[0].length;
    if (endPos < 80 || endPos > trimmed.length - 80) continue;
    const dist = Math.abs(endPos - halfLen);
    if (dist < bestDist) {
      bestDist = dist;
      splitIdx = endPos;
    }
  }
  if (splitIdx === -1) {
    const spaceIdx = trimmed.indexOf(' ', halfLen);
    splitIdx = spaceIdx > 0 && spaceIdx < trimmed.length - 20 ? spaceIdx + 1 : halfLen;
  }

  const left = trimmed.slice(0, splitIdx).trim();
  const right = trimmed.slice(splitIdx).trim();
  if (!left || !right) return null;
  return [left, right];
}

function renderTranslatedTextToSafeHtml(
  translatedChunks: string[],
  imagePlaceholders: Map<string, string>
): string {
  const joined = translatedChunks
    .map((c) => c.trim())
    .filter(Boolean)
    .join('\n\n')
    .replace(/\r\n?/g, '\n');

  const blocks = joined
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const htmlParts: string[] = [];
  for (const block of blocks) {
    const escaped = escapeHtmlText(block).replace(/\n/g, '<br/>');
    const restored = escaped.replace(/\[\[IMG_(\d+)\]\]/g, (token) => {
      return imagePlaceholders.get(token) || '';
    });
    if (/^<img\b[^>]*>$/i.test(restored.trim())) {
      htmlParts.push(`<p>${restored.trim()}</p>`);
    } else if (restored.trim()) {
      htmlParts.push(`<p>${restored}</p>`);
    }
  }

  // Re-append any image tag that Gemini accidentally omitted so illustrations are never lost
  imagePlaceholders.forEach((imgTag, token) => {
    const alreadyPresent = htmlParts.some((part) => part.includes(imgTag));
    if (!alreadyPresent && token) {
      htmlParts.push(`<p>${imgTag}</p>`);
    }
  });

  return sanitizeChapterHtml(htmlParts.join('\n'));
}

function serializeGlossaryForApi(
  rules?: BookTermRule[]
): Array<{ find: string; replaceWith: string }> {
  if (!Array.isArray(rules) || rules.length === 0) return [];
  const seen = new Set<string>();
  const cleaned: Array<{ find: string; replaceWith: string }> = [];
  for (const r of rules) {
    if (!r) continue;
    const find = (r.find || '').replace(/[\r\n=]+/g, ' ').replace(/\s+/g, ' ').trim();
    const replaceWith = (r.replaceWith || '').replace(/[\r\n=]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!find || !replaceWith) continue;
    const key = find.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push({ find, replaceWith });
  }
  return cleaned;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function filterRelevantGlossaryForChunk(
  allRules: Array<{ find: string; replaceWith: string }>,
  text: string,
  title?: string
): Array<{ find: string; replaceWith: string }> {
  if (!Array.isArray(allRules) || allRules.length === 0) return [];
  const rawHaystack = `${title || ''}\n${text || ''}`;
  if (!rawHaystack.trim()) return [];
  const lowerHaystack = rawHaystack.toLowerCase();

  const matched: Array<{ find: string; replaceWith: string }> = [];
  for (const rule of allRules) {
    const needle = rule.find.trim();
    if (!needle) continue;
    let isMatch = false;
    if (needle.length <= 3 && /^[a-z0-9]+$/i.test(needle)) {
      isMatch = new RegExp(`\\b${escapeRegExp(needle)}\\b`, 'i').test(rawHaystack);
    } else {
      isMatch = lowerHaystack.includes(needle.toLowerCase());
    }
    if (isMatch) {
      matched.push(rule);
      if (matched.length >= MAX_GLOSSARY_TERMS_PER_CHUNK) {
        break;
      }
    }
  }
  return matched;
}

function combineAbortSignals(parent: AbortSignal, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
  wasTimedOut: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(new UserAbortError());
  };

  if (parent.aborted) {
    controller.abort(new UserAbortError());
  } else {
    parent.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('CLIENT_TIMEOUT'));
  }, timeoutMs);

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      window.clearTimeout(timer);
      parent.removeEventListener('abort', onParentAbort);
    }
  };
}

async function postTranslateChunkRequest(params: {
  text: string;
  title?: string;
  titleOnly?: boolean;
  style: TranslationStyleId;
  glossary: Array<{ find: string; replaceWith: string }>;
  glossaryRules?: string;
  apiKey?: string;
  model?: string;
  chapterContext?: string;
  signal: AbortSignal;
}): Promise<ChunkApiSuccess> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new ChunkRequestError({
      code: 'OFFLINE',
      httpStatus: 0,
      message: 'İnternet bağlantısı yok. Bağlantı geri geldiğinde çeviri devam edebilir.',
      detail: 'navigator.onLine === false'
    });
  }

  const combined = combineAbortSignals(params.signal, CLIENT_FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    // Prevent apiAuth from injecting all keys when engine explicitly manages per-key rotation
    if (params.apiKey) {
      headers['X-Gemini-Api-Keys'] = params.apiKey;
    }

    const res = await apiFetch('/api/v2/translate/chunk', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: params.text,
        ...(params.title ? { title: params.title } : {}),
        ...(params.titleOnly ? { titleOnly: true } : {}),
        style: params.style,
        glossary: params.glossary,
        ...(params.glossaryRules ? { glossaryRules: params.glossaryRules } : {}),
        ...(params.apiKey ? { apiKey: params.apiKey } : {}),
        ...(params.model && params.model !== 'auto' ? { model: params.model } : {}),
        ...(params.chapterContext ? { chapterContext: params.chapterContext } : {})
      }),
      signal: combined.signal
    });

    const data = (await res.json().catch(() => ({}))) as Partial<ChunkApiSuccess> &
      ChunkApiErrorBody;

    if (!res.ok) {
      const retryHeader = Number(res.headers.get('retry-after') || '');
      const retryAfterSec =
        typeof data.retryAfterSec === 'number' && data.retryAfterSec > 0
          ? data.retryAfterSec
          : Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader
          : undefined;
      throw new ChunkRequestError({
        code:
          data.code ||
          (res.status === 503
            ? 'OVERLOADED'
            : res.status === 429
            ? 'RATE_LIMIT'
            : res.status === 404
            ? 'MODEL_NOT_FOUND'
            : res.status === 401 || res.status === 403
            ? 'INVALID_KEY'
            : 'SERVER_ERROR'),
        httpStatus: res.status,
        message: data.error || `Sunucu çeviri hatası döndürdü (HTTP ${res.status}).`,
        detail: data.detail || `HTTP ${res.status}`,
        retryAfterSec,
        isDailyQuota: Boolean(data.isDailyQuota)
      });
    }

    const translatedText = typeof data.translatedText === 'string' ? data.translatedText.trim() : '';
    if (!translatedText) {
      throw new ChunkRequestError({
        code: 'EMPTY_RESPONSE',
        httpStatus: 502,
        message: 'Çeviri sunucusu boş metin döndürdü.',
        detail: 'Empty translatedText field in JSON response'
      });
    }

    return {
      translatedText,
      translatedTitle:
        typeof data.translatedTitle === 'string' && data.translatedTitle.trim()
          ? data.translatedTitle.trim()
          : null,
      usedModel:
        typeof data.usedModel === 'string' && data.usedModel.trim()
          ? data.usedModel.trim()
          : params.model || 'auto',
      latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : undefined
    };
  } catch (err) {
    if (params.signal.aborted) {
      throw new UserAbortError();
    }
    if (err instanceof ChunkRequestError) {
      throw err;
    }
    if (combined.wasTimedOut()) {
      throw new ChunkRequestError({
        code: 'TIMEOUT',
        httpStatus: 504,
        message: `Çeviri isteği zaman aşımına uğradı (${Math.round(CLIENT_FETCH_TIMEOUT_MS / 1000)} sn).`,
        detail: `Client fetch timeout exceeded ${CLIENT_FETCH_TIMEOUT_MS}ms`
      });
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new ChunkRequestError({
        code: 'OFFLINE',
        httpStatus: 0,
        message: 'İnternet bağlantısı koptu.',
        detail: 'Network offline during fetch'
      });
    }
    throw new ChunkRequestError({
      code: 'NETWORK_ERROR',
      httpStatus: 0,
      message: 'Sunucuya bağlanılamadı. Ağ bağlantınızı kontrol edin.',
      detail: err instanceof Error ? err.message : 'Network fetch failure'
    });
  } finally {
    combined.cleanup();
  }
}

function splitChunkInHalfForSafety(chunk: string): [string, string] | null {
  const trimmed = chunk.trim();
  if (!trimmed) return null;

  const paragraphs = trimmed
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  // Stage A: always split if there are 2+ paragraphs so only the offending paragraph is isolated
  if (paragraphs.length >= 2) {
    const midTarget = trimmed.length / 2;
    let bestIdx = 1;
    let bestDist = Infinity;
    let accLen = 0;
    for (let i = 0; i < paragraphs.length - 1; i++) {
      accLen += paragraphs[i].length + 2;
      const dist = Math.abs(accLen - midTarget);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i + 1;
      }
    }
    const left = paragraphs.slice(0, bestIdx).join('\n\n').trim();
    const right = paragraphs.slice(bestIdx).join('\n\n').trim();
    if (left && right) return [left, right];
  }

  // Single paragraph > 600 chars -> split at sentence boundary near midpoint
  if (trimmed.length > 600) {
    return splitChunkInHalf(trimmed);
  }

  return null;
}

async function translateBlockedSegmentViaInstantFallback(params: {
  text: string;
  title?: string;
  titleOnly?: boolean;
  signal: AbortSignal;
}): Promise<{
  translatedText: string;
  translatedTitle: string | null;
  paragraphCount: number;
}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new ChunkRequestError({
      code: 'OFFLINE',
      httpStatus: 0,
      message: 'İnternet bağlantısı yok. Bağlantı geri geldiğinde çeviri devam edebilir.',
      detail: 'navigator.onLine === false during safety instant fallback'
    });
  }

  const rawBlocks = params.titleOnly
    ? []
    : params.text
        .split(/\n{2,}/)
        .map((b) => b.trim())
        .filter(Boolean);

  const translatableIndices: number[] = [];
  const paragraphsToSend: string[] = [];

  for (let i = 0; i < rawBlocks.length; i++) {
    const block = rawBlocks[i];
    if (isNonTranslatableText(block) || isAlreadyTurkishText(block)) {
      continue;
    }
    translatableIndices.push(i);
    paragraphsToSend.push(block);
  }

  if (paragraphsToSend.length === 0 && !params.title) {
    return {
      translatedText: params.text,
      translatedTitle: null,
      paragraphCount: 0
    };
  }

  const combined = combineAbortSignals(params.signal, 30_000);
  try {
    const res = await apiFetch('/api/v2/translate/instant', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        ...(params.title ? { title: params.title } : {}),
        paragraphs: paragraphsToSend,
        targetLang: 'tr'
      }),
      signal: combined.signal
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      translatedTitle?: string | null;
      translatedParagraphs?: unknown;
      error?: string;
    };

    if (!res.ok || !data.ok || !Array.isArray(data.translatedParagraphs)) {
      throw new ChunkRequestError({
        code: 'SAFETY_BLOCK',
        httpStatus: res.status || 502,
        message:
          data.error ||
          'Güvenlik filtresine takılan paragraf için hızlı çeviri yedeği de yanıt veremedi.',
        detail: `Instant fallback failed (HTTP ${res.status})`
      });
    }

    const translatedTitle =
      typeof data.translatedTitle === 'string' && data.translatedTitle.trim()
        ? data.translatedTitle.trim()
        : null;

    if (params.titleOnly) {
      const resolvedTitle = translatedTitle || params.title || '';
      return {
        translatedText: resolvedTitle,
        translatedTitle: resolvedTitle || null,
        paragraphCount: 1
      };
    }

    const outputBlocks = [...rawBlocks];
    for (let i = 0; i < translatableIndices.length; i++) {
      const slot = translatableIndices[i];
      const candidate = (data.translatedParagraphs as unknown[])[i];
      if (typeof candidate === 'string' && candidate.trim()) {
        outputBlocks[slot] = candidate.trim();
      }
    }

    return {
      translatedText: outputBlocks.join('\n\n'),
      translatedTitle,
      paragraphCount: Math.max(1, translatableIndices.length)
    };
  } catch (err) {
    if (params.signal.aborted) {
      throw new UserAbortError();
    }
    if (err instanceof ChunkRequestError) {
      throw err;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new ChunkRequestError({
        code: 'OFFLINE',
        httpStatus: 0,
        message: 'İnternet bağlantısı koptu.',
        detail: 'Network offline during safety instant fallback'
      });
    }
    throw new ChunkRequestError({
      code: 'NETWORK_ERROR',
      httpStatus: 0,
      message: 'Güvenlik filtresi yedeği sırasında ağ hatası oluştu.',
      detail: err instanceof Error ? err.message : 'Instant fallback network error'
    });
  } finally {
    combined.cleanup();
  }
}

async function selectActiveApiKeyForAttempt(
  signal: AbortSignal,
  waitOptions?: {
    suppressJobPatch?: boolean;
    onStatusUpdate?: (statusText: string) => void;
  }
): Promise<{
  keyEntry: OrderedLocalKeyEntry | null;
  keyLabel: string;
  waitedForPoolCooldown: boolean;
}> {
  if (!hasConfiguredLocalKeys()) {
    return { keyEntry: null, keyLabel: 'Sunucu Havuzu', waitedForPoolCooldown: false };
  }

  let waitedForPoolCooldown = false;

  for (let waitCycle = 0; waitCycle < 3; waitCycle++) {
    const readyEntries = getOrderedReadyLocalKeyEntries();
    if (readyEntries.length > 0) {
      const chosen = readyEntries[0];
      return {
        keyEntry: chosen,
        keyLabel: `Anahtar #${chosen.keyNumber}`,
        waitedForPoolCooldown
      };
    }

    const waitMs = getEarliestCooldownWaitMs();
    if (waitMs !== null && waitMs > 0) {
      await waitWithLiveCountdown(
        Math.ceil(waitMs / 1000),
        'Tüm anahtarlar soğumada, bekleniyor',
        signal,
        waitOptions
      );
      waitedForPoolCooldown = true;
      continue;
    }

    const snap = getLocalKeyPoolSnapshot();
    if (snap.invalidCount > 0 && snap.dailyExhaustedCount === 0 && snap.cooldownCount === 0) {
      throw new ChunkRequestError({
        code: 'INVALID_KEY',
        httpStatus: 401,
        message:
          'Kayıtlı tüm Gemini API anahtarları geçersiz görünüyor. Ayarlar > API Yönetimi bölümünden anahtarlarınızı güncelleyin.',
        detail: `${snap.invalidCount}/${snap.totalKeys} local keys marked invalid`
      });
    }

    throw new ChunkRequestError({
      code: 'RATE_LIMIT',
      httpStatus: 429,
      message:
        'Tüm API anahtarlarınızın günlük kotası doldu. Yeni anahtar ekleyebilir veya kota yenilendiğinde devam edebilirsiniz.',
      detail: `dailyExhausted=${snap.dailyExhaustedCount}, invalid=${snap.invalidCount}`,
      isDailyQuota: true
    });
  }

  throw new ChunkRequestError({
    code: 'RATE_LIMIT',
    httpStatus: 429,
    message: 'API anahtarları bekleme süresinden sonra hazır hale gelemedi.',
    detail: 'Local key pool cooldown wait exhausted'
  });
}

function triggerPostTranslationGlossaryExtract(
  bookId: string,
  originalHtml: string,
  translatedHtml: string
): void {
  try {
    const bookGlossary = getBookGlossary(bookId);
    if (!bookGlossary.autoExtractAfterTranslate) return;
    void extractGlossaryFromChapter({
      originalContent: originalHtml,
      translatedContent: translatedHtml,
      existingEntries: bookGlossary.entries,
      throwOnError: false
    })
      .then((terms) => {
        if (terms.length > 0) {
          upsertGlossaryEntries(bookId, terms);
        }
      })
      .catch(() => {
        // Fault isolation: background glossary extraction must never affect translation
      });
  } catch {
    // Fault isolation
  }
}

async function translateChunkWithRecovery(params: {
  bookId?: string;
  text: string;
  title?: string;
  titleOnly?: boolean;
  style: TranslationStyleId;
  glossary: Array<{ find: string; replaceWith: string }>;
  preferredModel?: string;
  chapterContext?: string;
  signal: AbortSignal;
  allowSplitOnFailure: boolean;
  splitDepth?: number;
  safetySplitDepth?: number;
  chapterNumber?: number;
  onSafetyFallbackParagraphs?: (count: number) => void;
  suppressJobPatch?: boolean;
  onStatusUpdate?: (statusText: string) => void;
  chunkDisplayLabel: string;
}): Promise<ChunkApiSuccess> {
  let consecutive429 = 0;
  let awaitingPoolCooldownRound = false;
  let overloadedRetries = 0;
  let transientRetries = 0;

  const reportStatus = (patch: Partial<TranslationJob>, statusText?: string) => {
    if (params.suppressJobPatch) {
      if (statusText) {
        params.onStatusUpdate?.(statusText);
      }
      return;
    }
    patchCurrentJob(patch);
  };

  const waitOptions = params.suppressJobPatch
    ? { suppressJobPatch: true, onStatusUpdate: params.onStatusUpdate }
    : undefined;

  while (true) {
    if (params.signal.aborted) throw new UserAbortError();

    const { keyEntry, keyLabel, waitedForPoolCooldown } = await selectActiveApiKeyForAttempt(
      params.signal,
      waitOptions
    );
    if (awaitingPoolCooldownRound) {
      consecutive429 += 1;
      awaitingPoolCooldownRound = false;
    } else if (waitedForPoolCooldown) {
      consecutive429 += 1;
    }
    const configuredModel =
      params.preferredModel && params.preferredModel !== 'auto'
        ? params.preferredModel
        : getSelectedTranslationModel();
    // Prioritize explicit model, or stick to the last 200 OK working model in auto mode
    const modelForAttempt =
      configuredModel !== 'auto'
        ? configuredModel
        : lastWorkingModel || undefined;

    reportStatus(
      {
        activeKeyLabel: keyLabel,
        cooldownRemainingSec: 0,
        statusDetail: params.chunkDisplayLabel
      },
      params.chunkDisplayLabel
    );

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      let autoGlossaryRules: string | undefined;
      try {
        if (params.bookId) {
          const sourceForMatch = [params.title || '', params.text || ''].filter(Boolean).join('\n');
          const built = buildGlossaryPromptBlock(params.bookId, sourceForMatch);
          if (built) autoGlossaryRules = built;
        }
      } catch {
        // Fault isolation: never affect translation
      }

      const res = await postTranslateChunkRequest({
        text: params.text,
        title: params.title,
        titleOnly: params.titleOnly,
        style: params.style,
        glossary: params.glossary,
        glossaryRules: autoGlossaryRules,
        apiKey: keyEntry?.key,
        model: modelForAttempt,
        chapterContext: params.chapterContext,
        signal: params.signal
      });

      try {
        if (keyEntry) {
          const elapsedMs = Math.max(
            1,
            Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
          );
          const totalChars =
            (params.text?.length || 0) +
            (params.title?.length || 0) +
            (res.translatedText?.length || 0) +
            (res.translatedTitle?.length || 0);
          recordApiTelemetry({
            keyRef: keyEntry.id,
            ok: true,
            statusCode: 200,
            latencyMs: typeof res.latencyMs === 'number' && res.latencyMs > 0 ? res.latencyMs : elapsedMs,
            model: res.usedModel || modelForAttempt,
            chars: totalChars
          });
        }
      } catch {
        // Passive telemetry must never affect translation
      }

      if (keyEntry) {
        markLocalKeyActive(keyEntry.id);
      }
      // Keep primary fast Gemini model sticky if server temporarily used gemma-* as a safety fallback
      const isTemporaryGemmaFallback =
        Boolean(lastWorkingModel) &&
        !lastWorkingModel!.startsWith('gemma-') &&
        res.usedModel.startsWith('gemma-');
      if (res.usedModel && res.usedModel !== 'auto' && !isTemporaryGemmaFallback) {
        lastWorkingModel = res.usedModel;
      }
      reportStatus({
        usedModel: res.usedModel,
        activeKeyLabel: keyLabel,
        errorMessage: null,
        errorDetail: null,
        errorCode: null,
        cooldownRemainingSec: 0
      });
      return res;
    } catch (err) {
      if (err instanceof UserAbortError || params.signal.aborted) {
        throw new UserAbortError();
      }
      if (!(err instanceof ChunkRequestError)) {
        throw err;
      }

      try {
        if (keyEntry && err.code !== 'OFFLINE' && err.code !== 'NO_API_KEY') {
          const elapsedMs = Math.max(
            1,
            Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
          );
          const isRateLimit = err.code === 'RATE_LIMIT' || err.httpStatus === 429;
          recordApiTelemetry({
            keyRef: keyEntry.id,
            ok: false,
            statusCode: err.httpStatus,
            latencyMs: elapsedMs,
            model: modelForAttempt,
            chars: (params.text?.length || 0) + (params.title?.length || 0),
            errorMessage: err.message,
            cooldownMs: isRateLimit ? Math.max(60, err.retryAfterSec || 60) * 1000 : undefined,
            forceExhausted: Boolean(isRateLimit && err.isDailyQuota)
          });
        }
      } catch {
        // Passive telemetry must never affect translation
      }

      // 1. Offline -> immediately bubble up to pause cleanly
      if (err.code === 'OFFLINE' || err.code === 'NO_API_KEY') {
        throw err;
      }

      // 2. Invalid Key -> mark invalid; rotate if another local key exists, else pause immediately
      if (err.code === 'INVALID_KEY') {
        if (keyEntry) {
          markLocalKeyInvalid(keyEntry.id, err.message);
          const remaining = getOrderedReadyLocalKeyEntries();
          if (remaining.length > 0) {
            continue;
          }
        }
        throw err;
      }

      if (err.code === 'MODEL_NOT_FOUND') {
        lastWorkingModel = null;
      }

      // 3. OVERLOADED (503) -> live countdown retries up to 4x (10s, 20s, 30s, 45s) before pausing
      if (err.code === 'OVERLOADED' || err.httpStatus === 503) {
        if (configuredModel === 'auto') {
          lastWorkingModel = null;
        }
        if (overloadedRetries < OVERLOADED_RETRY_DELAYS_SEC.length) {
          const waitSec = OVERLOADED_RETRY_DELAYS_SEC[overloadedRetries];
          overloadedRetries += 1;
          await waitWithLiveCountdown(
            waitSec,
            'Sunucular yoğun, tekrar deneniyor',
            params.signal,
            waitOptions
          );
          continue;
        }
        throw err;
      }

      // 4. Rate limit (429)
      if (err.code === 'RATE_LIMIT') {
        const totalLocalKeys = getTotalConfiguredLocalKeyCount();

        if (keyEntry && totalLocalKeys > 1) {
          if (err.isDailyQuota) {
            markLocalKeyDailyExhausted(keyEntry.id);
          } else {
            markLocalKeyCooldown(keyEntry.id, Math.max(60, err.retryAfterSec || 60));
          }

          // Multi-key instant rotation (do NOT increment consecutive429 per individual key)
          const nextReady = getOrderedReadyLocalKeyEntries();
          if (nextReady.length > 0) {
            const rotationMsg = `${keyLabel} limit aldı, Anahtar #${nextReady[0].keyNumber} ile devam ediliyor...`;
            reportStatus(
              {
                activeKeyLabel: `Anahtar #${nextReady[0].keyNumber}`,
                statusDetail: rotationMsg
              },
              rotationMsg
            );
            continue;
          }

          // Entire pool has been rotated: if keys are in cooldown, skip the extra 20s wait
          // and let selectActiveApiKeyForAttempt wait the real earliest cooldown duration.
          const earliestCooldownMs = getEarliestCooldownWaitMs();
          if (earliestCooldownMs !== null && earliestCooldownMs > 0) {
            if (consecutive429 >= MAX_CONSECUTIVE_429_PER_CHUNK) {
              throw new ChunkRequestError({
                code: 'RATE_LIMIT',
                httpStatus: 429,
                message:
                  'Üst üste 4 kez kota limiti (429) alındı — günlük API kotası dolmuş olabilir. Çeviri güvenle duraklatıldı.',
                detail: err.detail,
                isDailyQuota: true
              });
            }
            awaitingPoolCooldownRound = true;
            continue;
          }

          if (err.isDailyQuota) {
            throw err;
          }

          // All remaining keys are daily-exhausted/invalid or just became ready; defer to selector
          if (consecutive429 >= MAX_CONSECUTIVE_429_PER_CHUNK) {
            throw new ChunkRequestError({
              code: 'RATE_LIMIT',
              httpStatus: 429,
              message:
                'Üst üste 4 kez kota limiti (429) alındı — günlük API kotası dolmuş olabilir. Çeviri güvenle duraklatıldı.',
              detail: err.detail,
              isDailyQuota: true
            });
          }
          awaitingPoolCooldownRound = true;
          continue;
        }

        if (keyEntry && err.isDailyQuota) {
          markLocalKeyDailyExhausted(keyEntry.id);
        }

        if (err.isDailyQuota) {
          throw err;
        }

        consecutive429 += 1;
        if (consecutive429 >= MAX_CONSECUTIVE_429_PER_CHUNK) {
          throw new ChunkRequestError({
            code: 'RATE_LIMIT',
            httpStatus: 429,
            message:
              'Üst üste 4 kez kota limiti (429) alındı — günlük API kotası dolmuş olabilir. Çeviri güvenle duraklatıldı.',
            detail: err.detail,
            isDailyQuota: true
          });
        }

        const waitSec = Math.max(10, Math.min(90, err.retryAfterSec || 20));
        await waitWithLiveCountdown(waitSec, 'Kota bekleniyor', params.signal, waitOptions);
        continue;
      }

      // 5. Timeout / Empty Response / Transient 5xx / Network -> retry 2x (2s, 5s), then split chunk in half
      const isTransient =
        err.code === 'TIMEOUT' ||
        err.code === 'EMPTY_RESPONSE' ||
        err.code === 'SERVER_ERROR' ||
        err.code === 'NETWORK_ERROR' ||
        err.httpStatus >= 500;

      if (isTransient) {
        if (transientRetries < TRANSIENT_RETRY_DELAYS_MS.length) {
          const delayMs = TRANSIENT_RETRY_DELAYS_MS[transientRetries];
          transientRetries += 1;
          const retryMsg = `${err.code === 'TIMEOUT' ? 'Zaman aşımı' : 'Geçici hata'}, yeniden deneniyor (${transientRetries}/${TRANSIENT_RETRY_DELAYS_MS.length})...`;
          reportStatus({ statusDetail: retryMsg }, retryMsg);
          await sleepAbortable(delayMs, params.signal);
          continue;
        }

        const currentSplitDepth = params.splitDepth ?? 0;
        if (params.allowSplitOnFailure && !params.titleOnly && currentSplitDepth < 2) {
          const halves = splitChunkInHalf(params.text);
          if (halves) {
            const nextDepth = currentSplitDepth + 1;
            const splitMsg = `${params.chunkDisplayLabel} (parça ikiye bölünerek deneniyor...)`;
            reportStatus({ statusDetail: splitMsg }, splitMsg);
            const firstHalf = await translateChunkWithRecovery({
              ...params,
              text: halves[0],
              glossary: filterRelevantGlossaryForChunk(params.glossary, halves[0], params.title),
              allowSplitOnFailure: nextDepth < 2,
              splitDepth: nextDepth,
              chunkDisplayLabel: `${params.chunkDisplayLabel} (1/2 alt parça)`
            });
            await sleepAbortable(INTER_CHUNK_DELAY_MS, params.signal);
            const secondHalf = await translateChunkWithRecovery({
              ...params,
              text: halves[1],
              title: undefined,
              glossary: filterRelevantGlossaryForChunk(params.glossary, halves[1]),
              allowSplitOnFailure: nextDepth < 2,
              splitDepth: nextDepth,
              chunkDisplayLabel: `${params.chunkDisplayLabel} (2/2 alt parça)`
            });
            return {
              translatedText: `${firstHalf.translatedText}\n\n${secondHalf.translatedText}`,
              translatedTitle: firstHalf.translatedTitle,
              usedModel: secondHalf.usedModel || firstHalf.usedModel
            };
          }
        }
      }

      // 6. Layered SAFETY_BLOCK recovery:
      // Stage A: split at paragraph boundaries to isolate only the blocked paragraph(s) while translating ~95% with AI
      // Stage B: last-resort single-paragraph Google Translate fallback (/api/v2/translate/instant)
      if (err.code === 'SAFETY_BLOCK') {
        const currentSafetyDepth = params.safetySplitDepth ?? 0;
        if (!params.titleOnly && currentSafetyDepth < 10) {
          const halves = splitChunkInHalfForSafety(params.text);
          if (halves) {
            const nextSafetyDepth = currentSafetyDepth + 1;
            const translateSafetySubChunk = async (
              subText: string,
              subTitle: string | undefined,
              subLabel: string
            ): Promise<{ translatedText: string; translatedTitle: string | null; usedModel: string; calledApi: boolean }> => {
              const { leading, core, trailing } = peelNonTranslatableEdges(subText);
              if (!core || isNonTranslatableText(core) || isAlreadyTurkishText(core)) {
                return {
                  translatedText: subText,
                  translatedTitle: null,
                  usedModel: lastWorkingModel || 'auto',
                  calledApi: false
                };
              }
              const subRes = await translateChunkWithRecovery({
                ...params,
                text: core,
                title: subTitle,
                glossary: filterRelevantGlossaryForChunk(params.glossary, core, subTitle),
                safetySplitDepth: nextSafetyDepth,
                chunkDisplayLabel: subLabel
              });
              return {
                translatedText: [...leading, subRes.translatedText, ...trailing]
                  .filter(Boolean)
                  .join('\n\n'),
                translatedTitle: subRes.translatedTitle,
                usedModel: subRes.usedModel,
                calledApi: true
              };
            };

            const safetySplitMsg = `${params.chunkDisplayLabel} (güvenlik filtresi için parça bölünüyor...)`;
            reportStatus({ statusDetail: safetySplitMsg }, safetySplitMsg);

            const firstHalf = await translateSafetySubChunk(
              halves[0],
              params.title,
              `${params.chunkDisplayLabel} (1/2 güvenlik ayrıştırma)`
            );
            if (firstHalf.calledApi) {
              await sleepAbortable(INTER_CHUNK_DELAY_MS, params.signal);
            }
            const secondHalf = await translateSafetySubChunk(
              halves[1],
              undefined,
              `${params.chunkDisplayLabel} (2/2 güvenlik ayrıştırma)`
            );

            return {
              translatedText: `${firstHalf.translatedText}\n\n${secondHalf.translatedText}`,
              translatedTitle: firstHalf.translatedTitle,
              usedModel: secondHalf.usedModel || firstHalf.usedModel
            };
          }
        }

        // Stage B: isolated single paragraph (or titleOnly) still blocked -> call /api/v2/translate/instant ONLY for this segment
        const fallbackRes = await translateBlockedSegmentViaInstantFallback({
          text: params.text,
          title: params.title,
          titleOnly: params.titleOnly,
          signal: params.signal
        });
        if (fallbackRes.paragraphCount > 0) {
          params.onSafetyFallbackParagraphs?.(fallbackRes.paragraphCount);
        }
        return {
          translatedText: fallbackRes.translatedText,
          translatedTitle: fallbackRes.translatedTitle,
          usedModel: lastWorkingModel || 'auto'
        };
      }

      // 7. Exhausted retries -> bubble up transparently
      throw err;
    }
  }
}

async function persistBookTranslationState(
  bookId: string,
  state: NonNullable<Book['translationState']>
): Promise<void> {
  try {
    await FenrirDB.updateBookPartial(bookId, {
      translationState: {
        ...state,
        updatedAt: Date.now()
      }
    });
  } catch {
    // Best-effort state persistence
  }
}

function resolveTargetChapterIndices(params: {
  metas: ChapterMeta[];
  scope: TranslationScope;
  startFromChapterIndex?: number;
  explicitTargetIndices?: number[];
}): number[] {
  const { metas, scope, startFromChapterIndex, explicitTargetIndices } = params;

  if (Array.isArray(explicitTargetIndices) && explicitTargetIndices.length > 0) {
    const validSet = new Set(metas.map((m) => m.index));
    return Array.from(new Set(explicitTargetIndices))
      .filter((idx) => validSet.has(idx))
      .sort((a, b) => a - b);
  }

  const untranslated = metas
    .filter((ch) => {
      const st = ch.status || ch.translationStatus;
      return !(st === 'translated' || ch.isTranslated === true);
    })
    .map((ch) => ch.index)
    .sort((a, b) => a - b);

  if (scope === 'next10') {
    const startIdx = Math.max(0, Math.floor(startFromChapterIndex || 0));
    const fromCurrent = untranslated.filter((idx) => idx >= startIdx);
    const chosen = fromCurrent.length > 0 ? fromCurrent.slice(0, 10) : untranslated.slice(0, 10);
    return chosen;
  }

  return untranslated;
}

async function runTranslationRequest(req: QueuedTranslationRequest): Promise<void> {
  const book = await FenrirDB.getBook(req.bookId);
  if (!book) return;

  const style: TranslationStyleId = req.style || book.translationStyle || DEFAULT_TRANSLATION_STYLE;
  if (req.style && req.style !== book.translationStyle) {
    await FenrirDB.updateBookPartial(book.id, { translationStyle: req.style });
  }
  if (typeof req.autoDownloadTranslatedEpub === 'boolean') {
    await FenrirDB.updateBookPartial(book.id, {
      autoDownloadTranslatedEpub: req.autoDownloadTranslatedEpub
    });
  }

  const metas = await FenrirDB.getBookChaptersList(book.id);
  const progress = await FenrirDB.getBookTranslationProgress(book.id);
  const targetIndices = resolveTargetChapterIndices({
    metas,
    scope: req.scope,
    startFromChapterIndex:
      typeof req.startFromChapterIndex === 'number'
        ? req.startFromChapterIndex
        : book.currentChapterIndex || 0,
    explicitTargetIndices: req.targetIndices
  });

  if (targetIndices.length === 0) {
    await persistBookTranslationState(book.id, { status: 'completed' });
    setCurrentJob({
      bookId: book.id,
      bookTitle: book.title,
      status: 'completed',
      scope: req.scope,
      done: progress.translatedCount,
      total: progress.total,
      sessionDone: 0,
      sessionTotal: 0,
      currentChapterIndex: 0,
      currentChapterTitle: '',
      currentChunkIndex: 0,
      totalChunks: 0,
      usedModel: currentJob?.usedModel || null,
      activeKeyLabel: currentJob?.activeKeyLabel || null,
      cooldownRemainingSec: 0,
      statusDetail: 'Tüm hedef bölümler zaten Türkçeye çevrilmiş.',
      errorMessage: null,
      errorDetail: null,
      errorCode: null,
      queuedBookIds: pendingQueue.map((q) => q.bookId),
      startedAt: Date.now(),
      updatedAt: Date.now()
    });
    emitBookTranslated({ bookId: book.id, completed: true });
    return;
  }

  const controller = new AbortController();
  activeAbortController = controller;
  const signal = controller.signal;

  const glossary = serializeGlossaryForApi(book.termDictionary);
  const startedAt = Date.now();
  let bookDoneCount = progress.translatedCount;
  const bookTotalCount = Math.max(progress.total, metas.length);

  await persistBookTranslationState(book.id, { status: 'translating' });
  setCurrentJob({
    bookId: book.id,
    bookTitle: book.title,
    status: 'translating',
    scope: req.scope,
    done: bookDoneCount,
    total: bookTotalCount,
    sessionDone: 0,
    sessionTotal: targetIndices.length,
    currentChapterIndex: targetIndices[0],
    currentChapterTitle:
      metas.find((m) => m.index === targetIndices[0])?.title || `Bölüm ${targetIndices[0] + 1}`,
    currentChunkIndex: 1,
    totalChunks: 1,
    usedModel: null,
    activeKeyLabel: null,
    cooldownRemainingSec: 0,
    statusDetail: 'Çeviri başlatılıyor...',
    errorMessage: null,
    errorDetail: null,
    errorCode: null,
    queuedBookIds: pendingQueue.map((q) => q.bookId),
    startedAt,
    updatedAt: startedAt
  });

  let completedCount = 0;

  try {
    for (let tIdx = 0; tIdx < targetIndices.length; tIdx++) {
      if (signal.aborted) throw new UserAbortError();

      const chapterIndex = targetIndices[tIdx];
      const [chapter, originalRecord] = await Promise.all([
        FenrirDB.getChapter(book.id, chapterIndex),
        FenrirDB.getChapterOriginal(book.id, chapterIndex)
      ]);

      if (!chapter) {
        completedCount = tIdx + 1;
        continue;
      }

      // Always translate from pristine original text if available (crucial for repairs!)
      const sourceTitle = (originalRecord?.originalTitle || chapter.title || `Bölüm ${chapterIndex + 1}`).trim();
      const sourceHtml = originalRecord?.originalContent || chapter.content || '';
      const originalWordCount =
        chapter.originalWordCount || countPlainWordsFromHtml(sourceHtml);

      const { paragraphs, imagePlaceholders } = extractParagraphsFromHtml(sourceHtml);
      const chunks = buildSmartChunks(paragraphs);

      if (chunks.length === 0) {
        // Empty chapter — mark translated safely without burning an API call
        await FenrirDB.saveTranslatedChapter(book.id, chapterIndex, sourceTitle, sourceHtml, {
          originalWordCount
        });
        completedCount = tIdx + 1;
        const freshProg = await FenrirDB.getBookTranslationProgress(book.id);
        bookDoneCount = freshProg.translatedCount;
        patchCurrentJob({
          done: bookDoneCount,
          sessionDone: tIdx + 1
        });
        emitBookTranslated({ bookId: book.id, chapterIndex });
        continue;
      }

      const translatedChunks: string[] = [];
      const titleNeedsTranslation =
        Boolean(sourceTitle) &&
        !isNonTranslatableText(sourceTitle) &&
        !isAlreadyTurkishText(sourceTitle, true);
      let translatedTitle: string | null = titleNeedsTranslation ? null : sourceTitle;
      let sentTitleWithChunk = false;
      let safetyFallbackParagraphCount = 0;

      const reportSafetyFallback = (count: number) => {
        safetyFallbackParagraphCount += count;
        patchCurrentJob({
          statusDetail: `Bölüm ${chapterIndex + 1}: ${safetyFallbackParagraphCount} paragraf güvenlik filtresi nedeniyle hızlı çeviriyle tamamlandı`
        });
      };

      for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
        if (signal.aborted) throw new UserAbortError();

        const rawChunkText = chunks[cIdx].slice(0, CHUNK_HARD_LIMIT_CHARS);
        const { leading, core, trailing } = peelNonTranslatableEdges(rawChunkText);

        // Skip API call completely for pure noise/divider/image chunks or already-Turkish chunks
        if (!core || isNonTranslatableText(core) || isAlreadyTurkishText(core)) {
          translatedChunks.push(rawChunkText);
          continue;
        }

        const chunkDisplay = `Bölüm ${chapterIndex + 1}/${bookTotalCount} · Parça ${cIdx + 1}/${chunks.length} çevriliyor...`;
        const attachTitle = titleNeedsTranslation && !sentTitleWithChunk ? sourceTitle : undefined;
        if (attachTitle) {
          sentTitleWithChunk = true;
        }
        const relevantGlossary = filterRelevantGlossaryForChunk(glossary, core, attachTitle);

        patchCurrentJob({
          currentChapterIndex: chapterIndex,
          currentChapterTitle: sourceTitle,
          currentChunkIndex: cIdx + 1,
          totalChunks: chunks.length,
          statusDetail: chunkDisplay
        });

        const chunkResult = await translateChunkWithRecovery({
          bookId: book.id,
          text: core,
          title: attachTitle,
          style,
          glossary: relevantGlossary,
          preferredModel: req.model,
          signal,
          allowSplitOnFailure: true,
          splitDepth: 0,
          safetySplitDepth: 0,
          chapterNumber: chapterIndex + 1,
          onSafetyFallbackParagraphs: reportSafetyFallback,
          chunkDisplayLabel: chunkDisplay
        });

        const reassembled = [...leading, chunkResult.translatedText, ...trailing]
          .filter(Boolean)
          .join('\n\n');
        translatedChunks.push(reassembled);
        if (attachTitle && chunkResult.translatedTitle) {
          translatedTitle = chunkResult.translatedTitle;
        }

        // Smart free-tier RPM pacing (2s) between actual API requests
        const hasMoreWork = cIdx < chunks.length - 1 || tIdx < targetIndices.length - 1;
        if (hasMoreWork) {
          await sleepAbortable(INTER_CHUNK_DELAY_MS, signal);
        }
      }

      // If title wasn't parsed from the first translated chunk and still needs translation, do a tiny title-only fallback
      if (!translatedTitle && titleNeedsTranslation && sourceTitle) {
        try {
          const titleGlossary = filterRelevantGlossaryForChunk(glossary, '', sourceTitle);
          const titleRes = await translateChunkWithRecovery({
            bookId: book.id,
            text: '',
            title: sourceTitle,
            titleOnly: true,
            style,
            glossary: titleGlossary,
            preferredModel: req.model,
            signal,
            allowSplitOnFailure: false,
            chapterNumber: chapterIndex + 1,
            onSafetyFallbackParagraphs: reportSafetyFallback,
            chunkDisplayLabel: `Bölüm ${chapterIndex + 1}/${bookTotalCount} · Başlık çevriliyor...`
          });
          translatedTitle = titleRes.translatedTitle || titleRes.translatedText || sourceTitle;
          if (tIdx < targetIndices.length - 1) {
            await sleepAbortable(INTER_CHUNK_DELAY_MS, signal);
          }
        } catch (titleErr) {
          if (titleErr instanceof UserAbortError || signal.aborted) {
            throw new UserAbortError();
          }
          translatedTitle = sourceTitle;
        }
      }

      const finalHtml = renderTranslatedTextToSafeHtml(translatedChunks, imagePlaceholders);
      const finalTitle = (translatedTitle || sourceTitle).trim();

      // Atomic single-chapter save (NEVER calls replaceBookChapters!)
      await FenrirDB.saveTranslatedChapter(book.id, chapterIndex, finalTitle, finalHtml, {
        originalWordCount
      });
      completedCount = tIdx + 1;

      triggerPostTranslationGlossaryExtract(book.id, sourceHtml, finalHtml);

      const freshProg = await FenrirDB.getBookTranslationProgress(book.id);
      bookDoneCount = freshProg.translatedCount;
      patchCurrentJob({
        done: bookDoneCount,
        total: Math.max(freshProg.total, bookTotalCount),
        sessionDone: tIdx + 1,
        currentChapterTitle: finalTitle,
        ...(safetyFallbackParagraphCount > 0
          ? {
              statusDetail: `Bölüm ${chapterIndex + 1}: ${safetyFallbackParagraphCount} paragraf güvenlik filtresi nedeniyle hızlı çeviriyle tamamlandı`
            }
          : {})
      });
      emitBookTranslated({ bookId: book.id, chapterIndex });
    }

    // Finished requested targets! Check whether the entire book is now translated
    const finalProg = await FenrirDB.getBookTranslationProgress(book.id);
    const allBookDone = finalProg.total > 0 && finalProg.translatedCount >= finalProg.total && finalProg.faultyCount === 0;

    await persistBookTranslationState(book.id, {
      status: allBookDone ? 'completed' : 'idle'
    });

    const latestBook = await FenrirDB.getBook(book.id);
    let epubDownloadedFilename: string | undefined;
    let epubBlockedReason: string | undefined;

    if (allBookDone && latestBook?.autoDownloadTranslatedEpub) {
      const verification = await verifyBookFullyTranslated(book.id);
      if (verification.verified) {
        try {
          epubDownloadedFilename = await buildAndDownloadBookEpub(book.id);
        } catch (epubErr) {
          epubBlockedReason =
            epubErr instanceof Error ? epubErr.message : 'Türkçe EPUB oluşturulamadı.';
        }
      } else {
        epubBlockedReason = verification.reason;
      }
    }

    lastPausedRequest = null;
    setCurrentJob({
      bookId: book.id,
      bookTitle: latestBook?.title || book.title,
      status: 'completed',
      scope: req.scope,
      done: finalProg.translatedCount,
      total: finalProg.total,
      sessionDone: targetIndices.length,
      sessionTotal: targetIndices.length,
      currentChapterIndex: targetIndices[targetIndices.length - 1] ?? 0,
      currentChapterTitle: '',
      currentChunkIndex: 0,
      totalChunks: 0,
      usedModel: currentJob?.usedModel || null,
      activeKeyLabel: currentJob?.activeKeyLabel || null,
      cooldownRemainingSec: 0,
      statusDetail: allBookDone
        ? 'Tüm bölümler Türkçeye çevrildi.'
        : `${targetIndices.length} bölüm çevrildi (${finalProg.translatedCount}/${finalProg.total}).`,
      errorMessage: null,
      errorDetail: null,
      errorCode: null,
      queuedBookIds: pendingQueue.map((q) => q.bookId),
      startedAt,
      updatedAt: Date.now()
    });

    emitBookTranslated({
      bookId: book.id,
      completed: true,
      epubDownloadedFilename,
      epubBlockedReason
    });
  } catch (err) {
    const freshProg = await FenrirDB.getBookTranslationProgress(book.id).catch(() => ({
      translatedCount: bookDoneCount,
      total: bookTotalCount,
      faultyCount: 0
    }));

    let pauseReason: TranslationPauseReason = 'error';
    let errorMessage = 'Çeviri beklenmeyen bir hata nedeniyle duraklatıldı.';
    let errorDetail: string | null = null;
    let errorCode: string | null = null;

    if (err instanceof UserAbortError || signal.aborted) {
      pauseReason = 'manual';
      errorMessage = 'Çeviri kullanıcı tarafından durduruldu.';
      errorCode = 'MANUAL_STOP';
    } else if (err instanceof ChunkRequestError) {
      errorCode = err.code;
      errorMessage = err.message;
      errorDetail = err.detail;
      if (err.code === 'OFFLINE') {
        pauseReason = 'offline';
      } else if (err.code === 'RATE_LIMIT') {
        pauseReason = 'rate_limit';
      } else {
        pauseReason = 'error';
      }
    } else if (err instanceof Error) {
      errorMessage = err.message || errorMessage;
      errorDetail = err.name;
    }

    const remainingTargets =
      Array.isArray(req.targetIndices) && req.targetIndices.length > 0
        ? targetIndices.slice(completedCount)
        : undefined;

    lastPausedRequest = {
      ...req,
      // Keep only remaining targets if explicit repair indices were used
      targetIndices:
        remainingTargets && remainingTargets.length > 0 ? remainingTargets : undefined
    };

    await persistBookTranslationState(book.id, {
      status: 'paused',
      pauseReason,
      lastError: pauseReason === 'manual' ? undefined : errorMessage
    });

    patchCurrentJob({
      status: 'paused',
      pauseReason,
      done: freshProg.translatedCount,
      total: Math.max(freshProg.total, bookTotalCount),
      cooldownRemainingSec: 0,
      statusDetail: pauseReason === 'manual' ? 'Kullanıcı tarafından durduruldu.' : errorMessage,
      errorMessage: pauseReason === 'manual' ? null : errorMessage,
      errorDetail,
      errorCode
    });

    emitBookTranslated({ bookId: book.id });
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  }
}

async function processQueue(): Promise<void> {
  if (isRunnerActive) return;
  isRunnerActive = true;
  try {
    while (pendingQueue.length > 0) {
      const nextReq = pendingQueue.shift()!;
      patchCurrentJob({ queuedBookIds: pendingQueue.map((q) => q.bookId) });
      await runTranslationRequest(nextReq);
      // If paused due to manual stop, offline, invalid key, or rate limit, stop draining queue
      if (currentJob?.status === 'paused') {
        break;
      }
    }
  } finally {
    isRunnerActive = false;
  }
}

export function startBookTranslation(
  bookId: string,
  translationStyle?: TranslationStyleId,
  options?: StartTranslationOptions
): 'started' | 'queued' | 'already_active' {
  ensureGlobalListeners();

  const request: QueuedTranslationRequest = {
    bookId,
    style: translationStyle,
    scope: options?.scope || 'all',
    startFromChapterIndex: options?.startFromChapterIndex,
    targetIndices: options?.targetIndices,
    autoDownloadTranslatedEpub: options?.autoDownloadTranslatedEpub,
    model: options?.model
  };

  if (isRunnerActive && currentJob?.status === 'translating') {
    if (currentJob.bookId === bookId) {
      return 'already_active';
    }
    if (!pendingQueue.some((q) => q.bookId === bookId)) {
      pendingQueue.push(request);
      patchCurrentJob({ queuedBookIds: pendingQueue.map((q) => q.bookId) });
    }
    return 'queued';
  }

  pendingQueue = [request, ...pendingQueue.filter((q) => q.bookId !== bookId)];
  void processQueue();
  return 'started';
}

export function pauseBookTranslation(): void {
  if (activeAbortController) {
    activeAbortController.abort(new UserAbortError());
  }
}

export function resumeBookTranslation(
  bookId: string,
  options?: StartTranslationOptions
): void {
  ensureGlobalListeners();
  const prev = lastPausedRequest && lastPausedRequest.bookId === bookId ? lastPausedRequest : null;
  startBookTranslation(bookId, prev?.style, {
    scope: options?.scope ?? prev?.scope ?? 'all',
    startFromChapterIndex: options?.startFromChapterIndex ?? prev?.startFromChapterIndex,
    targetIndices: options?.targetIndices ?? prev?.targetIndices,
    autoDownloadTranslatedEpub:
      options?.autoDownloadTranslatedEpub ?? prev?.autoDownloadTranslatedEpub,
    model: options?.model ?? prev?.model
  });
}

export function dismissTranslationBanner(): void {
  if (currentJob && currentJob.status !== 'translating') {
    setCurrentJob(null);
  }
}

export function cancelTranslationIfBookMatches(bookId: string): void {
  pendingQueue = pendingQueue.filter((q) => q.bookId !== bookId);
  if (currentJob?.bookId === bookId) {
    if (activeAbortController) {
      activeAbortController.abort(new UserAbortError());
    }
    setCurrentJob(null);
  } else {
    patchCurrentJob({ queuedBookIds: pendingQueue.map((q) => q.bookId) });
  }
}

export async function verifyBookFullyTranslated(bookId: string): Promise<{
  verified: boolean;
  reason?: string;
  translatedCount: number;
  total: number;
}> {
  const metas = await FenrirDB.getBookChaptersList(bookId);
  const total = metas.length;
  if (total === 0) {
    return {
      verified: false,
      reason: 'Kitapta doğrulanacak bölüm bulunamadı.',
      translatedCount: 0,
      total: 0
    };
  }

  let translatedCount = 0;
  let faultyCount = 0;
  for (const ch of metas) {
    const st = ch.status || ch.translationStatus;
    if (st === 'translated' || ch.isTranslated === true) {
      translatedCount++;
    } else if (st === 'faulty') {
      faultyCount++;
    }
  }

  if (faultyCount > 0) {
    return {
      verified: false,
      reason: `${faultyCount} bölüm bozuk/eksik olarak işaretli. Önce onarım çevirisini tamamlayın.`,
      translatedCount,
      total
    };
  }

  if (translatedCount < total) {
    return {
      verified: false,
      reason: `Tüm bölümler henüz çevrilmedi (${translatedCount}/${total}).`,
      translatedCount,
      total
    };
  }

  return {
    verified: true,
    translatedCount,
    total
  };
}

export async function scanBookBrokenTranslations(
  bookId: string
): Promise<BrokenTranslationScanResult> {
  const metas = await FenrirDB.getBookChaptersList(bookId);
  let scannedCount = 0;
  const issues: BrokenTranslationIssue[] = [];
  const toMarkFaulty: Array<{
    index: number;
    reason: string;
    originalWordCount?: number;
  }> = [];

  for (const ch of metas) {
    const st = ch.status || ch.translationStatus;
    const isMarkedTranslated = st === 'translated' || ch.isTranslated === true;
    const isMarkedFaulty = st === 'faulty';

    if (!isMarkedTranslated && !isMarkedFaulty) {
      continue;
    }

    scannedCount++;
    const [body, orig] = await Promise.all([
      FenrirDB.getChapterBody(bookId, ch.index),
      FenrirDB.getChapterOriginal(bookId, ch.index)
    ]);

    const translatedHtml = body?.content || '';
    const originalWordCount =
      ch.originalWordCount ||
      (orig?.originalContent ? countPlainWordsFromHtml(orig.originalContent) : undefined);
    const originalCharCount = orig?.originalContent
      ? extractPlainLengthFromHtml(orig.originalContent)
      : undefined;

    const report = evaluateTranslationQuality({
      translatedHtmlOrText: translatedHtml,
      originalWordCount,
      originalCharCount,
      englishRatioThreshold: 0.4
    });

    if (!report.isHealthy) {
      const reason = report.reasonText || 'Bozuk veya eksik çeviri tespit edildi.';
      issues.push({
        index: ch.index,
        title: ch.title || `Bölüm ${ch.index + 1}`,
        reason
      });
      toMarkFaulty.push({
        index: ch.index,
        reason,
        originalWordCount
      });
    } else if (isMarkedFaulty) {
      // Already tagged faulty earlier (e.g. partial failure), keep it in faulty list
      issues.push({
        index: ch.index,
        title: ch.title || `Bölüm ${ch.index + 1}`,
        reason: ch.translationIssueReason || 'Önceki denemede eksik işaretlendi.'
      });
    }
  }

  if (toMarkFaulty.length > 0) {
    await FenrirDB.markChaptersTranslationFaulty(bookId, toMarkFaulty);
  }

  return {
    scannedCount,
    faultyCount: issues.length,
    faultyIndices: issues.map((i) => i.index),
    issues
  };
}

export function repairBrokenTranslations(
  bookId: string,
  faultyIndices: number[],
  translationStyle?: TranslationStyleId
): 'started' | 'queued' | 'already_active' {
  return startBookTranslation(bookId, translationStyle, {
    scope: 'all',
    targetIndices: faultyIndices
  });
}

export async function scanAndQueueBrokenTranslations(bookId: string): Promise<{
  scannedCount: number;
  faultyCount: number;
  outcome: 'none' | 'started' | 'queued' | 'already_active';
}> {
  const scan = await scanBookBrokenTranslations(bookId);
  if (scan.faultyCount === 0) {
    return {
      scannedCount: scan.scannedCount,
      faultyCount: 0,
      outcome: 'none'
    };
  }
  const book = await FenrirDB.getBook(bookId);
  const outcome = repairBrokenTranslations(bookId, scan.faultyIndices, book?.translationStyle);
  return {
    scannedCount: scan.scannedCount,
    faultyCount: scan.faultyCount,
    outcome
  };
}

export async function testTranslationApiConnection(
  preferredModel?: string
): Promise<ApiConnectionTestResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      workingModel: null,
      code: 'OFFLINE',
      error: 'İnternet bağlantısı yok.',
      detail: 'navigator.onLine === false'
    };
  }

  const hasLocal = hasConfiguredLocalKeys();
  let chosenKey: OrderedLocalKeyEntry | null = null;

  if (hasLocal) {
    const ready = getOrderedReadyLocalKeyEntries();
    if (ready.length === 0) {
      const snap = getLocalKeyPoolSnapshot();
      return {
        ok: false,
        workingModel: null,
        code: snap.invalidCount === snap.totalKeys ? 'INVALID_KEY' : 'RATE_LIMIT',
        error:
          snap.invalidCount === snap.totalKeys
            ? 'Kayıtlı yerel API anahtarları geçersiz durumda. Ayarlar > API Yönetimi bölümünü kontrol edin.'
            : 'Kayıtlı yerel API anahtarları şu an bekleme/kota sınırında.',
        detail: `ready=0, cooldown=${snap.cooldownCount}, daily=${snap.dailyExhaustedCount}, invalid=${snap.invalidCount}`
      };
    }
    chosenKey = ready[0];
  }

  const keyLabel = chosenKey ? `Anahtar #${chosenKey.keyNumber}` : 'Sunucu Havuzu';
  const selected = preferredModel ?? getSelectedTranslationModel();
  const modelToTest = selected && selected !== 'auto' ? selected : undefined;

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 90_000);

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (chosenKey) {
      headers['X-Gemini-Api-Keys'] = chosenKey.key;
    }

    const res = await apiFetch('/api/v2/translate/test', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...(chosenKey ? { apiKey: chosenKey.key } : {}),
        ...(modelToTest ? { model: modelToTest } : {})
      }),
      signal: controller.signal
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      workingModel?: string | null;
      model?: string;
      latencyMs?: number;
      availableModels?: unknown;
      diagnostics?: unknown;
      code?: string;
      error?: string;
      detail?: string;
    };

    const availableModels = Array.isArray(data.availableModels)
      ? data.availableModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : [];

    if (availableModels.length > 0) {
      setCachedAvailableTranslationModels(availableModels);
    }

    const diagnostics: ApiModelDiagnostic[] = Array.isArray(data.diagnostics)
      ? data.diagnostics
          .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
          .map((d) => ({
            model: typeof d.model === 'string' ? d.model : 'unknown',
            status:
              typeof d.status === 'number' || typeof d.status === 'string' ? d.status : 'ERROR',
            message: typeof d.message === 'string' ? d.message : ''
          }))
      : [];

    const workingModel =
      (typeof data.workingModel === 'string' && data.workingModel.trim()) ||
      (typeof data.model === 'string' && data.model.trim()) ||
      null;

    if (res.ok && data.ok && workingModel) {
      try {
        if (chosenKey) {
          const elapsedMs = Math.max(
            1,
            Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
          );
          recordApiTelemetry({
            keyRef: chosenKey.id,
            ok: true,
            statusCode: res.status,
            latencyMs: typeof data.latencyMs === 'number' && data.latencyMs > 0 ? data.latencyMs : elapsedMs,
            model: workingModel,
            chars: 16
          });
        }
      } catch {
        // Passive telemetry must never affect API test
      }
      if (chosenKey) markLocalKeyActive(chosenKey.id);
      if (getSelectedTranslationModel() === 'auto') {
        lastWorkingModel = workingModel;
      }
      return {
        ok: true,
        workingModel,
        model: workingModel,
        latencyMs: data.latencyMs,
        keyLabel,
        availableModels,
        diagnostics
      };
    }

    try {
      if (chosenKey) {
        const elapsedMs = Math.max(
          1,
          Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
        );
        recordApiTelemetry({
          keyRef: chosenKey.id,
          ok: false,
          statusCode: res.status,
          latencyMs: elapsedMs,
          model: modelToTest,
          errorMessage: data.error || `API bağlantı testi başarısız (HTTP ${res.status}).`,
          forceExhausted: res.status === 429 && data.code === 'RATE_LIMIT'
        });
      }
    } catch {
      // Passive telemetry must never affect API test
    }

    if (chosenKey && data.code === 'INVALID_KEY') {
      markLocalKeyInvalid(chosenKey.id, data.error || 'Geçersiz API anahtarı');
    }

    return {
      ok: false,
      workingModel: null,
      keyLabel,
      availableModels,
      diagnostics,
      code: data.code || (res.status === 503 ? 'OVERLOADED' : `HTTP_${res.status}`),
      error: data.error || `API bağlantı testi başarısız (HTTP ${res.status}).`,
      detail: data.detail
    };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    try {
      if (chosenKey) {
        const elapsedMs = Math.max(
          1,
          Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
        );
        recordApiTelemetry({
          keyRef: chosenKey.id,
          ok: false,
          statusCode: isAbort ? 504 : 0,
          latencyMs: elapsedMs,
          model: modelToTest,
          errorMessage: isAbort
            ? 'API bağlantı testi zaman aşımına uğradı.'
            : 'Test isteği sırasında sunucuya ulaşılamadı.'
        });
      }
    } catch {
      // Passive telemetry must never affect API test
    }
    return {
      ok: false,
      workingModel: null,
      keyLabel,
      code: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isAbort
        ? 'API bağlantı testi zaman aşımına uğradı (90 sn).'
        : 'Test isteği sırasında sunucuya ulaşılamadı.',
      detail: err instanceof Error ? err.message : undefined
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export function isAnyTranslationRunning(): boolean {
  return Boolean(isRunnerActive || currentJob?.status === 'translating' || isSingleChapterRetranslating);
}

/**
 * Forces a clean, atomic v2 re-translation of a single chapter from its original source
 * (chapterOriginals if present, otherwise current chapter content/title) without disturbing
 * any bulk translation job state or other chapters.
 */
export async function retranslateSingleChapter(
  bookId: string,
  chapterIndex: number,
  options?: RetranslateSingleChapterOptions
): Promise<ChapterContent> {
  if (isRunnerActive || currentJob?.status === 'translating') {
    throw new Error(
      'Arka planda başka bir çeviri işlemi çalışıyor. Çakışmayı önlemek için önce mevcut çeviriyi duraklatın veya bitmesini bekleyin.'
    );
  }
  if (isSingleChapterRetranslating) {
    throw new Error('Şu anda başka bir bölüm yeniden çevriliyor. Lütfen tamamlanmasını bekleyin.');
  }

  const externalSignal = options?.signal;
  if (externalSignal?.aborted) {
    throw new UserAbortError();
  }

  const fallbackController = new AbortController();
  const signal = externalSignal || fallbackController.signal;

  isSingleChapterRetranslating = true;
  try {
    const [book, chapter, originalRecord] = await Promise.all([
      FenrirDB.getBook(bookId),
      FenrirDB.getChapter(bookId, chapterIndex),
      FenrirDB.getChapterOriginal(bookId, chapterIndex)
    ]);

    if (!book) {
      throw new Error('Kitap bulunamadı.');
    }
    if (!chapter) {
      throw new Error('Yeniden çevrilecek bölüm bulunamadı.');
    }

    const style: TranslationStyleId =
      options?.style || book.translationStyle || DEFAULT_TRANSLATION_STYLE;
    const glossary = serializeGlossaryForApi(book.termDictionary);

    // Always translate from pristine original text when available so partial/broken Turkish is never re-fed
    const sourceTitle = (
      originalRecord?.originalTitle ||
      chapter.title ||
      `Bölüm ${chapterIndex + 1}`
    ).trim();
    const sourceHtml = originalRecord?.originalContent || chapter.content || '';
    const originalWordCount =
      chapter.originalWordCount || countPlainWordsFromHtml(sourceHtml);

    const { paragraphs, imagePlaceholders } = extractParagraphsFromHtml(sourceHtml);
    const chunks = buildSmartChunks(paragraphs);

    if (chunks.length === 0) {
      await FenrirDB.saveTranslatedChapter(book.id, chapterIndex, sourceTitle, sourceHtml, {
        originalWordCount
      });
      emitBookTranslated({ bookId: book.id, chapterIndex });
      const refreshedEmpty = await FenrirDB.getChapter(book.id, chapterIndex);
      return (
        refreshedEmpty || {
          ...chapter,
          title: sourceTitle,
          content: sourceHtml,
          isTranslated: true,
          status: 'translated',
          translationStatus: 'translated'
        }
      );
    }

    const translatedChunks: string[] = [];
    const titleNeedsTranslation =
      Boolean(sourceTitle) && !isNonTranslatableText(sourceTitle);
    let translatedTitle: string | null = titleNeedsTranslation ? null : sourceTitle;
    let sentTitleWithChunk = false;
    let safetyFallbackParagraphCount = 0;

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      if (signal.aborted) throw new UserAbortError();

      const rawChunkText = chunks[cIdx].slice(0, CHUNK_HARD_LIMIT_CHARS);
      const { leading, core, trailing } = peelNonTranslatableEdges(rawChunkText);

      // Only skip pure empty/image/divider noise; force-translate all text chunks
      if (!core || isNonTranslatableText(core)) {
        translatedChunks.push(rawChunkText);
        continue;
      }

      const chunkDisplay = `Parça ${cIdx + 1}/${chunks.length} çevriliyor...`;
      const attachTitle = titleNeedsTranslation && !sentTitleWithChunk ? sourceTitle : undefined;
      if (attachTitle) {
        sentTitleWithChunk = true;
      }
      const relevantGlossary = filterRelevantGlossaryForChunk(glossary, core, attachTitle);

      options?.onProgress?.({
        chunkIndex: cIdx + 1,
        totalChunks: chunks.length,
        statusText: chunkDisplay
      });

      const chunkResult = await translateChunkWithRecovery({
        bookId: book.id,
        text: core,
        title: attachTitle,
        style,
        glossary: relevantGlossary,
        preferredModel: options?.model,
        signal,
        allowSplitOnFailure: true,
        splitDepth: 0,
        safetySplitDepth: 0,
        chapterNumber: chapterIndex + 1,
        suppressJobPatch: true,
        onStatusUpdate: (statusText) => {
          options?.onProgress?.({
            chunkIndex: cIdx + 1,
            totalChunks: chunks.length,
            statusText
          });
        },
        onSafetyFallbackParagraphs: (count) => {
          safetyFallbackParagraphCount += count;
          options?.onProgress?.({
            chunkIndex: cIdx + 1,
            totalChunks: chunks.length,
            statusText: `${safetyFallbackParagraphCount} paragraf güvenlik filtresi yedeğiyle çevrildi...`
          });
        },
        chunkDisplayLabel: chunkDisplay
      });

      const reassembled = [...leading, chunkResult.translatedText, ...trailing]
        .filter(Boolean)
        .join('\n\n');
      translatedChunks.push(reassembled);
      if (attachTitle && chunkResult.translatedTitle) {
        translatedTitle = chunkResult.translatedTitle;
      }

      if (cIdx < chunks.length - 1) {
        await sleepAbortable(INTER_CHUNK_DELAY_MS, signal);
      }
    }

    if (!translatedTitle && titleNeedsTranslation && sourceTitle) {
      try {
        const titleGlossary = filterRelevantGlossaryForChunk(glossary, '', sourceTitle);
        options?.onProgress?.({
          chunkIndex: chunks.length,
          totalChunks: chunks.length,
          statusText: 'Başlık çevriliyor...'
        });
        const titleRes = await translateChunkWithRecovery({
          bookId: book.id,
          text: '',
          title: sourceTitle,
          titleOnly: true,
          style,
          glossary: titleGlossary,
          preferredModel: options?.model,
          signal,
          allowSplitOnFailure: false,
          chapterNumber: chapterIndex + 1,
          suppressJobPatch: true,
          onStatusUpdate: (statusText) => {
            options?.onProgress?.({
              chunkIndex: chunks.length,
              totalChunks: chunks.length,
              statusText
            });
          },
          chunkDisplayLabel: 'Başlık çevriliyor...'
        });
        translatedTitle = titleRes.translatedTitle || titleRes.translatedText || sourceTitle;
      } catch (titleErr) {
        if (titleErr instanceof UserAbortError || signal.aborted) {
          throw new UserAbortError();
        }
        translatedTitle = sourceTitle;
      }
    }

    if (signal.aborted) throw new UserAbortError();

    const finalHtml = renderTranslatedTextToSafeHtml(translatedChunks, imagePlaceholders);
    const finalTitle = (translatedTitle || sourceTitle).trim();

    // Atomic single-chapter save: preserves existing chapterOriginals (originalTitle/originalContent)
    await FenrirDB.saveTranslatedChapter(book.id, chapterIndex, finalTitle, finalHtml, {
      originalWordCount
    });

    triggerPostTranslationGlossaryExtract(book.id, sourceHtml, finalHtml);

    emitBookTranslated({ bookId: book.id, chapterIndex });

    const updatedChapter = await FenrirDB.getChapter(book.id, chapterIndex);
    return (
      updatedChapter || {
        ...chapter,
        title: finalTitle,
        content: finalHtml,
        isTranslated: true,
        status: 'translated',
        translationStatus: 'translated',
        hasOriginalContent: true
      }
    );
  } finally {
    isSingleChapterRetranslating = false;
  }
}
