import crypto from 'node:crypto';
import {
  GoogleGenAI,
  HarmBlockThreshold,
  HarmCategory,
  type SafetySetting,
} from '@google/genai';

export type TranslationStyleV2 = 'litrpg' | 'xianxia' | 'dark_fantasy' | 'modern';

export type TranslationErrorCodeV2 =
  | 'INVALID_KEY'
  | 'RATE_LIMIT'
  | 'OVERLOADED'
  | 'MODEL_NOT_FOUND'
  | 'SAFETY_BLOCK'
  | 'TIMEOUT'
  | 'EMPTY_RESPONSE'
  | 'NO_API_KEY'
  | 'BAD_REQUEST'
  | 'SERVER_ERROR';

export interface GlossaryRuleV2 {
  find: string;
  replaceWith: string;
}

export interface TranslateChunkInputV2 {
  text: string;
  title?: string;
  style?: string;
  glossary?: GlossaryRuleV2[];
  glossaryRules?: string;
  apiKey: string;
  model?: string;
  chapterContext?: string;
  titleOnly?: boolean;
}

export interface TranslateChunkResultV2 {
  translatedText: string;
  translatedTitle: string | null;
  usedModel: string;
  latencyMs: number;
}

export interface ModelProbeDiagnosticV2 {
  model: string;
  status: number | string;
  message: string;
}

export interface TestConnectionResultV2 {
  ok: boolean;
  httpStatus: number;
  workingModel: string | null;
  model?: string;
  latencyMs: number;
  availableModels: string[];
  diagnostics: ModelProbeDiagnosticV2[];
  code?: TranslationErrorCodeV2;
  error?: string;
  detail?: string;
  retryAfterSec?: number;
  isDailyQuota?: boolean;
}

export const MAX_CHUNK_CHARS_V2 = 7500;
export const GEMINI_CHUNK_TIMEOUT_MS_V2 = 35_000;
export const GEMINI_CHUNK_TOTAL_BUDGET_MS_V2 = 55_000;
export const GEMINI_TEST_PROBE_TIMEOUT_MS_V2 = 25_000;
export const MODEL_DISCOVERY_TIMEOUT_MS_V2 = 12_000;
export const MODEL_DISCOVERY_CACHE_TTL_MS = 30 * 60_000;
export const MODEL_NOT_FOUND_SKIP_TTL_MS = 30 * 60_000;
export const OVERLOADED_SINGLE_RETRY_DELAY_MS = 2_000;
export const MAX_MODELS_PER_CHUNK_ATTEMPT = 10;
export const MAX_MODELS_PER_TEST_PROBE = 10;

export const VALID_TEXT_MODEL_RE = /^(gemini|gemma)-[a-z0-9.-]+$/;

const EXCLUDED_MODEL_KEYWORDS = [
  'embedding',
  'imagen',
  'veo',
  'tts',
  'audio',
  'aqa',
  'robotics',
  'computer-use',
  'deep-research',
  'lyria',
  'transcribe',
  'live',
  'image',
  'nano-banana',
  'decision',
] as const;

// Used ONLY if Google's live models list endpoint is temporarily unreachable.
const EMERGENCY_DISCOVERY_FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemma-3-27b-it',
  'gemma-3-12b-it',
  'gemma-3-4b-it',
  'gemini-4-hydrogen',
] as const;

const STYLE_INSTRUCTIONS_V2: Record<TranslationStyleV2, string> = {
  litrpg: 'Keep game UI/stats in [...] clean and consistent.',
  xianxia: 'Use epic martial arts/cultivation tone.',
  dark_fantasy: 'Use atmospheric dark tone.',
  modern: 'Use fluent modern Turkish.',
};

interface ModelDiscoveryCacheEntry {
  models: string[];
  expiresAt: number;
}

const discoveryCache = new Map<string, ModelDiscoveryCacheEntry>();
const skippedNotFoundModels = new Map<string, number>();
const noThinkingModels = new Set<string>();
const noSafetySettingsModels = new Set<string>();

const TRANSLATION_SAFETY_SETTINGS: SafetySetting[] = [
  {
    category: HarmCategory.HARM_CATEGORY_HARASSMENT,
    threshold: HarmBlockThreshold.BLOCK_NONE,
  },
  {
    category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
    threshold: HarmBlockThreshold.BLOCK_NONE,
  },
  {
    category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
    threshold: HarmBlockThreshold.BLOCK_NONE,
  },
  {
    category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
    threshold: HarmBlockThreshold.BLOCK_NONE,
  },
];

const MAX_SAFETY_FALLBACK_MODELS = 2;

function shouldDisableThinkingForModel(model: string): boolean {
  const normalized = normalizeTranslationModelName(model);
  if (!normalized || noThinkingModels.has(normalized)) return false;
  if (normalized.startsWith('gemma-')) return false;
  if (normalized.startsWith('gemini-4-')) return false;
  // Target Gemini 2.5 and Gemini 3.x models (especially Flash/Flash-Lite) so hidden thinking tokens are not burned
  return /^gemini-(?:2\.5|3(?:\.\d+)?)(?:-|$)/i.test(normalized);
}

function markModelNoThinking(model: string): void {
  const normalized = normalizeTranslationModelName(model);
  if (!normalized) return;
  if (noThinkingModels.size > 200) {
    const first = noThinkingModels.values().next().value;
    if (first !== undefined) noThinkingModels.delete(first);
  }
  noThinkingModels.add(normalized);
}

function shouldUseSafetySettingsForModel(model: string): boolean {
  const normalized = normalizeTranslationModelName(model);
  if (!normalized || noSafetySettingsModels.has(normalized)) return false;
  if (normalized.startsWith('gemma-')) return false;
  return true;
}

function markModelNoSafetySettings(model: string): void {
  const normalized = normalizeTranslationModelName(model);
  if (!normalized) return;
  if (noSafetySettingsModels.size > 200) {
    const first = noSafetySettingsModels.values().next().value;
    if (first !== undefined) noSafetySettingsModels.delete(first);
  }
  noSafetySettingsModels.add(normalized);
}

function hashApiKeyForCache(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 24);
}

function pruneMapIfLarge<K, V>(map: Map<K, V>, maxSize: number, isExpired: (v: V) => boolean): void {
  if (map.size <= maxSize) return;
  for (const [k, v] of map.entries()) {
    if (isExpired(v)) {
      map.delete(k);
    }
  }
  while (map.size > maxSize) {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) break;
    map.delete(firstKey);
  }
}

export function normalizeTranslationModelName(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^models\//i, '')
    .toLowerCase();
}

export function isValidTranslationModelName(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const name = normalizeTranslationModelName(raw);
  if (!name || name === 'auto' || name.length > 90) return false;
  if (!VALID_TEXT_MODEL_RE.test(name)) return false;
  for (const kw of EXCLUDED_MODEL_KEYWORDS) {
    if (name.includes(kw)) return false;
  }
  return true;
}

function markModelNotFound(apiKey: string, model: string): void {
  const keyHash = hashApiKeyForCache(apiKey);
  const now = Date.now();
  pruneMapIfLarge(skippedNotFoundModels, 250, (exp) => now >= exp);
  skippedNotFoundModels.set(`${keyHash}:${model}`, now + MODEL_NOT_FOUND_SKIP_TTL_MS);
}

function isModelSkippedAsNotFound(apiKey: string, model: string): boolean {
  const keyHash = hashApiKeyForCache(apiKey);
  const cacheKey = `${keyHash}:${model}`;
  const exp = skippedNotFoundModels.get(cacheKey);
  if (!exp) return false;
  if (Date.now() >= exp) {
    skippedNotFoundModels.delete(cacheKey);
    return false;
  }
  return true;
}

export class TranslationServiceError extends Error {
  public readonly code: TranslationErrorCodeV2;
  public readonly httpStatus: number;
  public readonly detail: string;
  public readonly rawMessage: string;
  public readonly retryAfterSec?: number;
  public readonly isDailyQuota?: boolean;

  constructor(options: {
    code: TranslationErrorCodeV2;
    httpStatus: number;
    message: string;
    detail: string;
    rawMessage?: string;
    retryAfterSec?: number;
    isDailyQuota?: boolean;
  }) {
    super(options.message);
    this.name = 'TranslationServiceError';
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.detail = sanitizeTechnicalDetail(options.detail);
    this.rawMessage = sanitizeRawGoogleMessage(options.rawMessage || options.detail);
    this.retryAfterSec = options.retryAfterSec;
    this.isDailyQuota = options.isDailyQuota;
  }
}

export function normalizeTranslationStyleV2(raw: unknown): TranslationStyleV2 {
  if (raw === 'litrpg' || raw === 'xianxia' || raw === 'dark_fantasy' || raw === 'modern') {
    return raw;
  }
  return 'litrpg';
}

export function sanitizeGlossaryRulesV2(raw: unknown): GlossaryRuleV2[] {
  if (!Array.isArray(raw)) return [];
  const rules: GlossaryRuleV2[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, 40)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const find =
      typeof item.find === 'string'
        ? item.find.replace(/[\r\n=]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
        : '';
    const replaceWith =
      typeof item.replaceWith === 'string'
        ? item.replaceWith.replace(/[\r\n=]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
        : '';
    if (!find || !replaceWith) continue;
    const key = find.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push({ find, replaceWith });
    if (rules.length >= 20) break;
  }
  return rules;
}

function maskSecrets(raw: string): string {
  return String(raw || '')
    .replace(/AIza[0-9A-Za-z_-]{15,}/g, '[API_KEY_REDACTED]')
    .replace(/([?&]key=)[^&\s"'<>]+/gi, '$1[API_KEY_REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');
}

export function sanitizeTechnicalDetail(raw: string): string {
  return maskSecrets(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 650);
}

export function sanitizeRawGoogleMessage(raw: string): string {
  const masked = maskSecrets(raw).replace(/\s+/g, ' ').trim();
  if (!masked) return '';

  // Extract clean Google API error message when SDK wraps JSON inside Error.message
  const jsonStart = masked.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(masked.slice(jsonStart)) as {
        error?: { message?: unknown; status?: unknown };
        message?: unknown;
      };
      const innerMsg =
        typeof parsed?.error?.message === 'string'
          ? parsed.error.message
          : typeof parsed?.message === 'string'
          ? parsed.message
          : '';
      if (innerMsg.trim()) {
        return maskSecrets(innerMsg).replace(/\s+/g, ' ').trim().slice(0, 180);
      }
    } catch {
      // Fall through to plain message
    }
  }

  return masked.slice(0, 180);
}

function extractErrorMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message || '';
  if (typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === 'string') return rec.message;
    const nested = rec.error;
    if (nested && typeof nested === 'object' && typeof (nested as Record<string, unknown>).message === 'string') {
      return String((nested as Record<string, unknown>).message);
    }
    try {
      return JSON.stringify(rec);
    } catch {
      return '';
    }
  }
  return '';
}

function extractHttpStatus(err: unknown): number {
  if (!err || typeof err !== 'object') return 0;
  const rec = err as Record<string, unknown>;
  const direct = Number(rec.status ?? rec.statusCode ?? rec.code);
  if (Number.isInteger(direct) && direct >= 400 && direct < 600) {
    return direct;
  }
  const nested = rec.error;
  if (nested && typeof nested === 'object') {
    const nestedCode = Number((nested as Record<string, unknown>).code);
    if (Number.isInteger(nestedCode) && nestedCode >= 400 && nestedCode < 600) {
      return nestedCode;
    }
  }
  const msg = extractErrorMessage(err);
  if (/\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(msg)) return 429;
  if (/\b503\b|UNAVAILABLE|overloaded|high demand|service unavailable/i.test(msg)) return 503;
  if (/\b401\b|UNAUTHENTICATED/i.test(msg)) return 401;
  if (/\b403\b|PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) return 403;
  if (/\b404\b|NOT_FOUND/i.test(msg)) return 404;
  if (/\b504\b|DEADLINE_EXCEEDED|timeout|timed out|AbortError/i.test(msg)) return 504;
  if (/\b400\b|INVALID_ARGUMENT/i.test(msg)) return 400;
  return 0;
}

function parseRetryAfterSec(err: unknown): number {
  const msg = extractErrorMessage(err);
  const match = msg.match(
    /(?:retry\s*(?:in|after)\s*|retryDelay["']?\s*[:=]\s*["']?)(\d+(?:\.\d+)?)\s*(s|sec|seconds?)?/i
  );
  if (match) {
    const parsed = Math.ceil(Number(match[1]));
    if (Number.isFinite(parsed) && parsed >= 2 && parsed <= 180) {
      return parsed;
    }
  }
  return 20;
}

function isDailyQuotaMessage(msg: string): boolean {
  return /GenerateRequestsPerDayPerProjectPerModel|requests per day|daily limit|per_day|RPD/i.test(
    msg
  );
}

function isInvalidApiKeyError(err: unknown, status: number): boolean {
  const msg = extractErrorMessage(err);
  if (status === 401) return true;
  if (
    /API_KEY_INVALID|API key not valid|API key expired|invalid.*api.?key|API_KEY_SERVICE_BLOCKED/i.test(
      msg
    )
  ) {
    return true;
  }
  return status === 403 && /api.?key|permission|denied|unauthorized/i.test(msg);
}

function isModelNotFoundError(err: unknown, status: number): boolean {
  if (status === 404) return true;
  const msg = extractErrorMessage(err);
  return /model.*not found|models\/[^\s]+.*not found|not supported for generateContent|\bNOT_FOUND\b/i.test(
    msg
  );
}

function isOverloadedError(err: unknown, status: number): boolean {
  if (status === 503) return true;
  const msg = extractErrorMessage(err);
  return /\b503\b|UNAVAILABLE|overloaded|high demand|service unavailable|try again later/i.test(msg);
}

function isTimeoutError(err: unknown, status: number): boolean {
  if (status === 504 || status === 408) return true;
  const msg = extractErrorMessage(err);
  if (err instanceof Error && err.name === 'AbortError') return true;
  return /DEADLINE_EXCEEDED|zaman aşımı|timed out|timeout|aborted/i.test(msg);
}

function isSystemInstructionUnsupportedError(err: unknown, status: number): boolean {
  if (status !== 400) return false;
  const msg = extractErrorMessage(err);
  return /developer instruction is not enabled|system.?instruction.*not supported/i.test(msg);
}

function isThinkingConfigUnsupportedError(err: unknown, status: number): boolean {
  if (status !== 400) return false;
  const msg = extractErrorMessage(err);
  return /thinking.?config|thinking.?budget|thinking.?level|budget.*not.*supported|unsupported.*thinking/i.test(
    msg
  );
}

function isSafetySettingsUnsupportedError(err: unknown, status: number): boolean {
  if (status !== 400) return false;
  const msg = extractErrorMessage(err);
  return /safety.?settings?|harm.?category|block.?threshold|BLOCK_NONE|HARM_CATEGORY/i.test(msg);
}

function isGenericInvalidArgumentError(err: unknown, status: number): boolean {
  if (status !== 400) return false;
  const msg = extractErrorMessage(err);
  return /INVALID_ARGUMENT|unsupported|unknown field|invalid value/i.test(msg);
}

function classifyGeminiError(err: unknown, model: string): TranslationServiceError {
  if (err instanceof TranslationServiceError) {
    return err;
  }

  const status = extractHttpStatus(err);
  const rawFull = extractErrorMessage(err) || 'Bilinmeyen Google AI API hatası';
  const rawShort = sanitizeRawGoogleMessage(rawFull) || 'Bilinmeyen Google AI API hatası';
  const detail = sanitizeTechnicalDetail(`[${model}] ${status ? `HTTP ${status}: ` : ''}${rawShort}`);

  if (isInvalidApiKeyError(err, status)) {
    return new TranslationServiceError({
      code: 'INVALID_KEY',
      httpStatus: status === 401 ? 401 : 403,
      message: 'Gemini API anahtarı geçersiz veya yetkisiz. Ayarlar > API Yönetimi bölümünü kontrol edin.',
      detail,
      rawMessage: rawShort,
    });
  }

  if (isOverloadedError(err, status)) {
    return new TranslationServiceError({
      code: 'OVERLOADED',
      httpStatus: 503,
      message: 'Google AI sunucuları şu anda aşırı yoğun (503).',
      detail,
      rawMessage: rawShort,
    });
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(rawFull)) {
    const retryAfterSec = parseRetryAfterSec(err);
    const isDailyQuota = isDailyQuotaMessage(rawFull);
    return new TranslationServiceError({
      code: 'RATE_LIMIT',
      httpStatus: 429,
      message: isDailyQuota
        ? 'Gemini API günlük kullanım kotası doldu.'
        : `Gemini API hız limiti (429) aşıldı. ${retryAfterSec} sn sonra tekrar denenebilir.`,
      detail,
      rawMessage: rawShort,
      retryAfterSec,
      isDailyQuota,
    });
  }

  if (isModelNotFoundError(err, status)) {
    return new TranslationServiceError({
      code: 'MODEL_NOT_FOUND',
      httpStatus: 404,
      message: `Model (${model}) bulunamadı veya erişilemiyor (404).`,
      detail,
      rawMessage: rawShort,
    });
  }

  if (isTimeoutError(err, status)) {
    return new TranslationServiceError({
      code: 'TIMEOUT',
      httpStatus: 504,
      message: `Model (${model}) zaman aşımına uğradı.`,
      detail,
      rawMessage: rawShort,
    });
  }

  if (/SAFETY|PROHIBITED_CONTENT|BLOCKLIST|RECITATION|HARM_CATEGORY/i.test(rawFull)) {
    return new TranslationServiceError({
      code: 'SAFETY_BLOCK',
      httpStatus: 422,
      message: 'Bu metin parçası güvenlik filtresi tarafından engellendi.',
      detail,
      rawMessage: rawShort,
    });
  }

  if (status === 400) {
    return new TranslationServiceError({
      code: 'BAD_REQUEST',
      httpStatus: 400,
      message: `Model (${model}) isteği geçersiz parametre nedeniyle reddetti (400).`,
      detail,
      rawMessage: rawShort,
    });
  }

  return new TranslationServiceError({
    code: 'SERVER_ERROR',
    httpStatus: status >= 400 && status < 600 ? status : 502,
    message: 'Google AI çeviri servisiyle iletişim sırasında teknik bir hata oluştu.',
    detail,
    rawMessage: rawShort,
  });
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseModelNumericVersion(name: string): number {
  const match = name.match(/^(?:gemini|gemma)-(\d+)(?:\.(\d+))?/);
  if (match) {
    const major = Number(match[1]);
    const minor = match[2] ? Number(match[2]) : 0;
    if (Number.isFinite(major) && Number.isFinite(minor)) {
      return major + minor / 100;
    }
  }
  // Rank unversioned -latest aliases behind explicit current versioned models
  // so versioned models are preferred first and -latest 404s don't waste the top slot.
  if (name.endsWith('-latest')) {
    return 2.9;
  }
  return 0;
}

function parseGemmaParamBillions(name: string): number {
  const match = name.match(/-(\d+)b(?:-|$)/);
  return match ? Number(match[1]) : 0;
}

function stabilityScore(name: string): number {
  let score = 0;
  if (!name.includes('preview') && !name.includes('exp') && !name.includes('experimental')) {
    score += 3;
  }
  if (!/-\d{2}-\d{4}|-\d{4}|-\d{3}$/.test(name)) {
    score += 2;
  }
  if (name.endsWith('-latest')) {
    score -= 2;
  }
  return score;
}

function sortDiscoveredTextModels(rawModels: string[]): string[] {
  const unique = Array.from(new Set(rawModels.map(normalizeTranslationModelName))).filter(
    isValidTranslationModelName
  );

  const flashLite: string[] = [];
  const flash: string[] = [];
  const gemma: string[] = [];
  const otherGemini: string[] = [];

  for (const name of unique) {
    if (name.startsWith('gemma-')) {
      gemma.push(name);
    } else if (name.startsWith('gemini-') && name.includes('flash-lite')) {
      flashLite.push(name);
    } else if (name.startsWith('gemini-') && name.includes('flash')) {
      flash.push(name);
    } else if (name.startsWith('gemini-')) {
      otherGemini.push(name);
    }
  }

  const compareGemini = (a: string, b: string) => {
    const aLatest = a.endsWith('-latest') ? 1 : 0;
    const bLatest = b.endsWith('-latest') ? 1 : 0;
    if (aLatest !== bLatest) return aLatest - bLatest;
    const vDiff = parseModelNumericVersion(b) - parseModelNumericVersion(a);
    if (Math.abs(vDiff) > 1e-6) return vDiff;
    const sDiff = stabilityScore(b) - stabilityScore(a);
    if (sDiff !== 0) return sDiff;
    return a.length - b.length || a.localeCompare(b);
  };

  flashLite.sort(compareGemini);
  flash.sort(compareGemini);
  otherGemini.sort((a, b) => {
    const aHyd = a.includes('hydrogen') ? 1 : 0;
    const bHyd = b.includes('hydrogen') ? 1 : 0;
    if (aHyd !== bHyd) return bHyd - aHyd;
    return compareGemini(a, b);
  });

  gemma.sort((a, b) => {
    // Prefer instruct (-it) models over base models
    const aIt = a.endsWith('-it') || a.includes('-it-') ? 1 : 0;
    const bIt = b.endsWith('-it') || b.includes('-it-') ? 1 : 0;
    if (aIt !== bIt) return bIt - aIt;

    // Prefer fast, reliable, low-congestion Gemma instruct tiers across 3.x and 4.x
    const preferredOrder = [
      'gemma-3-27b-it',
      'gemma-3-12b-it',
      'gemma-3-4b-it',
    ];
    const idxA = preferredOrder.indexOf(a);
    const idxB = preferredOrder.indexOf(b);
    if (idxA !== -1 || idxB !== -1) {
      if (idxA === -1) {
        // Place newer gemma-4-* instruct models right alongside top gemma-3-* models
        const vA = parseModelNumericVersion(a);
        return vA >= 4 ? -1 : 1;
      }
      if (idxB === -1) {
        const vB = parseModelNumericVersion(b);
        return vB >= 4 ? 1 : -1;
      }
      return idxA - idxB;
    }

    const vDiff = parseModelNumericVersion(b) - parseModelNumericVersion(a);
    if (Math.abs(vDiff) > 1e-6) return vDiff;

    const pDiff = parseGemmaParamBillions(b) - parseGemmaParamBillions(a);
    if (pDiff !== 0) return pDiff;

    return a.localeCompare(b);
  });

  // Interleave across distinct capacity pools so the top 10 models cover:
  // Flash-Lite -> Flash -> diverse Gemma instruct models (including smaller fast 12b/4b & gemma-4) -> remaining Flash -> other Gemini.
  const ordered: string[] = [];
  const pushUnique = (name?: string) => {
    if (name && !ordered.includes(name)) {
      ordered.push(name);
    }
  };

  const flashFamilyInterleaved: string[] = [];
  const maxFlashPairs = Math.max(flashLite.length, flash.length);
  for (let i = 0; i < maxFlashPairs; i++) {
    if (flashLite[i]) flashFamilyInterleaved.push(flashLite[i]);
    if (flash[i]) flashFamilyInterleaved.push(flash[i]);
  }

  // Slots 1-3: newest versioned Flash-Lite & Flash models
  for (const m of flashFamilyInterleaved.slice(0, 3)) {
    pushUnique(m);
  }
  // Slots 4-7: diverse Gemma instruct models (e.g. gemma-4-*, gemma-3-27b-it, gemma-3-12b-it, gemma-3-4b-it)
  for (const m of gemma.slice(0, 4)) {
    pushUnique(m);
  }
  // Next slots: remaining Flash-Lite & Flash models
  for (const m of flashFamilyInterleaved.slice(3)) {
    pushUnique(m);
  }
  // Remaining Gemma models
  for (const m of gemma.slice(4)) {
    pushUnique(m);
  }
  // Other eligible Gemini text models
  for (const m of otherGemini) {
    pushUnique(m);
  }

  return ordered;
}

interface GoogleModelListResponse {
  models?: Array<{
    name?: unknown;
    supportedGenerationMethods?: unknown;
  }>;
  nextPageToken?: unknown;
  error?: {
    code?: unknown;
    message?: unknown;
    status?: unknown;
  };
}

export async function discoverAvailableTextModels(
  apiKey: string,
  options?: { forceRefresh?: boolean }
): Promise<string[]> {
  const keyHash = hashApiKeyForCache(apiKey);
  const now = Date.now();

  if (!options?.forceRefresh) {
    const cached = discoveryCache.get(keyHash);
    if (cached && now < cached.expiresAt && cached.models.length > 0) {
      return cached.models.slice();
    }
  }

  const collected: string[] = [];
  let pageToken = '';

  try {
    for (let page = 0; page < 3; page++) {
      const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
      url.searchParams.set('key', apiKey);
      url.searchParams.set('pageSize', '100');
      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), MODEL_DISCOVERY_TIMEOUT_MS_V2);

      let res: Response;
      try {
        res = await fetch(url.toString(), {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'aistudio-build',
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      const body = (await res.json().catch(() => ({}))) as GoogleModelListResponse;

      if (!res.ok) {
        const rawErrMsg =
          typeof body?.error?.message === 'string'
            ? body.error.message
            : `HTTP ${res.status}`;
        if (
          res.status === 401 ||
          res.status === 403 ||
          (res.status === 400 && /API_KEY_INVALID|API key not valid|API key expired/i.test(rawErrMsg))
        ) {
          throw new TranslationServiceError({
            code: 'INVALID_KEY',
            httpStatus: res.status === 401 ? 401 : 403,
            message: 'Gemini API anahtarı geçersiz veya yetkisiz. Ayarlar > API Yönetimi bölümünü kontrol edin.',
            detail: `Model keşfi reddedildi (HTTP ${res.status}): ${sanitizeRawGoogleMessage(rawErrMsg)}`,
            rawMessage: rawErrMsg,
          });
        }
        throw new Error(`Model discovery HTTP ${res.status}: ${rawErrMsg}`);
      }

      const items = Array.isArray(body.models) ? body.models : [];
      for (const item of items) {
        const rawName = typeof item?.name === 'string' ? item.name : '';
        const methods = Array.isArray(item?.supportedGenerationMethods)
          ? item.supportedGenerationMethods
          : [];
        if (!methods.includes('generateContent')) continue;
        const normalized = normalizeTranslationModelName(rawName);
        if (isValidTranslationModelName(normalized)) {
          collected.push(normalized);
        }
      }

      const nextToken = typeof body.nextPageToken === 'string' ? body.nextPageToken.trim() : '';
      if (!nextToken) break;
      pageToken = nextToken;
    }

    const sorted = sortDiscoveredTextModels(collected);
    if (sorted.length > 0) {
      pruneMapIfLarge(discoveryCache, 50, (entry) => Date.now() >= entry.expiresAt);
      discoveryCache.set(keyHash, {
        models: sorted,
        expiresAt: Date.now() + MODEL_DISCOVERY_CACHE_TTL_MS,
      });
      return sorted.slice();
    }
  } catch (err) {
    if (err instanceof TranslationServiceError && err.code === 'INVALID_KEY') {
      throw err;
    }
    const cached = discoveryCache.get(keyHash);
    if (cached && cached.models.length > 0) {
      return cached.models.slice();
    }
  }

  return [...EMERGENCY_DISCOVERY_FALLBACK_MODELS];
}

interface ModelAttemptFailure {
  model: string;
  error: TranslationServiceError;
}

function formatModelAttemptSummary(attempts: ModelAttemptFailure[]): string {
  return attempts
    .map(({ model, error }) => {
      const statusLabel =
        error.httpStatus >= 400 ? `${error.code} (${error.httpStatus})` : error.code;
      const snippet = error.rawMessage ? `: ${error.rawMessage.slice(0, 110)}` : '';
      return `${model} -> ${statusLabel}${snippet}`;
    })
    .join(' | ');
}

function buildExhaustedChainError(
  attempts: ModelAttemptFailure[],
  fallbackMessage: string
): TranslationServiceError {
  if (attempts.length === 0) {
    return new TranslationServiceError({
      code: 'SERVER_ERROR',
      httpStatus: 502,
      message: fallbackMessage,
      detail: 'Exhausted dynamic model pool without result',
    });
  }

  const summary = formatModelAttemptSummary(attempts);

  // If ANY model returned 503 OVERLOADED, classify as OVERLOADED so client runs smooth countdown retries.
  const overloadedAttempts = attempts.filter((a) => a.error.code === 'OVERLOADED');
  if (overloadedAttempts.length > 0) {
    return new TranslationServiceError({
      code: 'OVERLOADED',
      httpStatus: 503,
      message: 'Google AI sunucuları şu anda aşırı yoğun (503). Otomatik tekrar denenecek.',
      detail: summary,
      rawMessage: overloadedAttempts[0].error.rawMessage,
    });
  }

  // If ANY model returned 429 RATE_LIMIT, classify as RATE_LIMIT for key rotation / cooldown.
  const rateLimitAttempts = attempts.filter((a) => a.error.code === 'RATE_LIMIT');
  if (rateLimitAttempts.length > 0) {
    const isDailyQuota = rateLimitAttempts.every((a) => Boolean(a.error.isDailyQuota));
    const retryCandidates = rateLimitAttempts
      .map((a) => a.error.retryAfterSec)
      .filter((sec): sec is number => typeof sec === 'number' && Number.isFinite(sec) && sec > 0);
    const retryAfterSec = retryCandidates.length > 0 ? Math.min(...retryCandidates) : 20;

    return new TranslationServiceError({
      code: 'RATE_LIMIT',
      httpStatus: 429,
      message: isDailyQuota
        ? 'Gemini API günlük kullanım kotası doldu.'
        : `Gemini API hız limiti (429) aşıldı. ${retryAfterSec} sn sonra tekrar denenebilir.`,
      detail: summary,
      rawMessage: rateLimitAttempts[0].error.rawMessage,
      retryAfterSec,
      isDailyQuota,
    });
  }

  if (attempts.every((a) => a.error.code === 'MODEL_NOT_FOUND')) {
    return new TranslationServiceError({
      code: 'MODEL_NOT_FOUND',
      httpStatus: 404,
      message: 'Denenen hiçbir çeviri modeli erişilebilir değil (404).',
      detail: summary,
      rawMessage: attempts[0].error.rawMessage,
    });
  }

  const primaryFailure =
    [...attempts].reverse().find((a) => a.error.code !== 'MODEL_NOT_FOUND')?.error ||
    attempts[attempts.length - 1].error;

  return new TranslationServiceError({
    code: primaryFailure.code,
    httpStatus: primaryFailure.httpStatus,
    message: primaryFailure.message || fallbackMessage,
    detail: summary,
    rawMessage: primaryFailure.rawMessage,
    retryAfterSec: primaryFailure.retryAfterSec,
    isDailyQuota: primaryFailure.isDailyQuota,
  });
}

async function runWithAbortTimeout<T>(
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const timeoutErr = new TranslationServiceError({
        code: 'TIMEOUT',
        httpStatus: 504,
        message: `Google AI API ${Math.round(timeoutMs / 1000)} saniye içinde yanıt vermedi (Zaman aşımı).`,
        detail: `Request timeout after ${timeoutMs}ms`,
        rawMessage: `Timeout after ${Math.round(timeoutMs / 1000)}s`,
      });
      controller.abort(timeoutErr);
      reject(timeoutErr);
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation(controller.signal), timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

function buildCandidateModelsForExecution(
  apiKey: string,
  discoveredModels: string[],
  requestedModel?: string,
  maxCount = MAX_MODELS_PER_CHUNK_ATTEMPT
): string[] {
  const list: string[] = [];
  const normalizedReq =
    typeof requestedModel === 'string' && requestedModel.trim() && requestedModel.trim() !== 'auto'
      ? normalizeTranslationModelName(requestedModel)
      : '';

  if (normalizedReq && isValidTranslationModelName(normalizedReq)) {
    list.push(normalizedReq);
  }

  const activeDiscovered = discoveredModels.filter((m) => !isModelSkippedAsNotFound(apiKey, m));
  const pool = activeDiscovered.length > 0 ? activeDiscovered : discoveredModels;

  for (const model of pool) {
    if (!list.includes(model)) {
      list.push(model);
    }
    if (list.length >= maxCount) break;
  }

  // Ensure at least two diverse Gemma instruct models (including smaller fast tiers) are included if available
  const gemmaInPool = pool.filter((m) => m.startsWith('gemma-'));
  const desiredGemmaCount = Math.min(2, gemmaInPool.length);
  let currentGemmaCount = list.filter((m) => m.startsWith('gemma-')).length;
  for (const gemmaModel of gemmaInPool) {
    if (currentGemmaCount >= desiredGemmaCount) break;
    if (!list.includes(gemmaModel)) {
      if (list.length >= maxCount) {
        // Replace the last non-gemma model in the candidate window
        let replaceIdx = -1;
        for (let idx = list.length - 1; idx >= 1; idx--) {
          if (!list[idx].startsWith('gemma-')) {
            replaceIdx = idx;
            break;
          }
        }
        if (replaceIdx !== -1) {
          list[replaceIdx] = gemmaModel;
          currentGemmaCount++;
        }
      } else {
        list.push(gemmaModel);
        currentGemmaCount++;
      }
    }
  }

  return list;
}

function stripHtmlAndNoiseForTranslation(raw: string): string {
  if (!raw) return '';
  let text = String(raw)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(?:p|div|h[1-6]|blockquote|li|section|article)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<(?:hr)\b[^>]*\/?>/gi, '\n\n***\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r\n?/g, '\n');

  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text;
}

function buildSystemInstruction(
  style: TranslationStyleV2,
  glossary: GlossaryRuleV2[],
  withTitleLine: boolean,
  titleOnly: boolean,
  glossaryRules?: string
): string {
  const parts: string[] = [
    titleOnly
      ? 'Translate the chapter title to natural Turkish. Output ONLY the translated title on one line.'
      : 'Translate to natural Turkish. Keep exact line breaks and [[IMG_N]] tags. Output ONLY the translation, no notes.',
    STYLE_INSTRUCTIONS_V2[style],
  ];

  if (withTitleLine && !titleOnly) {
    parts.push('First line format: T: <translated title>, then blank line and translated body.');
  }

  if (glossary.length > 0) {
    const compactTerms = glossary
      .slice(0, 20)
      .map((r) => `${r.find}=${r.replaceWith}`)
      .join(', ');
    parts.push(`Terms: ${compactTerms}`);
  }

  const trimmedGlossaryRules = typeof glossaryRules === 'string' ? glossaryRules.trim() : '';
  if (trimmedGlossaryRules) {
    parts.push(trimmedGlossaryRules);
  }

  return parts.join('\n');
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```$/);
  return fenced ? fenced[1].trim() : trimmed;
}

function cleanParsedTitle(rawTitle: string): string {
  return rawTitle
    .trim()
    .replace(/^(?:T|Title|Başlık)\s*:\s*/i, '')
    .replace(/^["'«]+|["'»]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTitleAndBody(rawOutput: string): {
  translatedTitle: string | null;
  translatedText: string;
} {
  const cleaned = stripCodeFences(rawOutput).replace(/\r\n?/g, '\n').trim();

  // Primary lightweight format: first line "T: <title>", followed by body
  const tLineMatch = cleaned.match(/^(?:T|Title|Başlık)\s*:\s*([^\n]+)\n+([\s\S]+)$/i);
  if (tLineMatch) {
    const titlePart = cleanParsedTitle(tLineMatch[1]);
    const bodyPart = tLineMatch[2].trim();
    if (bodyPart) {
      return {
        translatedTitle: titlePart || null,
        translatedText: bodyPart,
      };
    }
  }

  // Backward-compatible marker fallback
  const titleIdx = cleaned.indexOf('<<<TITLE>>>');
  const bodyIdx = cleaned.indexOf('<<<BODY>>>');
  if (titleIdx !== -1 && bodyIdx !== -1 && bodyIdx > titleIdx) {
    const titlePart = cleanParsedTitle(
      cleaned.slice(titleIdx + '<<<TITLE>>>'.length, bodyIdx)
    );
    const bodyPart = cleaned.slice(bodyIdx + '<<<BODY>>>'.length).trim();
    return {
      translatedTitle: titlePart || null,
      translatedText: bodyPart,
    };
  }

  // Safe fallback if model dropped "T:" prefix but kept a clear standalone heading before a blank line
  const blankSplitIdx = cleaned.indexOf('\n\n');
  if (blankSplitIdx > 0 && blankSplitIdx <= 140) {
    const firstLine = cleaned.slice(0, blankSplitIdx).trim();
    const rest = cleaned.slice(blankSplitIdx + 2).trim();
    if (
      rest.length > 0 &&
      !firstLine.includes('\n') &&
      /^(?:Bölüm|Kısım|Prolog|Önsöz|Epilog|Chapter|Part)\b/i.test(firstLine)
    ) {
      return {
        translatedTitle: cleanParsedTitle(firstLine) || null,
        translatedText: rest,
      };
    }
  }

  return {
    translatedTitle: null,
    translatedText: cleaned,
  };
}

function inspectCandidateSafetyOrEmpty(
  response: {
    text?: string;
    promptFeedback?: { blockReason?: string };
    candidates?: Array<{ finishReason?: string }>;
  },
  model: string
): string {
  const promptBlock = response?.promptFeedback?.blockReason;
  if (promptBlock && promptBlock !== 'BLOCK_REASON_UNSPECIFIED') {
    throw new TranslationServiceError({
      code: 'SAFETY_BLOCK',
      httpStatus: 422,
      message: 'Metin parçası güvenlik politikası nedeniyle engellendi.',
      detail: `[${model}] promptFeedback.blockReason=${promptBlock}`,
      rawMessage: `promptFeedback.blockReason=${promptBlock}`,
    });
  }

  const finishReason = response?.candidates?.[0]?.finishReason;
  if (
    finishReason &&
    ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'].includes(finishReason)
  ) {
    throw new TranslationServiceError({
      code: 'SAFETY_BLOCK',
      httpStatus: 422,
      message: 'Metin parçası güvenlik filtresine takıldı.',
      detail: `[${model}] candidate.finishReason=${finishReason}`,
      rawMessage: `candidate.finishReason=${finishReason}`,
    });
  }

  const text = (response?.text ?? '').trim();
  if (!text) {
    throw new TranslationServiceError({
      code: 'EMPTY_RESPONSE',
      httpStatus: 502,
      message: 'Model boş çeviri yanıtı döndürdü.',
      detail: `[${model}] Empty text output (finishReason=${finishReason || 'UNKNOWN'})`,
      rawMessage: `Empty output (finishReason=${finishReason || 'UNKNOWN'})`,
    });
  }

  return text;
}

function selectSafetyFallbackModels(
  apiKey: string,
  discoveredModels: string[],
  alreadyTried: Set<string>,
  maxCount = MAX_SAFETY_FALLBACK_MODELS
): string[] {
  const activePool = discoveredModels.filter(
    (m) => !alreadyTried.has(m) && !isModelSkippedAsNotFound(apiKey, m)
  );
  const pool =
    activePool.length > 0
      ? activePool
      : discoveredModels.filter((m) => !alreadyTried.has(m));

  const picked: string[] = [];
  const pushUnique = (model: string) => {
    if (picked.length < maxCount && !picked.includes(model) && !alreadyTried.has(model)) {
      picked.push(model);
    }
  };

  // Priority 1: gemma-* family (e.g. gemma-3-27b-it, gemma-3-12b-it, or first active gemma-*)
  const gemmaCandidates = pool.filter((m) => m.startsWith('gemma-'));
  const preferredGemma = ['gemma-3-27b-it', 'gemma-3-12b-it'];
  for (const pref of preferredGemma) {
    if (gemmaCandidates.includes(pref)) {
      pushUnique(pref);
    }
  }
  for (const gemma of gemmaCandidates) {
    pushUnique(gemma);
    if (picked.length >= maxCount) return picked;
  }

  // Priority 2: another distinct gemini-* model if fewer than 2 gemma-* models are available
  for (const other of pool) {
    if (!other.startsWith('gemma-')) {
      pushUnique(other);
      if (picked.length >= maxCount) return picked;
    }
  }

  return picked;
}

async function generateTranslationWithModel(params: {
  ai: GoogleGenAI;
  model: string;
  systemInstruction: string;
  userContents: string;
  timeoutMs: number;
}): Promise<{
  text?: string;
  promptFeedback?: { blockReason?: string };
  candidates?: Array<{ finishReason?: string }>;
}> {
  const { ai, model, systemInstruction, userContents, timeoutMs } = params;
  const isGemma = model.startsWith('gemma-');
  const isGemini4 = model.startsWith('gemini-4-');

  const callApi = (
    inlineSystemPrompt: boolean,
    includeThinkingZero: boolean,
    includeSafetySettings: boolean
  ) =>
    runWithAbortTimeout(timeoutMs, (abortSignal) => {
      const contents = inlineSystemPrompt
        ? `${systemInstruction}\n\n${userContents}`
        : userContents;
      const config: {
        abortSignal: AbortSignal;
        systemInstruction?: string;
        temperature?: number;
        thinkingConfig?: { thinkingBudget: number };
        safetySettings?: SafetySetting[];
      } = {
        abortSignal,
        ...(inlineSystemPrompt ? {} : { systemInstruction }),
        ...(isGemini4 ? {} : { temperature: 0.3 }),
        ...(includeThinkingZero ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
        ...(includeSafetySettings ? { safetySettings: TRANSLATION_SAFETY_SETTINGS } : {}),
      };

      return ai.models.generateContent({
        model,
        contents,
        config,
      });
    });

  let useInlineSystem = isGemma;
  let useThinkingZero = !isGemma && shouldDisableThinkingForModel(model);
  let useSafetySettings = !isGemma && shouldUseSafetySettingsForModel(model);

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await callApi(useInlineSystem, useThinkingZero, useSafetySettings);
    } catch (err) {
      const status = extractHttpStatus(err);
      if (useThinkingZero && status === 400 && isThinkingConfigUnsupportedError(err, status)) {
        markModelNoThinking(model);
        useThinkingZero = false;
        continue;
      }
      if (useSafetySettings && status === 400 && isSafetySettingsUnsupportedError(err, status)) {
        markModelNoSafetySettings(model);
        useSafetySettings = false;
        continue;
      }
      if (!useInlineSystem && isSystemInstructionUnsupportedError(err, status)) {
        useInlineSystem = true;
        continue;
      }
      // Safe fallback for generic 400 INVALID_ARGUMENT when optional config flags are enabled
      if (status === 400 && isGenericInvalidArgumentError(err, status)) {
        if (useSafetySettings) {
          markModelNoSafetySettings(model);
          useSafetySettings = false;
          continue;
        }
        if (useThinkingZero) {
          markModelNoThinking(model);
          useThinkingZero = false;
          continue;
        }
      }
      throw err;
    }
  }

  return callApi(useInlineSystem, false, false);
}

export async function translateChunkV2(
  input: TranslateChunkInputV2
): Promise<TranslateChunkResultV2> {
  const style = normalizeTranslationStyleV2(input.style);
  const glossary = sanitizeGlossaryRulesV2(input.glossary);
  const titleOnly = Boolean(input.titleOnly);
  const cleanText =
    typeof input.text === 'string' ? stripHtmlAndNoiseForTranslation(input.text) : '';
  const cleanTitle =
    typeof input.title === 'string'
      ? stripHtmlAndNoiseForTranslation(input.title).replace(/\n+/g, ' ').trim().slice(0, 300)
      : '';
  const cleanContext =
    typeof input.chapterContext === 'string'
      ? input.chapterContext.replace(/\s+/g, ' ').trim().slice(0, 140)
      : '';

  if (titleOnly) {
    if (!cleanTitle) {
      throw new TranslationServiceError({
        code: 'BAD_REQUEST',
        httpStatus: 400,
        message: 'Çevrilecek bölüm başlığı boş olamaz.',
        detail: 'Missing title for titleOnly translation request',
      });
    }
  } else {
    if (!cleanText) {
      throw new TranslationServiceError({
        code: 'BAD_REQUEST',
        httpStatus: 400,
        message: 'Çevrilecek metin parçası boş olamaz.',
        detail: 'Empty text payload',
      });
    }
    if (cleanText.length > MAX_CHUNK_CHARS_V2) {
      throw new TranslationServiceError({
        code: 'BAD_REQUEST',
        httpStatus: 413,
        message: `Tek parça en fazla ${MAX_CHUNK_CHARS_V2} karakter olabilir.`,
        detail: `Chunk length ${cleanText.length} exceeds max ${MAX_CHUNK_CHARS_V2}`,
      });
    }
  }

  const withTitleLine = !titleOnly && cleanTitle.length > 0;
  const cleanGlossaryRules =
    typeof input.glossaryRules === 'string' ? input.glossaryRules.trim().slice(0, 4500) : '';
  const systemInstruction = buildSystemInstruction(
    style,
    glossary,
    withTitleLine,
    titleOnly,
    cleanGlossaryRules || undefined
  );

  const userParts: string[] = [];
  if (cleanContext) {
    userParts.push(`Ctx: ${cleanContext}`);
  }
  if (titleOnly) {
    userParts.push(cleanTitle);
  } else if (withTitleLine) {
    userParts.push(`T: ${cleanTitle}\n\n${cleanText}`);
  } else {
    userParts.push(cleanText);
  }
  const userContents = userParts.join('\n\n');

  const discoveredModels = await discoverAvailableTextModels(input.apiKey);
  const models = buildCandidateModelsForExecution(
    input.apiKey,
    discoveredModels,
    input.model,
    MAX_MODELS_PER_CHUNK_ATTEMPT
  );

  const ai = new GoogleGenAI({
    apiKey: input.apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const attemptLogs: ModelAttemptFailure[] = [];
  const triedModels = new Set<string>();
  const overallStartedAt = Date.now();

  const formatSuccessOutput = (
    rawText: string,
    model: string,
    latencyMs: number
  ): TranslateChunkResultV2 => {
    if (titleOnly) {
      const cleanedTitle = cleanParsedTitle(
        stripCodeFences(rawText)
          .replace(/^<<<TITLE>>>\s*/i, '')
          .split(/\r?\n/)[0] || ''
      );
      return {
        translatedText: cleanedTitle || cleanTitle,
        translatedTitle: cleanedTitle || cleanTitle,
        usedModel: model,
        latencyMs,
      };
    }

    if (withTitleLine) {
      const parsed = parseTitleAndBody(rawText);
      if (!parsed.translatedText) {
        throw new TranslationServiceError({
          code: 'EMPTY_RESPONSE',
          httpStatus: 502,
          message: 'Model boş gövde yanıtı döndürdü.',
          detail: `[${model}] Missing body content after title line`,
          rawMessage: 'Missing body content after title line',
        });
      }
      return {
        translatedText: parsed.translatedText,
        translatedTitle: parsed.translatedTitle,
        usedModel: model,
        latencyMs,
      };
    }

    return {
      translatedText: stripCodeFences(rawText),
      translatedTitle: null,
      usedModel: model,
      latencyMs,
    };
  };

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const elapsedTotal = Date.now() - overallStartedAt;
    if (i > 0 && elapsedTotal >= GEMINI_CHUNK_TOTAL_BUDGET_MS_V2) {
      break;
    }

    triedModels.add(model);
    let retried503 = false;

    while (true) {
      const remainingBudget = GEMINI_CHUNK_TOTAL_BUDGET_MS_V2 - (Date.now() - overallStartedAt);
      const attemptTimeoutMs = Math.max(
        10_000,
        Math.min(GEMINI_CHUNK_TIMEOUT_MS_V2, remainingBudget > 0 ? remainingBudget : 10_000)
      );
      const startedAt = Date.now();

      try {
        const response = await generateTranslationWithModel({
          ai,
          model,
          systemInstruction,
          userContents,
          timeoutMs: attemptTimeoutMs,
        });

        const rawText = inspectCandidateSafetyOrEmpty(response, model);
        const latencyMs = Math.max(1, Date.now() - startedAt);
        return formatSuccessOutput(rawText, model, latencyMs);
      } catch (err) {
        const classified = classifyGeminiError(err, model);

        // Never fall back across models on invalid key
        if (classified.code === 'INVALID_KEY') {
          throw classified;
        }

        // On SAFETY_BLOCK: try up to 2 alternative active models (preferring gemma-*, else other gemini-*)
        if (classified.code === 'SAFETY_BLOCK') {
          attemptLogs.push({ model, error: classified });

          const safetyFallbacks = selectSafetyFallbackModels(
            input.apiKey,
            discoveredModels,
            triedModels,
            MAX_SAFETY_FALLBACK_MODELS
          );

          for (const fallbackModel of safetyFallbacks) {
            const elapsed = Date.now() - overallStartedAt;
            if (elapsed >= GEMINI_CHUNK_TOTAL_BUDGET_MS_V2) {
              break;
            }
            triedModels.add(fallbackModel);
            const fallbackRemaining = GEMINI_CHUNK_TOTAL_BUDGET_MS_V2 - elapsed;
            const fallbackTimeoutMs = Math.max(
              10_000,
              Math.min(GEMINI_CHUNK_TIMEOUT_MS_V2, fallbackRemaining > 0 ? fallbackRemaining : 10_000)
            );
            const fallbackStart = Date.now();
            try {
              const fbResponse = await generateTranslationWithModel({
                ai,
                model: fallbackModel,
                systemInstruction,
                userContents,
                timeoutMs: fallbackTimeoutMs,
              });
              const fbRawText = inspectCandidateSafetyOrEmpty(fbResponse, fallbackModel);
              const fbLatencyMs = Math.max(1, Date.now() - fallbackStart);
              return formatSuccessOutput(fbRawText, fallbackModel, fbLatencyMs);
            } catch (fbErr) {
              const fbClassified = classifyGeminiError(fbErr, fallbackModel);
              if (fbClassified.code === 'INVALID_KEY') {
                throw fbClassified;
              }
              if (fbClassified.code === 'MODEL_NOT_FOUND') {
                markModelNotFound(input.apiKey, fallbackModel);
              }
              attemptLogs.push({ model: fallbackModel, error: fbClassified });
            }
          }

          // All tried safety fallback models also failed -> return SAFETY_BLOCK cleanly so client isolates paragraph
          throw new TranslationServiceError({
            code: 'SAFETY_BLOCK',
            httpStatus: 422,
            message: classified.message || 'Metin parçası güvenlik filtresine takıldı.',
            detail: formatModelAttemptSummary(attemptLogs),
            rawMessage: classified.rawMessage,
          });
        }

        // On 503 OVERLOADED: retry the same model ONCE after 2s, then immediately jump to next model
        if (classified.code === 'OVERLOADED' && !retried503) {
          const timeLeft = GEMINI_CHUNK_TOTAL_BUDGET_MS_V2 - (Date.now() - overallStartedAt);
          if (timeLeft > OVERLOADED_SINGLE_RETRY_DELAY_MS + 4_000) {
            retried503 = true;
            await sleepMs(OVERLOADED_SINGLE_RETRY_DELAY_MS);
            continue;
          }
        }

        if (classified.code === 'MODEL_NOT_FOUND') {
          markModelNotFound(input.apiKey, model);
        }

        attemptLogs.push({ model, error: classified });
        break;
      }
    }
  }

  throw buildExhaustedChainError(
    attemptLogs,
    'Çeviri isteği mevcut tüm modellerde başarısız oldu.'
  );
}

export async function testTranslationConnectionV2(options: {
  apiKey: string;
  model?: string;
}): Promise<TestConnectionResultV2> {
  const overallStart = Date.now();
  const availableModels = await discoverAvailableTextModels(options.apiKey, {
    forceRefresh: true,
  });

  const probeModels = buildCandidateModelsForExecution(
    options.apiKey,
    availableModels,
    options.model,
    MAX_MODELS_PER_TEST_PROBE
  );

  const ai = new GoogleGenAI({
    apiKey: options.apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const diagnostics: ModelProbeDiagnosticV2[] = [];
  const attemptLogs: ModelAttemptFailure[] = [];

  for (const model of probeModels) {
    const startedAt = Date.now();
    const isGemini4 = model.startsWith('gemini-4-');
    try {
      const runProbe = (includeThinkingZero: boolean) =>
        runWithAbortTimeout(GEMINI_TEST_PROBE_TIMEOUT_MS_V2, (abortSignal) =>
          ai.models.generateContent({
            model,
            contents: 'Translate "Hello" to Turkish. One word only.',
            config: {
              abortSignal,
              ...(isGemini4 ? {} : { temperature: 0 }),
              ...(includeThinkingZero ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
            },
          })
        );

      const tryThinkingZero = shouldDisableThinkingForModel(model);
      let response;
      try {
        response = await runProbe(tryThinkingZero);
      } catch (probeErr) {
        const status = extractHttpStatus(probeErr);
        if (tryThinkingZero && status === 400 && isThinkingConfigUnsupportedError(probeErr, status)) {
          markModelNoThinking(model);
          response = await runProbe(false);
        } else {
          throw probeErr;
        }
      }
      inspectCandidateSafetyOrEmpty(response, model);
      const latencyMs = Math.max(1, Date.now() - startedAt);
      diagnostics.push({
        model,
        status: 200,
        message: `OK (${latencyMs} ms)`,
      });

      return {
        ok: true,
        httpStatus: 200,
        workingModel: model,
        model,
        latencyMs,
        availableModels,
        diagnostics,
      };
    } catch (err) {
      const classified = classifyGeminiError(err, model);
      attemptLogs.push({ model, error: classified });

      if (classified.code === 'MODEL_NOT_FOUND') {
        markModelNotFound(options.apiKey, model);
      }

      diagnostics.push({
        model,
        status: classified.httpStatus >= 400 ? classified.httpStatus : classified.code,
        message: classified.rawMessage || classified.message,
      });

      if (classified.code === 'INVALID_KEY') {
        return {
          ok: false,
          httpStatus: classified.httpStatus,
          workingModel: null,
          latencyMs: Math.max(1, Date.now() - overallStart),
          availableModels,
          diagnostics,
          code: classified.code,
          error: classified.message,
          detail: classified.detail,
        };
      }
    }
  }

  const exhausted = buildExhaustedChainError(
    attemptLogs,
    'Test edilen hiçbir model yanıt veremedi.'
  );

  return {
    ok: false,
    httpStatus: exhausted.httpStatus,
    workingModel: null,
    latencyMs: Math.max(1, Date.now() - overallStart),
    availableModels,
    diagnostics,
    code: exhausted.code,
    error: exhausted.message,
    detail: exhausted.detail,
    retryAfterSec: exhausted.retryAfterSec,
    isDailyQuota: exhausted.isDailyQuota,
  };
}

export type ExtractedGlossaryCategoryV2 = 'character' | 'skill' | 'title' | 'place' | 'other';

export interface ExtractedGlossaryTermV2 {
  original: string;
  translated: string;
  category: ExtractedGlossaryCategoryV2;
}

export interface ExtractGlossaryInputV2 {
  apiKey: string;
  originalText: string;
  translatedText?: string;
  existingOriginals?: string[];
  model?: string;
}

export interface ExtractGlossaryResultV2 {
  terms: ExtractedGlossaryTermV2[];
  usedModel: string;
  latencyMs: number;
}

const VALID_GLOSSARY_CATEGORIES_V2 = new Set<ExtractedGlossaryCategoryV2>([
  'character',
  'skill',
  'title',
  'place',
  'other',
]);

function normalizeGlossaryCategoryV2(raw: unknown): ExtractedGlossaryCategoryV2 {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (VALID_GLOSSARY_CATEGORIES_V2.has(val as ExtractedGlossaryCategoryV2)) {
    return val as ExtractedGlossaryCategoryV2;
  }
  if (val.includes('char') || val.includes('karakter') || val.includes('person') || val.includes('name')) {
    return 'character';
  }
  if (val.includes('skill') || val.includes('yetenek') || val.includes('tech') || val.includes('spell') || val.includes('magic')) {
    return 'skill';
  }
  if (val.includes('title') || val.includes('unvan') || val.includes('rank') || val.includes('realm') || val.includes('level')) {
    return 'title';
  }
  if (val.includes('place') || val.includes('mek') || val.includes('loc') || val.includes('sect') || val.includes('clan') || val.includes('guild') || val.includes('world')) {
    return 'place';
  }
  return 'other';
}

function parseResilientGlossaryJsonV2(rawOutput: string): ExtractedGlossaryTermV2[] {
  if (!rawOutput || typeof rawOutput !== 'string') return [];

  const cleaned = stripCodeFences(rawOutput).trim();
  const candidates: string[] = [cleaned];
  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    candidates.push(cleaned.slice(firstBracket, lastBracket + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { terms?: unknown[] }).terms)
          ? (parsed as { terms: unknown[] }).terms
          : null;
      if (!arr) continue;

      const seen = new Set<string>();
      const out: ExtractedGlossaryTermV2[] = [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const original = String(rec.original ?? rec.source ?? rec.term ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 100);
        const translated = String(rec.translated ?? rec.turkish ?? rec.target ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
        if (original.length < 2 || translated.length < 1) continue;
        const key = original.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          original,
          translated,
          category: normalizeGlossaryCategoryV2(rec.category),
        });
        if (out.length >= 35) break;
      }
      return out;
    } catch {
      // Try next candidate
    }
  }
  return [];
}

/**
 * Completely isolated glossary term extraction helper.
 * Never alters translation prompts or throws parse failures.
 */
export async function extractGlossaryTermsV2(
  input: ExtractGlossaryInputV2
): Promise<ExtractGlossaryResultV2> {
  const startedAt = Date.now();
  const cleanOriginal = stripHtmlAndNoiseForTranslation(input.originalText || '').slice(0, 4200);
  const cleanTranslated = input.translatedText
    ? stripHtmlAndNoiseForTranslation(input.translatedText).slice(0, 4200)
    : '';

  if (!cleanOriginal) {
    return { terms: [], usedModel: 'none', latencyMs: 1 };
  }

  const existingList = Array.isArray(input.existingOriginals)
    ? input.existingOriginals
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean)
        .slice(0, 100)
    : [];

  const systemInstruction = [
    'Sen bir web roman (light novel / fantastik / wuxia / LitRPG) terim sözlüğü çıkarıcısısın.',
    'Görev: Verilen bölüm metninden yalnızca tekrar edebilecek önemli özel isimleri, yetenek/büyü adlarını, unvan/rütbe/âlem adlarını ve mekân/tarikat/klan adlarını çıkar.',
    'Sıradan günlük kelimeleri, zamirleri, genel fiilleri veya genel cümleleri ASLA ekleme.',
    'Sadece geçerli bir JSON dizisi döndür: [{"original":"...","translated":"...","category":"character|skill|title|place|other"}].',
    'En fazla 25 yüksek kaliteli terim çıkar. Açıklama veya markdown ekleme.',
  ].join('\n');

  const userParts: string[] = [];
  if (existingList.length > 0) {
    userParts.push(
      `Zaten sözlükte kayıtlı terimler (bunları tekrar etme): ${existingList.join(', ')}`
    );
  }
  if (cleanTranslated) {
    userParts.push(
      'Aşağıda bölümün ORİJİNAL metni ve mevcut TÜRKÇE çevirisi verilmiştir. Metinlerde geçen özel isimlerin/terimlerin mevcut Türkçe karşılıklarını doğru şekilde eşleştir:\n\n' +
        `--- ORİJİNAL ---\n${cleanOriginal}\n\n--- TÜRKÇE ---\n${cleanTranslated}`
    );
  } else {
    userParts.push(
      'Aşağıdaki ORİJİNAL bölüm metnindeki önemli özel isimleri, yetenekleri, unvanları ve mekân/tarikat adlarını çıkarıp tutarlı Türkçe karşılıklar öner:\n\n' +
        cleanOriginal
    );
  }
  const userPrompt = userParts.join('\n\n');

  // 1. Primary path: Interactions API (gemini-helium) per modern @google/genai SDK pattern
  const interactionsAi = new GoogleGenAI({
    apiKey: input.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  try {
    const interaction = await runWithAbortTimeout(25_000, () =>
      interactionsAi.interactions.create({
        model: 'gemini-helium',
        input: userPrompt,
        system_instruction: systemInstruction,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                original: { type: 'string' },
                translated: { type: 'string' },
                category: {
                  type: 'string',
                  enum: ['character', 'skill', 'title', 'place', 'other'],
                },
              },
              required: ['original', 'translated', 'category'],
            },
          },
        },
      })
    );

    const rawOutputs = (interaction as { outputs?: Array<{ type?: string; text?: unknown }> })
      ?.outputs;
    const textOutputs = Array.isArray(rawOutputs)
      ? rawOutputs
          .filter(
            (o): o is { type: string; text: string } =>
              Boolean(o) && o.type === 'text' && typeof o.text === 'string'
          )
          .map((o) => o.text)
          .join('\n')
      : '';

    const terms = parseResilientGlossaryJsonV2(textOutputs);
    return {
      terms,
      usedModel: 'gemini-helium',
      latencyMs: Math.max(1, Date.now() - startedAt),
    };
  } catch (heliumErr) {
    const classified = classifyGeminiError(heliumErr, 'gemini-helium');
    if (classified.code === 'INVALID_KEY' || classified.code === 'RATE_LIMIT') {
      throw classified;
    }
    // Otherwise fall through to discovered user-key text models (e.g. if key lacks helium access)
  }

  // 2. Fallback path: user's discovered Gemini text models (same safe client as translateChunkV2)
  const discoveredModels = await discoverAvailableTextModels(input.apiKey);
  const models = buildCandidateModelsForExecution(
    input.apiKey,
    discoveredModels,
    input.model,
    2
  );
  const fallbackAi = new GoogleGenAI({
    apiKey: input.apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  let lastErr: TranslationServiceError | null = null;
  for (const model of models) {
    try {
      const response = await generateTranslationWithModel({
        ai: fallbackAi,
        model,
        systemInstruction,
        userContents: userPrompt,
        timeoutMs: 25_000,
      });
      const terms = parseResilientGlossaryJsonV2(response.text || '');
      return {
        terms,
        usedModel: model,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    } catch (err) {
      const classified = classifyGeminiError(err, model);
      lastErr = classified;
      if (classified.code === 'MODEL_NOT_FOUND') {
        markModelNotFound(input.apiKey, model);
      }
      if (classified.code === 'INVALID_KEY' || classified.code === 'RATE_LIMIT') {
        throw classified;
      }
    }
  }

  if (lastErr) {
    throw lastErr;
  }

  return {
    terms: [],
    usedModel: 'none',
    latencyMs: Math.max(1, Date.now() - startedAt),
  };
}

