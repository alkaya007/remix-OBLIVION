import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'url';
import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { Mp3Encoder } from '@breezystack/lamejs';
import {
  fetchChapterContent,
  fetchRawHtmlSource,
  inspectNovelFromHtml,
  inspectNovelUrl,
  ScraperError
} from './server/scraper.ts';
import {
  acknowledgeServerScrapeJob,
  createServerScrapeJob,
  forceClearScrapeQueue,
  pollServerScrapeJob,
  stopServerScrapeJob
} from './server/scrapeQueue.ts';
import {
  instantTranslateBatch,
  InstantTranslateError
} from './server/instantTranslate.ts';
import {
  discoverAvailableTextModels,
  extractGlossaryTermsV2,
  isValidTranslationModelName,
  MAX_CHUNK_CHARS_V2,
  normalizeTranslationModelName,
  normalizeTranslationStyleV2,
  sanitizeGlossaryRulesV2,
  sanitizeTechnicalDetail,
  testTranslationConnectionV2,
  translateChunkV2,
  TranslationServiceError
} from './server/translationService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

type PoolKeyStatus = 'active' | 'standby' | 'rate_limited';

interface KeyPoolEntry {
  id: string;
  label: string;
  apiKey: string;
  textAi: GoogleGenAI;
  ttsAi: GoogleGenAI;
  status: PoolKeyStatus;
  cooldownUntil: number;
}

function collectConfiguredApiKeys(): string[] {
  const rawSources = [process.env.GEMINI_API_KEY || '', process.env.GEMINI_API_KEYS || ''];
  const seen = new Set<string>();
  const keys: string[] = [];

  for (const source of rawSources) {
    for (const part of source.split(/[\s,;]+/)) {
      const trimmed = part.trim().replace(/^["']|["']$/g, '');
      if (!trimmed || trimmed === 'MY_GEMINI_API_KEY') continue;
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        keys.push(trimmed);
      }
    }
  }
  return keys;
}

function createKeyPoolEntries(): KeyPoolEntry[] {
  const rawKeys = collectConfiguredApiKeys();
  return rawKeys.map((apiKey, idx) => {
    const suffix = apiKey.length > 8 ? `…${apiKey.slice(-4)}` : '';
    return {
      id: `key_${idx + 1}`,
      label: suffix ? `Anahtar #${idx + 1} (${suffix})` : `Anahtar #${idx + 1}`,
      apiKey,
      textAi: new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      }),
      ttsAi: new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      }),
      status: idx === 0 ? 'active' : 'standby',
      cooldownUntil: 0,
    };
  });
}

const geminiKeyPool: KeyPoolEntry[] = createKeyPoolEntries();
let activePoolIndex = 0;

function refreshPoolStatuses() {
  const now = Date.now();
  for (const entry of geminiKeyPool) {
    if (entry.status === 'rate_limited' && entry.cooldownUntil > 0 && now >= entry.cooldownUntil) {
      entry.status = 'standby';
      entry.cooldownUntil = 0;
    }
  }
  if (geminiKeyPool.length > 0 && geminiKeyPool[activePoolIndex]?.status === 'rate_limited') {
    const firstReady = geminiKeyPool.findIndex((k) => k.status !== 'rate_limited');
    if (firstReady !== -1) {
      activePoolIndex = firstReady;
    }
  }
  geminiKeyPool.forEach((entry, idx) => {
    if (entry.status !== 'rate_limited') {
      entry.status = idx === activePoolIndex ? 'active' : 'standby';
    }
  });
}

function markServerPoolKeyRateLimited(poolIndex: number, retryAfterSec?: number): void {
  if (poolIndex < 0 || poolIndex >= geminiKeyPool.length) return;
  const entry = geminiKeyPool[poolIndex];
  if (!entry) return;
  const waitSec =
    typeof retryAfterSec === 'number' && Number.isFinite(retryAfterSec)
      ? Math.max(30, Math.min(300, Math.ceil(retryAfterSec)))
      : 90;
  entry.status = 'rate_limited';
  entry.cooldownUntil = Date.now() + waitSec * 1000;
  if (geminiKeyPool.length > 1) {
    let nextIdx = (poolIndex + 1) % geminiKeyPool.length;
    for (let offset = 1; offset <= geminiKeyPool.length; offset++) {
      const candidate = (poolIndex + offset) % geminiKeyPool.length;
      if (geminiKeyPool[candidate].status !== 'rate_limited') {
        nextIdx = candidate;
        break;
      }
    }
    activePoolIndex = nextIdx;
  }
  refreshPoolStatuses();
}

function getPublicPoolSnapshot() {
  refreshPoolStatuses();
  const now = Date.now();
  const availableKeys = geminiKeyPool.filter((k) => k.status !== 'rate_limited').length;
  return {
    totalKeys: geminiKeyPool.length,
    availableKeys,
    activeKeyId: geminiKeyPool[activePoolIndex]?.id || null,
    keys: geminiKeyPool.map((entry) => ({
      id: entry.id,
      label: entry.label,
      status: entry.status,
      cooldownRemainingSec:
        entry.status === 'rate_limited' && entry.cooldownUntil > now
          ? Math.ceil((entry.cooldownUntil - now) / 1000)
          : 0,
    })),
  };
}

const extractGeminiStatus = (err: unknown): number => {
  if (typeof err === 'object' && err !== null) {
    const record = err as Record<string, unknown>;
    if (typeof record.status === 'number') return record.status;
    if (typeof record.code === 'number') return record.code;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/\b429\b|RESOURCE_EXHAUSTED|rate limit|quota/i.test(msg)) return 429;
  if (/\b503\b|UNAVAILABLE|high demand/i.test(msg)) return 503;
  if (/\b404\b|NOT_FOUND/i.test(msg)) return 404;
  if (/\b403\b|PERMISSION_DENIED/i.test(msg)) return 403;
  if (/\b401\b|UNAUTHENTICATED/i.test(msg)) return 401;
  return 500;
};

class PoolExhaustedError extends Error {
  status = 429;
  code = 'ALL_KEYS_RATE_LIMITED';
  constructor() {
    super('Havuzdaki tüm Gemini API anahtarlarının kotası/limiti (429) doldu.');
  }
}

class NoPoolKeysError extends Error {
  status = 503;
  code = 'NO_API_KEY';
  constructor() {
    super('API anahtarı yapılandırılmamış. Ayarlar > API Yönetimi sekmesinden anahtar ekleyin.');
  }
}

interface ClientKeyCandidate {
  index: number;
  key: string;
}

interface ServerKeyEvent {
  index: number;
  status: 'active' | 'cooldown' | 'daily_exhausted' | 'invalid';
  retryAfterSec?: number;
  reason?: string;
}

const VALID_GEMINI_KEY_RE = /^[A-Za-z0-9._-]{25,512}$/;

function parseClientApiKeysFromRequest(req: express.Request): ClientKeyCandidate[] {
  const raw = req.get('x-gemini-api-keys');
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const parts = raw.split(',').slice(0, 15);
  const candidates: ClientKeyCandidate[] = [];
  for (let idx = 0; idx < parts.length; idx++) {
    const trimmed = parts[idx].trim();
    if (trimmed && VALID_GEMINI_KEY_RE.test(trimmed)) {
      candidates.push({ index: idx, key: trimmed });
    }
  }
  return candidates;
}

function hasRequestLocalKeysFlag(req: express.Request): boolean {
  return req.get('x-oblivion-has-local-keys') === '1';
}

function hasAnyExecutionKeySource(req: express.Request): boolean {
  return (
    hasRequestLocalKeysFlag(req) ||
    parseClientApiKeysFromRequest(req).length > 0 ||
    geminiKeyPool.length > 0
  );
}

function extractErrorMessageText(err: unknown): string {
  if (err instanceof Error) return err.message || '';
  if (typeof err === 'object' && err !== null) {
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err ?? '');
}

function classifyRateLimitDetail(err: unknown): {
  isDaily: boolean;
  retryAfterSec: number;
} {
  const msg = extractErrorMessageText(err);
  const isDaily =
    /per\s*day|perday|GenerateRequestsPerDay|requests_per_day|\brpd\b|daily\s*limit|limit:\s*0|quota.*day/i.test(
      msg
    );
  let retryAfterSec = 65;
  const secMatch =
    msg.match(/retry\s*(?:in|after)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*s/i) ||
    msg.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (secMatch?.[1]) {
    const parsed = Math.ceil(Number(secMatch[1]));
    if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 300) {
      retryAfterSec = parsed;
    }
  }
  return { isDaily, retryAfterSec };
}

function isLikelyInvalidApiKeyError(err: unknown, status: number): boolean {
  if (status === 401 || status === 403) return true;
  if (status === 400) {
    const msg = extractErrorMessageText(err);
    return /API_KEY_INVALID|API key not valid|API key expired|invalid.*api.?key/i.test(msg);
  }
  return false;
}

function recordKeyEventsHeader(res: express.Response, newEvents: ServerKeyEvent[]) {
  if (newEvents.length === 0 || res.headersSent || res.writableEnded) return;
  const existing: ServerKeyEvent[] = Array.isArray(res.locals._oblivionKeyEvents)
    ? (res.locals._oblivionKeyEvents as ServerKeyEvent[])
    : [];
  const merged = [...existing, ...newEvents];
  res.locals._oblivionKeyEvents = merged;
  try {
    res.setHeader('X-Oblivion-Key-Events', JSON.stringify(merged));
  } catch {
    // Ignore ERR_HTTP_HEADERS_SENT if response already flushed or closed
  }
}

function resolveRateLimitCooldownMs(err: unknown): number {
  const defaultMs = 90_000;
  if (err && typeof err === 'object') {
    const obj = err as {
      retryAfterSec?: unknown;
      headers?: { get?: (k: string) => string | null; [key: string]: unknown };
      response?: { headers?: { get?: (k: string) => string | null; [key: string]: unknown } };
    };
    const directSec = Number(obj.retryAfterSec);
    if (Number.isFinite(directSec) && directSec > 0) {
      return Math.max(10, Math.min(300, Math.ceil(directSec))) * 1000;
    }
    const headerSource = obj.headers || obj.response?.headers;
    const rawHeader =
      typeof headerSource?.get === 'function'
        ? headerSource.get('retry-after')
        : headerSource?.['retry-after'] ?? headerSource?.['Retry-After'];
    if (typeof rawHeader === 'string' || typeof rawHeader === 'number') {
      const parsedHeader = Number(String(rawHeader).trim());
      if (Number.isFinite(parsedHeader) && parsedHeader > 0) {
        return Math.max(10, Math.min(300, Math.ceil(parsedHeader))) * 1000;
      }
    }
  }
  const detail = classifyRateLimitDetail(err);
  if (Number.isFinite(detail.retryAfterSec) && detail.retryAfterSec > 0) {
    return Math.max(10, Math.min(300, Math.ceil(detail.retryAfterSec))) * 1000;
  }
  return defaultMs;
}

const INVALID_SERVER_KEY_COOLDOWN_MS = 10 * 60_000;
const STATIC_TEXT_MODEL_FALLBACKS = ['gemini-helium', 'gemini-3.5-flash-lite'] as const;
const STATIC_TTS_MODEL_FALLBACKS = ['gemini-3.8-flash-tts'] as const;
const TTS_MODEL_DISCOVERY_TTL_MS = 30 * 60_000;
const ttsModelDiscoveryCache = new Map<string, { models: string[]; expiresAt: number }>();

function isGeminiModelNotFoundError(err: unknown): boolean {
  const status = extractGeminiStatus(err);
  if (status === 404) return true;
  const msg = extractErrorMessageText(err);
  return /NOT_FOUND|models\/[^\s]+ is not found|model[^\n]*not found|not supported for generateContent|unsupported model|is not supported for/i.test(
    msg
  );
}

async function discoverAvailableTtsModels(apiKey: string): Promise<string[]> {
  const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
  const now = Date.now();
  const cached = ttsModelDiscoveryCache.get(keyHash);
  if (cached && now < cached.expiresAt) {
    return cached.models.slice();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
    url.searchParams.set('pageSize', '100');
    const resp = await fetch(url.toString(), {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    if (!resp.ok) {
      return [];
    }
    const payload = (await resp.json()) as {
      models?: Array<{ name?: unknown; supportedGenerationMethods?: unknown }>;
    };
    const found: string[] = [];
    for (const item of payload.models || []) {
      const rawName = typeof item?.name === 'string' ? item.name.replace(/^models\//i, '').trim() : '';
      const methods = Array.isArray(item?.supportedGenerationMethods)
        ? item.supportedGenerationMethods.filter((m): m is string => typeof m === 'string')
        : [];
      if (
        rawName &&
        /^gemini-/i.test(rawName) &&
        /tts/i.test(rawName) &&
        !/^gemini-(?:1\.5|2\.0)\b/i.test(rawName) &&
        (methods.length === 0 || methods.includes('generateContent'))
      ) {
        if (!found.includes(rawName)) {
          found.push(rawName);
        }
      }
    }
    ttsModelDiscoveryCache.set(keyHash, {
      models: found.slice(),
      expiresAt: now + TTS_MODEL_DISCOVERY_TTL_MS,
    });
    return found;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function resolveFallbackModelsForEndpoint(
  mode: 'text' | 'tts',
  primaryModel: string,
  apiKey: string
): Promise<string[]> {
  const candidates: string[] = [];
  const pushUnique = (name: string) => {
    const clean = name.replace(/^models\//i, '').trim();
    if (!clean || clean === primaryModel || candidates.includes(clean)) return;
    if (/^gemini-(?:1\.5|2\.0)\b/i.test(clean)) return;
    candidates.push(clean);
  };

  if (mode === 'tts') {
    for (const m of STATIC_TTS_MODEL_FALLBACKS) {
      pushUnique(m);
    }
    const discovered = await discoverAvailableTtsModels(apiKey).catch(() => []);
    for (const m of discovered) {
      pushUnique(m);
    }
    return candidates.slice(0, 3);
  }

  const discoveredText = await discoverAvailableTextModels(apiKey).catch(() => []);
  for (const m of discoveredText) {
    // Recap routes require structured JSON + systemInstruction; stay on Gemini models.
    if (/^gemini-/i.test(m)) {
      pushUnique(m);
    }
  }
  for (const m of STATIC_TEXT_MODEL_FALLBACKS) {
    pushUnique(m);
  }
  return candidates.slice(0, 3);
}

async function executeWithModelFallback<T>(
  mode: 'text' | 'tts',
  primaryModel: string,
  apiKey: string,
  invoke: (model: string) => Promise<T>
): Promise<T> {
  try {
    return await invoke(primaryModel);
  } catch (primaryErr) {
    if (!isGeminiModelNotFoundError(primaryErr)) {
      throw primaryErr;
    }
    const fallbacks = await resolveFallbackModelsForEndpoint(mode, primaryModel, apiKey);
    let lastError: unknown = primaryErr;
    for (const fallbackModel of fallbacks) {
      try {
        return await invoke(fallbackModel);
      } catch (fallbackErr) {
        lastError = fallbackErr;
        if (!isGeminiModelNotFoundError(fallbackErr)) {
          throw fallbackErr;
        }
      }
    }
    throw lastError;
  }
}

async function executeWithKeyPool<T>(
  mode: 'text' | 'tts',
  operation: (ai: GoogleGenAI, apiKey: string) => Promise<T>
): Promise<T> {
  refreshPoolStatuses();
  if (geminiKeyPool.length === 0) {
    throw new NoPoolKeysError();
  }

  let attempts = 0;
  let invalidAttempts = 0;
  let rateLimitAttempts = 0;
  let lastError: unknown;
  const triedIndices = new Set<number>();

  while (attempts < geminiKeyPool.length) {
    refreshPoolStatuses();
    let candidateIdx = -1;
    for (let offset = 0; offset < geminiKeyPool.length; offset++) {
      const idx = (activePoolIndex + offset) % geminiKeyPool.length;
      if (!triedIndices.has(idx) && geminiKeyPool[idx].status !== 'rate_limited') {
        candidateIdx = idx;
        break;
      }
    }

    if (candidateIdx === -1) {
      if (invalidAttempts > 0 && rateLimitAttempts === 0 && attempts >= geminiKeyPool.length) {
        throw lastError;
      }
      throw new PoolExhaustedError();
    }

    triedIndices.add(candidateIdx);
    activePoolIndex = candidateIdx;
    const entry = geminiKeyPool[candidateIdx];
    entry.status = 'active';
    geminiKeyPool.forEach((item, idx) => {
      if (idx !== candidateIdx && item.status !== 'rate_limited') {
        item.status = 'standby';
      }
    });

    try {
      return await operation(mode === 'tts' ? entry.ttsAi : entry.textAi, entry.apiKey);
    } catch (err) {
      lastError = err;
      const status = extractGeminiStatus(err);
      if (status === 429) {
        entry.status = 'rate_limited';
        entry.cooldownUntil = Date.now() + resolveRateLimitCooldownMs(err);
        activePoolIndex = (candidateIdx + 1) % geminiKeyPool.length;
        rateLimitAttempts++;
        attempts++;
        continue;
      }
      if (isLikelyInvalidApiKeyError(err, status)) {
        entry.status = 'rate_limited';
        entry.cooldownUntil = Date.now() + INVALID_SERVER_KEY_COOLDOWN_MS;
        activePoolIndex = (candidateIdx + 1) % geminiKeyPool.length;
        invalidAttempts++;
        attempts++;
        continue;
      }
      throw err;
    }
  }

  if (extractGeminiStatus(lastError) === 429 || rateLimitAttempts > 0) {
    throw new PoolExhaustedError();
  }
  throw lastError;
}

async function executeWithRequestKeyPool<T>(
  req: express.Request,
  res: express.Response,
  mode: 'text' | 'tts',
  operation: (ai: GoogleGenAI, apiKey: string) => Promise<T>,
  options?: { collectEvents?: ServerKeyEvent[]; skipResponseHeader?: boolean }
): Promise<T> {
  const clientKeys = parseClientApiKeysFromRequest(req);
  const hasLocalKeys = hasRequestLocalKeysFlag(req);

  // If user configured local keys and ALL of them are on cooldown/daily 429/invalid,
  // enforce pause instead of silently bypassing quota rules.
  if (hasLocalKeys && clientKeys.length === 0) {
    throw new PoolExhaustedError();
  }

  if (clientKeys.length === 0) {
    return executeWithKeyPool(mode, operation);
  }

  const events: ServerKeyEvent[] = [];
  let lastError: unknown;
  let invalidAttempts = 0;

  try {
    for (let i = 0; i < clientKeys.length; i++) {
      const candidate = clientKeys[i];
      const ai = new GoogleGenAI({
        apiKey: candidate.key,
        ...(mode === 'tts' ? { apiVersion: 'v1beta' } : {}),
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      try {
        const result = await operation(ai, candidate.key);
        events.push({ index: candidate.index, status: 'active' });
        return result;
      } catch (err) {
        lastError = err;
        const status = extractGeminiStatus(err);
        if (status === 429) {
          const detail = classifyRateLimitDetail(err);
          events.push({
            index: candidate.index,
            status: detail.isDaily ? 'daily_exhausted' : 'cooldown',
            ...(detail.isDaily ? {} : { retryAfterSec: detail.retryAfterSec }),
          });
          continue;
        }
        if (isLikelyInvalidApiKeyError(err, status)) {
          invalidAttempts++;
          events.push({
            index: candidate.index,
            status: 'invalid',
            reason: 'Geçersiz veya yetkisiz Gemini API anahtarı',
          });
          continue;
        }
        throw err;
      }
    }

    const lastStatus = extractGeminiStatus(lastError);
    if (lastStatus === 429 || invalidAttempts < clientKeys.length) {
      throw new PoolExhaustedError();
    }
    throw lastError;
  } finally {
    if (options?.collectEvents && events.length > 0) {
      options.collectEvents.push(...events);
    }
    if (!options?.skipResponseHeader) {
      recordKeyEventsHeader(res, events);
    }
  }
}

const GEMINI_REQUEST_TIMEOUT_MS = 55_000;

async function withGeminiTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = GEMINI_REQUEST_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const timeoutErr = new Error('Gemini API isteği zaman aşımına uğradı.');
      (timeoutErr as Error & { status?: number }).status = 504;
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

const VOICE_STYLE_MAP: Record<string, string> = {
  Fenrir: 'Türkçe erkek roman anlatıcısı, tok, net ve sürükleyici',
  Kore: 'Türkçe kadın roman anlatıcısı, duru, sıcak ve akıcı',
  Charon: 'Türkçe erkek hikaye anlatıcısı, derin, sakin ve gizemli',
  Aoede: 'Türkçe kadın seslendirmen, zarif, edebi ve akıcı',
  Puck: 'Türkçe erkek anlatıcı, genç, dinamik ve net diksiyonlu',
  Zephyr: 'Türkçe kadın anlatıcı, yumuşak, huzurlu ve akıcı',
  Orus: 'Türkçe erkek roman anlatıcısı, olgun, kararlı ve tok',
  Leda: 'Türkçe kadın anlatıcı, doğal, dengeli ve etkileyici',
};

const PITCH_STYLE_MODIFIER: Record<string, string> = {
  vadi: 'doğal ve dengeli ses tonu',
  gol: 'canlı, aydınlık ve enerjik ses tonu',
  bulut: 'sakin, ağırbaşlı ve pes ses tonu',
};

const CONFIGURED_ACCESS_PIN = (
  process.env.OBLIVION_ACCESS_PIN ||
  process.env.OBLIVION_ACCESS_KEY ||
  process.env.APP_ACCESS_PIN ||
  ''
).trim();

function extractAccessPinFromRequest(req: express.Request): string {
  const headerPin = req.get('x-oblivion-pin');
  if (typeof headerPin === 'string' && headerPin.trim()) {
    return headerPin.trim();
  }
  const authHeader = req.get('authorization');
  if (typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  return '';
}

function isAccessPinValid(candidate: string): boolean {
  if (!CONFIGURED_ACCESS_PIN) return true;
  if (!candidate) return false;
  const expectedDigest = crypto.createHash('sha256').update(CONFIGURED_ACCESS_PIN).digest();
  const candidateDigest = crypto.createHash('sha256').update(candidate).digest();
  return crypto.timingSafeEqual(expectedDigest, candidateDigest);
}

function getClientIp(req: express.Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').trim();
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const rateLimitStores = new Map<string, Map<string, RateLimitBucket>>();

function createIpRateLimiter(options: {
  name: string;
  windowMs: number;
  maxRequests: number;
  message?: string;
}): express.RequestHandler {
  const store = new Map<string, RateLimitBucket>();
  rateLimitStores.set(options.name, store);

  return (req, res, next) => {
    const now = Date.now();
    if (store.size > 2000) {
      for (const [k, v] of store.entries()) {
        if (now >= v.resetAt) store.delete(k);
      }
    }

    const key = getClientIp(req);
    const existing = store.get(key);
    if (!existing || now >= existing.resetAt) {
      store.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > options.maxRequests) {
      const retrySec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({
        error:
          options.message ||
          'Çok fazla istek gönderildi. Lütfen kısa bir süre bekleyip tekrar deneyin.',
        code: 'RATE_LIMIT'
      });
      return;
    }

    next();
  };
}

const requireOptionalAccessPin: express.RequestHandler = (req, res, next) => {
  if (!CONFIGURED_ACCESS_PIN) {
    next();
    return;
  }
  const candidate = extractAccessPinFromRequest(req);
  if (!isAccessPinValid(candidate)) {
    res.status(401).json({
      error: 'Bu işlem için geçerli erişim anahtarı veya PIN gerekli.',
      code: 'ACCESS_PIN_REQUIRED'
    });
    return;
  }
  next();
};

function getSafePublicErrorMessage(
  status: number,
  fallback: string,
  err?: unknown
): string {
  if (
    err instanceof ScraperError ||
    err instanceof PoolExhaustedError ||
    err instanceof NoPoolKeysError
  ) {
    return err.message;
  }
  if (status === 400) return 'Geçersiz istek verisi.';
  if (status === 401 || status === 403) return 'Servis doğrulaması başarısız oldu.';
  if (status === 404) return 'İstenen kaynak bulunamadı.';
  if (status === 413) return 'Gönderilen veri izin verilen boyut sınırını aşıyor.';
  if (status === 429) return 'Kullanım kotası veya hız sınırına ulaşıldı. Lütfen biraz bekleyin.';
  if (status === 502 || status === 503 || status === 504) {
    return 'Harici servis şu anda yanıt vermiyor. Lütfen daha sonra tekrar deneyin.';
  }
  return fallback;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const authRateLimiter = createIpRateLimiter({
    name: 'auth',
    windowMs: 5 * 60_000,
    maxRequests: 20,
    message: 'Çok fazla PIN denemesi yapıldı. Lütfen birkaç dakika bekleyin.'
  });
  const scraperRateLimiter = createIpRateLimiter({
    name: 'scraper',
    windowMs: 60_000,
    maxRequests: 90
  });
  const scraperJobCreateRateLimiter = createIpRateLimiter({
    name: 'scraper-job-create',
    windowMs: 60_000,
    maxRequests: 30
  });
  const scraperJobPollRateLimiter = createIpRateLimiter({
    name: 'scraper-job-poll',
    windowMs: 60_000,
    maxRequests: 240
  });
  const translateRateLimiter = createIpRateLimiter({
    name: 'translate',
    windowMs: 60_000,
    maxRequests: 90
  });
  const instantTranslateRateLimiter = createIpRateLimiter({
    name: 'instant-translate',
    windowMs: 60_000,
    maxRequests: 45,
    message: 'Anlık çeviri için çok fazla istek gönderildi. Lütfen kısa bir süre bekleyin.'
  });
  const summaryRateLimiter = createIpRateLimiter({
    name: 'summary',
    windowMs: 60_000,
    maxRequests: 40
  });
  const ttsRateLimiter = createIpRateLimiter({
    name: 'tts',
    windowMs: 60_000,
    maxRequests: 60
  });
  const freeTtsRateLimiter = createIpRateLimiter({
    name: 'tts-free',
    windowMs: 60_000,
    maxRequests: 240
  });
  const poolRateLimiter = createIpRateLimiter({
    name: 'pool',
    windowMs: 60_000,
    maxRequests: 30
  });

  app.head('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).end();
  });

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      status: 'awake',
      uptimeSec: Math.floor(process.uptime())
    });
  });

  app.get('/api/auth/status', authRateLimiter, (req, res) => {
    const pinRequired = Boolean(CONFIGURED_ACCESS_PIN);
    const authorized = !pinRequired || isAccessPinValid(extractAccessPinFromRequest(req));
    res.json({ pinRequired, authorized });
  });

  app.post(
    '/api/auth/verify',
    authRateLimiter,
    express.json({ limit: '4kb' }),
    (req, res) => {
      if (!CONFIGURED_ACCESS_PIN) {
        res.json({ pinRequired: false, authorized: true });
        return;
      }
      const bodyPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
      const candidate = bodyPin || extractAccessPinFromRequest(req);
      if (!isAccessPinValid(candidate)) {
        res.status(401).json({
          error: 'Geçersiz erişim anahtarı veya PIN.',
          code: 'ACCESS_PIN_INVALID'
        });
        return;
      }
      res.json({ pinRequired: true, authorized: true });
    }
  );

  app.post(
    '/api/scraper/inspect-html',
    scraperRateLimiter,
    requireOptionalAccessPin,
    express.json({ limit: '6mb' }),
    async (req, res) => {
      try {
        const html = typeof req.body?.html === 'string' ? req.body.html : '';
        const baseUrl = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim() : '';
        if (!html.trim()) {
          res.status(400).json({ error: 'Lütfen yapıştırılacak sayfa HTML kodunu girin.' });
          return;
        }
        const result = await inspectNovelFromHtml(html, baseUrl || undefined);
        res.json(result);
      } catch (err: unknown) {
        console.error('Inspect HTML API error:', err);
        const status = err instanceof ScraperError ? err.statusCode : 400;
        const message = getSafePublicErrorMessage(
          status,
          'HTML kaynağı ayrıştırılırken bir hata oluştu.',
          err
        );
        res.status(status).json({ error: message });
      }
    }
  );

  app.get('/api/summary/status', summaryRateLimiter, requireOptionalAccessPin, (req, res) => {
    res.json({ enabled: hasAnyExecutionKeySource(req) });
  });

  app.get('/api/pool/status', poolRateLimiter, requireOptionalAccessPin, (_req, res) => {
    res.json(getPublicPoolSnapshot());
  });

  app.post('/api/pool/reset', poolRateLimiter, requireOptionalAccessPin, (_req, res) => {
    geminiKeyPool.forEach((entry, idx) => {
      entry.status = idx === 0 ? 'active' : 'standby';
      entry.cooldownUntil = 0;
    });
    activePoolIndex = 0;
    res.json(getPublicPoolSnapshot());
  });

  app.post(
    '/api/summary/recap',
    summaryRateLimiter,
    requireOptionalAccessPin,
    express.json({ limit: '2mb' }),
    async (req, res) => {
    try {
      if (!hasAnyExecutionKeySource(req)) {
        res.status(503).json({
          error: 'Özetleyici servisi için API anahtarı yapılandırılmamış. Ayarlar > API Yönetimi sekmesinden anahtar ekleyin.',
        });
        return;
      }

      const bookTitle =
        typeof req.body?.bookTitle === 'string'
          ? req.body.bookTitle.trim().slice(0, 180)
          : 'Bilinmeyen Kitap';
      const currentChapterLabel =
        typeof req.body?.currentChapterLabel === 'string'
          ? req.body.currentChapterLabel.trim().slice(0, 180)
          : '';
      const rawChapters: unknown[] = Array.isArray(req.body?.chapters) ? req.body.chapters : [];

      interface SanitizedRecapChapter {
        index: number;
        title: string;
        text: string;
      }

      const sanitizedChapters: SanitizedRecapChapter[] = [];
      for (const ch of rawChapters.slice(-5)) {
        if (!ch || typeof ch !== 'object') continue;
        const item = ch as Record<string, unknown>;
        const index = Number(item.index);
        const title =
          typeof item.title === 'string' && item.title.trim()
            ? item.title.trim().slice(0, 160)
            : `Bölüm ${Number.isFinite(index) ? index + 1 : '?'}`;
        const text =
          typeof item.text === 'string' ? item.text.replace(/\s+/g, ' ').trim().slice(0, 12000) : '';
        if (!text) continue;
        sanitizedChapters.push({
          index: Number.isFinite(index) ? index : 0,
          title,
          text,
        });
      }

      if (sanitizedChapters.length === 0) {
        res.status(400).json({ error: 'Özetlenecek bölüm metni bulunamadı.' });
        return;
      }

      const chaptersBlock = sanitizedChapters
        .map((ch) => `### Bölüm ${ch.index + 1}: ${ch.title}\n${ch.text}`)
        .join('\n\n---\n\n')
        .slice(0, 56000);

      const prompt = [
        `Kitap: ${bookTitle}`,
        currentChapterLabel ? `Okuyucunun kaldığı nokta: ${currentChapterLabel}` : '',
        `Aşağıdaki ${sanitizedChapters.length} bölümü analiz et ve okuyucuya kaldığı yeri net biçimde hatırlat:`,
        '',
        chaptersBlock,
      ]
        .filter(Boolean)
        .join('\n');

      const response = await executeWithRequestKeyPool(req, res, 'text', (ai, apiKey) =>
        executeWithModelFallback('text', 'gemini-4-hydrogen', apiKey, (model) =>
          withGeminiTimeout((abortSignal) =>
            ai.models.generateContent({
              model,
              contents: prompt,
              config: {
                abortSignal,
                systemInstruction:
                  'Sen deneyimli bir fantastik/web-novel editörüsün. Verilen son bölümlere dayanarak okuyucuya "Nerede Kalmıştım?" özeti hazırla. Yalnızca verilen metindeki gerçek olaylara sadık kal, asla tahmin veya ekleme yapma. Türkçe olarak 1 kısa başlık, 5 veya 6 net madde (olay örgüsü, ana karakter ile önemli karakterlerin güncel konumu/durumu, yarım kalan çatışmalar/tehditler) ve 1 cümlelik sonraki bölüme geçiş merakı (cliffhanger) üret.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    headline: {
                      type: Type.STRING,
                      description: 'Durumu özetleyen kısa ve net Türkçe başlık.',
                    },
                    bullets: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description:
                        'Olay örgüsü, karakter konumları ve yarım kalan çatışmaları hatırlatan 5-6 madde.',
                    },
                    cliffhanger: {
                      type: Type.STRING,
                      description: 'Bir sonraki bölüme geçerken bekleyen ana gerilim veya soru.',
                    },
                  },
                  required: ['headline', 'bullets', 'cliffhanger'],
                },
              },
            })
          )
        )
      );

      const rawJson = (response.text ?? '').trim();
      let parsed: { headline?: unknown; bullets?: unknown; cliffhanger?: unknown };
      try {
        parsed = JSON.parse(rawJson) as {
          headline?: unknown;
          bullets?: unknown;
          cliffhanger?: unknown;
        };
      } catch {
        res.status(502).json({ error: 'Özet yanıtı işlenemedi. Lütfen tekrar deneyin.' });
        return;
      }

      const bullets = Array.isArray(parsed.bullets)
        ? parsed.bullets
            .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
            .map((b) => b.trim())
            .slice(0, 6)
        : [];

      if (bullets.length === 0) {
        res.status(502).json({ error: 'Özet maddeleri oluşturulamadı.' });
        return;
      }

      res.json({
        headline:
          typeof parsed.headline === 'string' && parsed.headline.trim()
            ? parsed.headline.trim()
            : 'Son Bölümlerin Durum Özeti',
        bullets,
        cliffhanger:
          typeof parsed.cliffhanger === 'string' && parsed.cliffhanger.trim()
            ? parsed.cliffhanger.trim()
            : '',
      });
    } catch (err: unknown) {
      console.error('Summary recap API error:', err);
      const status = extractGeminiStatus(err);
      const message =
        status === 429
          ? 'Havuzdaki tüm Gemini API anahtarlarının özetleme kotası doldu.'
          : status === 400 || status === 401 || status === 403
          ? 'Gemini API anahtarı doğrulanamadı. Ayarlar > Secrets bölümünü kontrol edin.'
          : getSafePublicErrorMessage(
              status,
              'Bölüm özeti oluşturulurken bir hata oluştu.',
              err
            );
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
    }
  });

  app.post(
    '/api/scraper/jobs',
    scraperJobCreateRateLimiter,
    requireOptionalAccessPin,
    express.json({ limit: '2mb' }),
    async (req, res) => {
      try {
        const bookTitle =
          typeof req.body?.bookTitle === 'string' ? req.body.bookTitle.trim() : 'Web Romanı';
        const bookId =
          typeof req.body?.bookId === 'string' && req.body.bookId.trim()
            ? req.body.bookId.trim().slice(0, 120)
            : undefined;
        const sourceUrl =
          typeof req.body?.sourceUrl === 'string' && req.body.sourceUrl.trim()
            ? req.body.sourceUrl.trim().slice(0, 600)
            : undefined;
        const initialUsedRelay = Boolean(req.body?.initialUsedRelay);
        const rawTargets = Array.isArray(req.body?.targets) ? req.body.targets : [];

        const job = await createServerScrapeJob({
          bookTitle,
          bookId,
          sourceUrl,
          initialUsedRelay,
          targets: rawTargets
        });

        res.status(201).json({
          serverJobId: job.id,
          jobId: job.id,
          host: job.host,
          status: job.status,
          total: job.targets.length
        });
      } catch (err: unknown) {
        console.error('Create scrape job error:', err);
        const status = err instanceof ScraperError ? err.statusCode : 400;
        const message = getSafePublicErrorMessage(
          status,
          'İndirme işi sunucu kuyruğuna eklenemedi.',
          err
        );
        res.status(status).json({ error: message });
      }
    }
  );

  app.use(express.json({ limit: '1mb' }));

  app.post(
    '/api/summary/recap-intro',
    summaryRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
    try {
      if (!hasAnyExecutionKeySource(req)) {
        res.status(503).json({
          error: 'Özetleyici servisi için API anahtarı yapılandırılmamış.',
          code: 'NO_API_KEY',
        });
        return;
      }

      const bookTitle =
        typeof req.body?.bookTitle === 'string'
          ? req.body.bookTitle.trim().slice(0, 180)
          : 'Bilinmeyen Kitap';
      const chapterTitle =
        typeof req.body?.chapterTitle === 'string'
          ? req.body.chapterTitle.trim().slice(0, 180)
          : '';
      const text =
        typeof req.body?.text === 'string' ? req.body.text.replace(/\s+/g, ' ').trim().slice(0, 16000) : '';

      if (!text) {
        res.status(400).json({ error: 'Özetlenecek bölüm metni bulunamadı.' });
        return;
      }

      const response = await executeWithRequestKeyPool(req, res, 'text', (ai, apiKey) =>
        executeWithModelFallback('text', 'gemini-4-hydrogen', apiKey, (model) =>
          withGeminiTimeout((abortSignal) =>
            ai.models.generateContent({
              model,
              contents: [
                `Kitap: ${bookTitle}`,
                chapterTitle ? `Son Okunan Bölüm: ${chapterTitle}` : '',
                'Aşağıdaki metinden okuyucuya sesli okuma öncesinde dinletilecek, "Önceki bölümde..." havasında TAM 3 cümlelik akıcı bir Türkçe özet hazırla:',
                '',
                text,
              ]
                .filter(Boolean)
                .join('\n'),
              config: {
                abortSignal,
                systemInstruction:
                  'Sen bir sesli roman anlatıcısı ve editörüsün. Verilen son bölüm metninden, dizi özeti ("Önceki bölümde...") tadında, doğrudan sesli okunmaya uygun, TAM 3 cümlelik kısa ve sürükleyici bir Türkçe özet oluştur. Yalnızca metindeki gerçek olaylara sadık kal.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    sentences: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description: 'Sesli okumaya uygun tam 3 cümlelik özet.',
                    },
                  },
                  required: ['sentences'],
                },
              },
            })
          )
        )
      );

      const rawJson = (response.text ?? '').trim();
      let parsed: { sentences?: unknown };
      try {
        parsed = JSON.parse(rawJson) as { sentences?: unknown };
      } catch {
        res.status(502).json({ error: 'Sesli özet yanıtı işlenemedi.' });
        return;
      }

      const sentences = Array.isArray(parsed.sentences)
        ? parsed.sentences
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim())
            .slice(0, 3)
        : [];

      if (sentences.length === 0) {
        res.status(502).json({ error: 'Özet cümleleri üretilemedi.' });
        return;
      }

      res.json({
        sentences,
        summaryText: sentences.join(' '),
      });
    } catch (err: unknown) {
      console.error('Recap intro API error:', err);
      const status = extractGeminiStatus(err);
      const message =
        status === 429
          ? 'Havuzdaki tüm Gemini API anahtarlarının kotası doldu.'
          : getSafePublicErrorMessage(
              status,
              'Sesli özet oluşturulurken bir hata oluştu.',
              err
            );
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
    }
  });

  const resolveV2TranslationApiKey = (req: express.Request): {
    apiKey: string | null;
    source: 'body' | 'header' | 'server' | 'none';
    serverPoolIndex: number | null;
    rateLimited?: boolean;
    retryAfterSec?: number;
  } => {
    const bodyKey =
      typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    if (bodyKey.length >= 10 && bodyKey.length <= 200 && !/\s/.test(bodyKey)) {
      return { apiKey: bodyKey, source: 'body', serverPoolIndex: null };
    }

    const headerKeys = parseClientApiKeysFromRequest(req);
    if (headerKeys.length > 0) {
      return { apiKey: headerKeys[0].key, source: 'header', serverPoolIndex: null };
    }

    if (!hasRequestLocalKeysFlag(req) && geminiKeyPool.length > 0) {
      refreshPoolStatuses();
      let chosenIdx = -1;
      for (let offset = 0; offset < geminiKeyPool.length; offset++) {
        const idx = (activePoolIndex + offset) % geminiKeyPool.length;
        if (geminiKeyPool[idx].status !== 'rate_limited') {
          chosenIdx = idx;
          break;
        }
      }
      if (chosenIdx === -1) {
        const now = Date.now();
        const nearestRemainingMs = geminiKeyPool.reduce((minMs, entry) => {
          const remaining = entry.cooldownUntil > now ? entry.cooldownUntil - now : 1000;
          return Math.min(minMs, remaining);
        }, Number.POSITIVE_INFINITY);
        const retryAfterSec = Math.max(
          1,
          Math.ceil((Number.isFinite(nearestRemainingMs) ? nearestRemainingMs : 60_000) / 1000)
        );
        return {
          apiKey: null,
          source: 'server',
          serverPoolIndex: null,
          rateLimited: true,
          retryAfterSec,
        };
      }
      activePoolIndex = chosenIdx;
      refreshPoolStatuses();
      return {
        apiKey: geminiKeyPool[chosenIdx].apiKey,
        source: 'server',
        serverPoolIndex: chosenIdx,
      };
    }

    return { apiKey: null, source: 'none', serverPoolIndex: null };
  };

  app.post(
    '/api/v2/translate/chunk',
    translateRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      let resolvedServerPoolIndex: number | null = null;
      try {
        const resolved = resolveV2TranslationApiKey(req);
        resolvedServerPoolIndex = resolved.serverPoolIndex;
        if (resolved.rateLimited) {
          const retryAfterSec = resolved.retryAfterSec || 60;
          res.setHeader('Retry-After', String(retryAfterSec));
          res.status(429).json({
            code: 'RATE_LIMIT',
            error: `Sunucu havuzundaki tüm Gemini API anahtarları geçici hız limitinde. ${retryAfterSec} sn sonra tekrar denenebilir.`,
            detail: 'All server pool Gemini API keys are currently rate_limited',
            retryAfterSec,
          });
          return;
        }
        if (!resolved.apiKey) {
          res.status(503).json({
            code: 'NO_API_KEY',
            error:
              'Çeviri için aktif Gemini API anahtarı bulunamadı. Ayarlar > API Yönetimi sekmesinden anahtar ekleyin.',
            detail: 'No API key available in request body, headers, or server environment',
          });
          return;
        }

        const text = typeof req.body?.text === 'string' ? req.body.text : '';
        const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
        const style = normalizeTranslationStyleV2(req.body?.style);
        const glossary = sanitizeGlossaryRulesV2(req.body?.glossary);
        const rawModel =
          typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 100) : undefined;
        const model =
          rawModel && rawModel !== 'auto' && isValidTranslationModelName(rawModel)
            ? normalizeTranslationModelName(rawModel)
            : undefined;
        const chapterContext =
          typeof req.body?.chapterContext === 'string'
            ? req.body.chapterContext.trim().slice(0, 200)
            : undefined;
        const titleOnly = Boolean(req.body?.titleOnly);
        const glossaryRules =
          typeof req.body?.glossaryRules === 'string'
            ? req.body.glossaryRules.trim().slice(0, 4500)
            : undefined;

        if (!titleOnly && text.length > MAX_CHUNK_CHARS_V2) {
          res.status(413).json({
            code: 'BAD_REQUEST',
            error: `Tek parça en fazla ${MAX_CHUNK_CHARS_V2} karakter olabilir.`,
            detail: `Chunk length ${text.length} exceeds max ${MAX_CHUNK_CHARS_V2}`,
          });
          return;
        }

        const result = await translateChunkV2({
          text,
          title,
          style,
          glossary,
          ...(glossaryRules ? { glossaryRules } : {}),
          apiKey: resolved.apiKey,
          model,
          chapterContext,
          titleOnly,
        });

        res.json({
          translatedText: result.translatedText,
          translatedTitle: result.translatedTitle,
          usedModel: result.usedModel,
          latencyMs: result.latencyMs,
        });
      } catch (err: unknown) {
        if (err instanceof TranslationServiceError) {
          if (
            resolvedServerPoolIndex !== null &&
            (err.code === 'RATE_LIMIT' || err.httpStatus === 429)
          ) {
            markServerPoolKeyRateLimited(resolvedServerPoolIndex, err.retryAfterSec);
          }
          if (err.retryAfterSec) {
            res.setHeader('Retry-After', String(err.retryAfterSec));
          }
          res.status(err.httpStatus).json({
            code: err.code,
            error: err.message,
            detail: err.detail,
            ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}),
            ...(err.isDailyQuota ? { isDailyQuota: true } : {}),
          });
          return;
        }
        if (resolvedServerPoolIndex !== null && extractGeminiStatus(err) === 429) {
          markServerPoolKeyRateLimited(resolvedServerPoolIndex);
        }
        const detail = sanitizeTechnicalDetail(
          err instanceof Error ? err.message : String(err || 'Unknown error')
        );
        console.error('Translate v2 chunk unexpected error:', detail);
        res.status(500).json({
          code: 'SERVER_ERROR',
          error: 'Çeviri parçası işlenirken beklenmeyen bir sunucu hatası oluştu.',
          detail,
        });
      }
    }
  );

  app.post(
    '/api/v2/translate/extract-glossary',
    translateRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      let resolvedServerPoolIndex: number | null = null;
      try {
        const resolved = resolveV2TranslationApiKey(req);
        resolvedServerPoolIndex = resolved.serverPoolIndex;
        if (resolved.rateLimited) {
          const retryAfterSec = resolved.retryAfterSec || 60;
          res.setHeader('Retry-After', String(retryAfterSec));
          res.status(429).json({
            code: 'RATE_LIMIT',
            error: `Sunucu havuzundaki tüm Gemini API anahtarları geçici hız limitinde. ${retryAfterSec} sn sonra tekrar denenebilir.`,
            detail: 'All server pool Gemini API keys are currently rate_limited',
            terms: [],
            retryAfterSec,
          });
          return;
        }
        if (!resolved.apiKey) {
          res.status(503).json({
            code: 'NO_API_KEY',
            error:
              'Terim taraması için aktif Gemini API anahtarı bulunamadı. Ayarlar > API Yönetimi sekmesinden anahtar ekleyin.',
            terms: [],
          });
          return;
        }

        const originalText =
          typeof req.body?.originalText === 'string' ? req.body.originalText.slice(0, 6000) : '';
        const translatedText =
          typeof req.body?.translatedText === 'string'
            ? req.body.translatedText.slice(0, 6000)
            : undefined;
        const existingOriginals = Array.isArray(req.body?.existingOriginals)
          ? req.body.existingOriginals
              .filter((x: unknown): x is string => typeof x === 'string')
              .slice(0, 120)
          : undefined;
        const rawModel =
          typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 100) : undefined;
        const model =
          rawModel && rawModel !== 'auto' && isValidTranslationModelName(rawModel)
            ? normalizeTranslationModelName(rawModel)
            : undefined;

        if (!originalText.trim()) {
          res.json({ terms: [], usedModel: 'none', latencyMs: 1 });
          return;
        }

        const result = await extractGlossaryTermsV2({
          apiKey: resolved.apiKey,
          originalText,
          translatedText,
          existingOriginals,
          model,
        });

        res.json({
          terms: result.terms,
          usedModel: result.usedModel,
          latencyMs: result.latencyMs,
        });
      } catch (err: unknown) {
        if (err instanceof TranslationServiceError) {
          if (
            resolvedServerPoolIndex !== null &&
            (err.code === 'RATE_LIMIT' || err.httpStatus === 429)
          ) {
            markServerPoolKeyRateLimited(resolvedServerPoolIndex, err.retryAfterSec);
          }
          if (err.retryAfterSec) {
            res.setHeader('Retry-After', String(err.retryAfterSec));
          }
          res.status(err.httpStatus).json({
            code: err.code,
            error: err.message,
            detail: err.detail,
            terms: [],
            ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}),
            ...(err.isDailyQuota ? { isDailyQuota: true } : {}),
          });
          return;
        }
        if (resolvedServerPoolIndex !== null && extractGeminiStatus(err) === 429) {
          markServerPoolKeyRateLimited(resolvedServerPoolIndex);
        }
        const detail = sanitizeTechnicalDetail(
          err instanceof Error ? err.message : String(err || 'Unknown error')
        );
        console.error('Glossary extract v2 unexpected error:', detail);
        res.status(500).json({
          code: 'SERVER_ERROR',
          error: 'Terim çıkarımı sırasında beklenmeyen bir hata oluştu.',
          detail,
          terms: [],
        });
      }
    }
  );

  app.post(
    '/api/v2/translate/test',
    translateRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      let resolvedServerPoolIndex: number | null = null;
      try {
        const resolved = resolveV2TranslationApiKey(req);
        resolvedServerPoolIndex = resolved.serverPoolIndex;
        if (resolved.rateLimited) {
          const retryAfterSec = resolved.retryAfterSec || 60;
          res.setHeader('Retry-After', String(retryAfterSec));
          res.status(429).json({
            ok: false,
            workingModel: null,
            availableModels: [],
            diagnostics: [],
            code: 'RATE_LIMIT',
            error: `Sunucu havuzundaki tüm Gemini API anahtarları geçici hız limitinde. ${retryAfterSec} sn sonra tekrar denenebilir.`,
            detail: 'All server pool Gemini API keys are currently rate_limited',
            retryAfterSec,
          });
          return;
        }
        if (!resolved.apiKey) {
          res.status(503).json({
            ok: false,
            code: 'NO_API_KEY',
            error:
              'Test edilecek Gemini API anahtarı bulunamadı. Ayarlar > API Yönetimi bölümünden anahtar ekleyin.',
            detail: 'No API key available in request body, headers, or server environment',
          });
          return;
        }

        const rawModel =
          typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 100) : undefined;
        const model =
          rawModel && rawModel !== 'auto' && isValidTranslationModelName(rawModel)
            ? normalizeTranslationModelName(rawModel)
            : undefined;

        const result = await testTranslationConnectionV2({
          apiKey: resolved.apiKey,
          model,
        });

        if (
          resolvedServerPoolIndex !== null &&
          !result.ok &&
          (result.code === 'RATE_LIMIT' || result.httpStatus === 429)
        ) {
          markServerPoolKeyRateLimited(resolvedServerPoolIndex, result.retryAfterSec);
        }

        if (result.retryAfterSec) {
          res.setHeader('Retry-After', String(result.retryAfterSec));
        }

        res.status(result.ok ? 200 : result.httpStatus || 503).json({
          ok: result.ok,
          workingModel: result.workingModel,
          model: result.workingModel || undefined,
          latencyMs: result.latencyMs,
          availableModels: result.availableModels,
          diagnostics: result.diagnostics,
          ...(result.code ? { code: result.code } : {}),
          ...(result.error ? { error: result.error } : {}),
          ...(result.detail ? { detail: result.detail } : {}),
          ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}),
          ...(result.isDailyQuota ? { isDailyQuota: true } : {}),
        });
      } catch (err: unknown) {
        if (err instanceof TranslationServiceError) {
          if (
            resolvedServerPoolIndex !== null &&
            (err.code === 'RATE_LIMIT' || err.httpStatus === 429)
          ) {
            markServerPoolKeyRateLimited(resolvedServerPoolIndex, err.retryAfterSec);
          }
          if (err.retryAfterSec) {
            res.setHeader('Retry-After', String(err.retryAfterSec));
          }
          res.status(err.httpStatus).json({
            ok: false,
            workingModel: null,
            availableModels: [],
            diagnostics: [],
            code: err.code,
            error: err.message,
            detail: err.detail,
            ...(err.retryAfterSec ? { retryAfterSec: err.retryAfterSec } : {}),
            ...(err.isDailyQuota ? { isDailyQuota: true } : {}),
          });
          return;
        }
        if (resolvedServerPoolIndex !== null && extractGeminiStatus(err) === 429) {
          markServerPoolKeyRateLimited(resolvedServerPoolIndex);
        }
        const detail = sanitizeTechnicalDetail(
          err instanceof Error ? err.message : String(err || 'Unknown error')
        );
        res.status(500).json({
          ok: false,
          workingModel: null,
          availableModels: [],
          diagnostics: [],
          code: 'SERVER_ERROR',
          error: 'API bağlantı testi sırasında beklenmeyen bir hata oluştu.',
          detail,
        });
      }
    }
  );

  app.post(
    '/api/v2/translate/instant',
    instantTranslateRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      try {
        const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
        const paragraphs = Array.isArray(req.body?.paragraphs) ? req.body.paragraphs : null;
        const targetLang =
          typeof req.body?.targetLang === 'string' ? req.body.targetLang.trim().slice(0, 12) : 'tr';

        if (!paragraphs) {
          res.status(400).json({
            ok: false,
            code: 'BAD_REQUEST',
            error: 'Çevrilecek paragraf listesi geçersiz.',
          });
          return;
        }

        const result = await instantTranslateBatch({
          title,
          paragraphs,
          targetLang,
        });

        res.json(result);
      } catch (err: unknown) {
        if (err instanceof InstantTranslateError) {
          res.status(err.statusCode).json({
            ok: false,
            code: err.code,
            error: err.message,
            ...(err.detail ? { detail: sanitizeTechnicalDetail(err.detail) } : {}),
          });
          return;
        }
        const detail = sanitizeTechnicalDetail(
          err instanceof Error ? err.message : String(err || 'Unknown error')
        );
        console.error('Instant translate unexpected error:', detail);
        res.status(502).json({
          ok: false,
          code: 'INSTANT_TRANSLATE_ERROR',
          error: 'Anlık çeviri sırasında beklenmeyen bir hata oluştu.',
          detail,
        });
      }
    }
  );

  const TTS_MIN_SAMPLE_RATE_HZ = 24000;
  const TTS_MP3_BITRATE_KBPS = 48; // 3.5x speech clarity floor: >= 24 kHz mono, >= 48 kbps MP3
  const LAME_SUPPORTED_SAMPLE_RATES = new Set([24000, 32000, 44100, 48000]);

  const parseWavOrPcmToMonoInt16 = (
    raw: Buffer,
    mimeType: string
  ): { samples: Int16Array; sampleRate: number } | null => {
    if (raw.length < 2) return null;

    if (
      raw.length >= 44 &&
      raw.toString('ascii', 0, 4) === 'RIFF' &&
      raw.toString('ascii', 8, 12) === 'WAVE'
    ) {
      let audioFormat = 0;
      let numChannels = 0;
      let sampleRate = 0;
      let bitsPerSample = 0;
      let dataOffset = -1;
      let dataLength = 0;

      let offset = 12;
      while (offset + 8 <= raw.length) {
        const chunkId = raw.toString('ascii', offset, offset + 4);
        const chunkSize = raw.readUInt32LE(offset + 4);
        const chunkDataStart = offset + 8;

        if (chunkId === 'fmt ' && chunkSize >= 16 && chunkDataStart + 16 <= raw.length) {
          audioFormat = raw.readUInt16LE(chunkDataStart);
          numChannels = raw.readUInt16LE(chunkDataStart + 2);
          sampleRate = raw.readUInt32LE(chunkDataStart + 4);
          bitsPerSample = raw.readUInt16LE(chunkDataStart + 14);
        } else if (chunkId === 'data') {
          dataOffset = chunkDataStart;
          dataLength = Math.min(chunkSize, raw.length - chunkDataStart);
          break;
        }

        const advance = 8 + chunkSize + (chunkSize & 1);
        if (advance <= 8) break;
        offset += advance;
      }

      if (
        audioFormat !== 1 ||
        bitsPerSample !== 16 ||
        (numChannels !== 1 && numChannels !== 2) ||
        sampleRate < TTS_MIN_SAMPLE_RATE_HZ ||
        dataOffset < 0 ||
        dataLength < 2
      ) {
        return null;
      }

      const totalInt16Count = Math.floor(dataLength / 2);
      if (numChannels === 1) {
        const samples = new Int16Array(totalInt16Count);
        for (let i = 0; i < totalInt16Count; i++) {
          samples[i] = raw.readInt16LE(dataOffset + i * 2);
        }
        return { samples, sampleRate };
      }

      const frameCount = Math.floor(totalInt16Count / 2);
      const mono = new Int16Array(frameCount);
      for (let i = 0; i < frameCount; i++) {
        const left = raw.readInt16LE(dataOffset + i * 4);
        const right = raw.readInt16LE(dataOffset + i * 4 + 2);
        mono[i] = (left + right) >> 1;
      }
      return { samples: mono, sampleRate };
    }

    if (/audio\/(?:l16|pcm)/i.test(mimeType)) {
      const rateMatch = mimeType.match(/rate=(\d+)/i);
      const sampleRate = rateMatch ? Number(rateMatch[1]) : TTS_MIN_SAMPLE_RATE_HZ;
      if (!Number.isFinite(sampleRate) || sampleRate < TTS_MIN_SAMPLE_RATE_HZ) {
        return null;
      }
      const totalInt16Count = Math.floor(raw.length / 2);
      const samples = new Int16Array(totalInt16Count);
      for (let i = 0; i < totalInt16Count; i++) {
        samples[i] = raw.readInt16LE(i * 2);
      }
      return { samples, sampleRate };
    }

    return null;
  };

  const MP3_WORKER_SCRIPT_URL = new URL('./server/mp3EncoderWorker.mjs', import.meta.url);
  const MP3_WORKER_TIMEOUT_MS = 30_000;
  let mp3EncoderWorker: Worker | null = null;
  let mp3WorkerDisabled = false;
  let mp3WorkerJobSeq = 0;
  const mp3WorkerPendingJobs = new Map<
    number,
    {
      resolve: (buf: Buffer) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const resetMp3Worker = (reason: Error) => {
    const existing = mp3EncoderWorker;
    mp3EncoderWorker = null;
    if (existing) {
      try {
        void existing.terminate();
      } catch {
        // Ignore terminate errors
      }
    }
    for (const [jobId, pending] of mp3WorkerPendingJobs.entries()) {
      clearTimeout(pending.timer);
      mp3WorkerPendingJobs.delete(jobId);
      pending.reject(reason);
    }
  };

  const getOrCreateMp3Worker = (): Worker | null => {
    if (mp3WorkerDisabled) return null;
    if (mp3EncoderWorker) return mp3EncoderWorker;
    try {
      const worker = new Worker(MP3_WORKER_SCRIPT_URL);
      worker.unref();

      worker.on(
        'message',
        (msg: { id?: number; ok?: boolean; mp3Buffer?: ArrayBuffer; error?: string }) => {
          if (!msg || typeof msg.id !== 'number') return;
          const pending = mp3WorkerPendingJobs.get(msg.id);
          if (!pending) return;
          clearTimeout(pending.timer);
          mp3WorkerPendingJobs.delete(msg.id);
          if (msg.ok && msg.mp3Buffer instanceof ArrayBuffer && msg.mp3Buffer.byteLength > 0) {
            pending.resolve(Buffer.from(msg.mp3Buffer));
          } else {
            pending.reject(new Error(msg.error || 'MP3 worker returned empty output'));
          }
        }
      );

      worker.on('error', (err) => {
        resetMp3Worker(err instanceof Error ? err : new Error(String(err || 'MP3 worker error')));
      });

      worker.on('exit', (code) => {
        if (mp3EncoderWorker === worker) {
          resetMp3Worker(new Error(`MP3 worker exited unexpectedly (code ${code})`));
        }
      });

      mp3EncoderWorker = worker;
      return worker;
    } catch (err) {
      mp3WorkerDisabled = true;
      console.warn(
        'TTS MP3 worker thread unavailable, falling back to synchronous encoder:',
        err instanceof Error ? err.message : String(err)
      );
      return null;
    }
  };

  const encodeMonoInt16ToMp3InWorker = (
    samples: Int16Array,
    sampleRate: number,
    bitrateKbps: number
  ): Promise<Buffer> => {
    const worker = getOrCreateMp3Worker();
    if (!worker) {
      return Promise.reject(new Error('MP3 worker unavailable'));
    }

    const jobId = ++mp3WorkerJobSeq;
    const samplesBuffer = new ArrayBuffer(samples.byteLength);
    new Uint8Array(samplesBuffer).set(
      new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
    );

    return new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        mp3WorkerPendingJobs.delete(jobId);
        reject(new Error('MP3 worker encoding timed out'));
      }, MP3_WORKER_TIMEOUT_MS);

      mp3WorkerPendingJobs.set(jobId, { resolve, reject, timer });

      try {
        worker.postMessage(
          {
            id: jobId,
            samplesBuffer,
            sampleRate,
            bitrateKbps,
          },
          [samplesBuffer]
        );
      } catch (err) {
        clearTimeout(timer);
        mp3WorkerPendingJobs.delete(jobId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  const transcodeTtsAudioToMp3Sync = (
    rawBuffer: Buffer,
    rawMimeType: string
  ): { buffer: Buffer; contentType: string } => {
    const normalizedMime = rawMimeType.split(';')[0].trim().toLowerCase();
    if (normalizedMime === 'audio/mpeg' || normalizedMime === 'audio/mp3') {
      return { buffer: rawBuffer, contentType: 'audio/mpeg' };
    }

    try {
      const parsed = parseWavOrPcmToMonoInt16(rawBuffer, rawMimeType);
      if (
        parsed &&
        parsed.samples.length > 0 &&
        parsed.sampleRate >= TTS_MIN_SAMPLE_RATE_HZ &&
        LAME_SUPPORTED_SAMPLE_RATES.has(parsed.sampleRate)
      ) {
        const encoder = new Mp3Encoder(1, parsed.sampleRate, TTS_MP3_BITRATE_KBPS);
        const mp3Chunks: Buffer[] = [];
        const blockSize = 1152;

        for (let i = 0; i < parsed.samples.length; i += blockSize) {
          const slice = parsed.samples.subarray(
            i,
            Math.min(i + blockSize, parsed.samples.length)
          );
          const encoded = encoder.encodeBuffer(slice);
          if (encoded.length > 0) {
            mp3Chunks.push(Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength));
          }
        }

        const flushed = encoder.flush();
        if (flushed.length > 0) {
          mp3Chunks.push(Buffer.from(flushed.buffer, flushed.byteOffset, flushed.byteLength));
        }

        if (mp3Chunks.length > 0) {
          return { buffer: Buffer.concat(mp3Chunks), contentType: 'audio/mpeg' };
        }
      }
    } catch (encodeErr) {
      console.error('TTS MP3 transcode fallback to raw binary:', encodeErr);
    }

    return {
      buffer: rawBuffer,
      contentType: normalizedMime.startsWith('audio/') ? normalizedMime : 'audio/wav',
    };
  };

  const transcodeTtsAudioToMp3 = async (
    rawBuffer: Buffer,
    rawMimeType: string
  ): Promise<{ buffer: Buffer; contentType: string }> => {
    const normalizedMime = rawMimeType.split(';')[0].trim().toLowerCase();
    if (normalizedMime === 'audio/mpeg' || normalizedMime === 'audio/mp3') {
      return { buffer: rawBuffer, contentType: 'audio/mpeg' };
    }

    try {
      const parsed = parseWavOrPcmToMonoInt16(rawBuffer, rawMimeType);
      if (
        parsed &&
        parsed.samples.length > 0 &&
        parsed.sampleRate >= TTS_MIN_SAMPLE_RATE_HZ &&
        LAME_SUPPORTED_SAMPLE_RATES.has(parsed.sampleRate)
      ) {
        try {
          const mp3Buffer = await encodeMonoInt16ToMp3InWorker(
            parsed.samples,
            parsed.sampleRate,
            TTS_MP3_BITRATE_KBPS
          );
          if (mp3Buffer.length > 0) {
            return { buffer: mp3Buffer, contentType: 'audio/mpeg' };
          }
        } catch (workerErr) {
          console.warn(
            'TTS MP3 worker fallback to synchronous encoder:',
            workerErr instanceof Error ? workerErr.message : String(workerErr)
          );
          return transcodeTtsAudioToMp3Sync(rawBuffer, rawMimeType);
        }
      }
    } catch (encodeErr) {
      console.error('TTS MP3 transcode fallback to raw binary:', encodeErr);
    }

    return {
      buffer: rawBuffer,
      contentType: normalizedMime.startsWith('audio/') ? normalizedMime : 'audio/wav',
    };
  };

  interface InFlightAiTtsResult {
    buffer: Buffer;
    contentType: string;
    keyEvents: ServerKeyEvent[];
  }

  interface InFlightAiTtsEntry {
    promise: Promise<InFlightAiTtsResult>;
    keyEvents: ServerKeyEvent[];
  }

  const inFlightAiTtsRequests = new Map<string, InFlightAiTtsEntry>();

  app.post('/api/tts', ttsRateLimiter, requireOptionalAccessPin, async (req, res) => {
    let activeKeyEvents: ServerKeyEvent[] | null = null;
    try {
      if (!hasAnyExecutionKeySource(req)) {
        res.status(503).json({
          error: 'Seslendirme servisi için API anahtarı ayarlanmamış.',
          code: 'NO_API_KEY',
        });
        return;
      }

      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!rawText) {
        res.status(400).json({ error: 'Seslendirilecek metin boş olamaz.' });
        return;
      }

      const text = rawText.slice(0, 4000);
      const requestedVoice = typeof req.body?.voiceName === 'string' ? req.body.voiceName : 'Fenrir';
      const voiceName = Object.prototype.hasOwnProperty.call(VOICE_STYLE_MAP, requestedVoice)
        ? requestedVoice
        : 'Fenrir';

      const pitchProfile =
        typeof req.body?.pitchProfile === 'string' &&
        Object.prototype.hasOwnProperty.call(PITCH_STYLE_MODIFIER, req.body.pitchProfile)
          ? req.body.pitchProfile
          : 'vadi';

      const style = `${VOICE_STYLE_MAP[voiceName]}; ${PITCH_STYLE_MODIFIER[pitchProfile]}. Türkçe dilinde doğal telaffuzla oku.`;

      const clientKeyScope = req.get('x-gemini-api-keys') || (hasRequestLocalKeysFlag(req) ? 'local-empty' : 'server');
      const dedupKey = crypto
        .createHash('sha256')
        .update(`${clientKeyScope}|${voiceName}|${pitchProfile}|${text}`)
        .digest('hex');

      let inFlightEntry = inFlightAiTtsRequests.get(dedupKey);
      if (!inFlightEntry) {
        const sharedKeyEvents: ServerKeyEvent[] = [];
        const jobPromise = (async (): Promise<InFlightAiTtsResult> => {
          const response = await executeWithRequestKeyPool(
            req,
            res,
            'tts',
            (ai, apiKey) =>
              executeWithModelFallback('tts', 'gemini-3.8-flash-lite-tts', apiKey, (model) =>
                withGeminiTimeout((abortSignal) =>
                  ai.models.generateContent({
                    model,
                    contents: [
                      {
                        role: 'user',
                        parts: [
                          {
                            text,
                            speechMetadata: {
                              style,
                            },
                          } as { text: string; speechMetadata: { style: string } },
                        ],
                      },
                    ],
                    config: {
                      abortSignal,
                      responseModalities: ['AUDIO'],
                      speechConfig: {
                        voiceConfig: {
                          prebuiltVoiceConfig: { voiceName },
                        },
                      },
                    },
                  })
                )
              ),
            { collectEvents: sharedKeyEvents, skipResponseHeader: true }
          );

          const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          const base64Audio = inlineData?.data;

          if (!base64Audio) {
            const err = new Error('Ses verisi üretilemedi.');
            (err as Error & { status?: number }).status = 502;
            throw err;
          }

          const rawAudioBuffer = Buffer.from(base64Audio, 'base64');
          const { buffer, contentType } = await transcodeTtsAudioToMp3(
            rawAudioBuffer,
            inlineData?.mimeType || 'audio/wav'
          );

          return { buffer, contentType, keyEvents: sharedKeyEvents.slice() };
        })();

        const entry: InFlightAiTtsEntry = {
          promise: jobPromise,
          keyEvents: sharedKeyEvents,
        };
        inFlightEntry = entry;
        inFlightAiTtsRequests.set(dedupKey, entry);
        void jobPromise
          .catch(() => {})
          .finally(() => {
            if (inFlightAiTtsRequests.get(dedupKey) === entry) {
              inFlightAiTtsRequests.delete(dedupKey);
            }
          });
      }

      activeKeyEvents = inFlightEntry.keyEvents;
      const result = await inFlightEntry.promise;
      if (res.headersSent || res.writableEnded) return;

      if (result.keyEvents.length > 0) {
        recordKeyEventsHeader(res, result.keyEvents);
      }

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Length', String(result.buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(result.buffer);
    } catch (err: unknown) {
      if (res.headersSent || res.writableEnded) return;
      if (activeKeyEvents && activeKeyEvents.length > 0) {
        recordKeyEventsHeader(res, activeKeyEvents);
      }
      console.error('TTS API error:', err);
      const status = extractGeminiStatus(err);
      const message =
        status === 429
          ? 'Seslendirme kullanım kotası aşıldı. Lütfen biraz sonra tekrar deneyin.'
          : getSafePublicErrorMessage(status, 'Seslendirme sırasında bir hata oluştu.', err);
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
    }
  });

  const FREE_TTS_MAX_CHUNK_CHARS = 180;
  const FREE_TTS_MAX_INPUT_CHARS = 4000;
  const FREE_TTS_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  const splitTextForFreeTts = (rawInput: string, maxLen = FREE_TTS_MAX_CHUNK_CHARS): string[] => {
    const cleaned = rawInput.replace(/\s+/g, ' ').trim();
    if (!cleaned) return [];

    const sentences = cleaned
      .split(/(?<=[.!?…]["”»'’)]*)\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const chunks: string[] = [];

    const pushBoundedPiece = (piece: string) => {
      let remaining = piece.trim();
      while (remaining.length > maxLen) {
        const windowSlice = remaining.slice(0, maxLen + 1);
        let splitIdx = -1;

        for (const sep of ['; ', ', ', ': ', ' — ', ' – ', ' - ']) {
          const idx = windowSlice.lastIndexOf(sep);
          if (idx >= Math.floor(maxLen * 0.35)) {
            splitIdx = Math.max(splitIdx, idx + sep.length - 1);
          }
        }
        if (splitIdx === -1) {
          const spaceIdx = windowSlice.lastIndexOf(' ');
          if (spaceIdx >= Math.floor(maxLen * 0.25)) {
            splitIdx = spaceIdx;
          }
        }
        if (splitIdx <= 0) {
          splitIdx = maxLen;
        }

        const head = remaining.slice(0, splitIdx).trim();
        if (head) chunks.push(head);
        remaining = remaining.slice(splitIdx).trim();
      }
      if (remaining) {
        chunks.push(remaining);
      }
    };

    let current = '';
    for (const sentence of sentences) {
      if (sentence.length > maxLen) {
        if (current) {
          chunks.push(current);
          current = '';
        }
        pushBoundedPiece(sentence);
        continue;
      }

      if (!current) {
        current = sentence;
      } else if (current.length + 1 + sentence.length <= maxLen) {
        current = `${current} ${sentence}`;
      } else {
        chunks.push(current);
        current = sentence;
      }
    }
    if (current) {
      chunks.push(current);
    }

    return chunks.filter((c) => /[\p{L}\p{N}]/u.test(c));
  };

  const stripLeadingId3v2 = (buf: Buffer): Buffer => {
    if (buf.length > 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
      const size =
        ((buf[6] & 0x7f) << 21) |
        ((buf[7] & 0x7f) << 14) |
        ((buf[8] & 0x7f) << 7) |
        (buf[9] & 0x7f);
      const offset = 10 + size;
      if (offset < buf.length) {
        return buf.subarray(offset);
      }
    }
    return buf;
  };

  const FREE_TTS_CONCURRENCY = 4;

  const sleepAbortable = (ms: number, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal?.addEventListener('abort', finish, { once: true });
    });
  };

  const fetchFreeTtsChunkMp3 = async (
    chunk: string,
    lang: string,
    parentSignal?: AbortSignal
  ): Promise<Buffer> => {
    if (parentSignal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(
      lang
    )}&q=${encodeURIComponent(chunk)}`;

    const chunkController = new AbortController();
    const onParentAbort = () => chunkController.abort(parentSignal?.reason);
    if (parentSignal) {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timeoutTimer = setTimeout(() => {
      chunkController.abort(new Error('Ücretsiz TTS isteği zaman aşımına uğradı.'));
    }, 12_000);

    try {
      const upstream = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': FREE_TTS_USER_AGENT,
          Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8',
          Referer: 'https://translate.google.com/',
        },
        signal: chunkController.signal,
      });

      if (!upstream.ok) {
        const err = new Error(`Ücretsiz TTS servisi HTTP ${upstream.status} döndürdü.`);
        (err as Error & { status?: number }).status = upstream.status;
        throw err;
      }

      const arrayBuf = await upstream.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      if (buffer.length === 0) {
        throw new Error('Ücretsiz TTS servisinden boş ses verisi döndü.');
      }
      return buffer;
    } finally {
      clearTimeout(timeoutTimer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    }
  };

  const fetchFreeTtsChunkWithRetry = async (
    chunk: string,
    lang: string,
    signal: AbortSignal
  ): Promise<Buffer> => {
    try {
      return await fetchFreeTtsChunkMp3(chunk, lang, signal);
    } catch (err) {
      if (signal.aborted) {
        throw err;
      }
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: unknown }).status)
          : 0;
      const isNonRetryableClientErr =
        status >= 400 && status < 500 && status !== 429 && status !== 408;
      if (isNonRetryableClientErr) {
        throw err;
      }
      await sleepAbortable(250, signal);
      if (signal.aborted) {
        throw err;
      }
      return await fetchFreeTtsChunkMp3(chunk, lang, signal);
    }
  };

  interface InFlightFreeTtsEntry {
    promise: Promise<Buffer>;
    controller: AbortController;
    waiters: number;
  }

  const inFlightFreeTtsRequests = new Map<string, InFlightFreeTtsEntry>();

  const handleFreeTtsRequest: express.RequestHandler = async (req, res) => {
    let clientDisconnected = false;
    let activeEntry: InFlightFreeTtsEntry | null = null;
    let decremented = false;

    const releaseWaiter = () => {
      if (decremented || !activeEntry) return;
      decremented = true;
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      if (activeEntry.waiters === 0) {
        activeEntry.controller.abort();
      }
    };

    const onReqClose = () => {
      if (!req.complete || req.aborted || req.socket?.destroyed) {
        clientDisconnected = true;
        releaseWaiter();
      }
    };
    const onResClose = () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        releaseWaiter();
      }
    };
    req.on('close', onReqClose);
    res.on('close', onResClose);

    try {
      const rawText =
        req.method === 'GET'
          ? typeof req.query.q === 'string'
            ? req.query.q
            : typeof req.query.text === 'string'
            ? req.query.text
            : ''
          : typeof req.body?.text === 'string'
          ? req.body.text
          : typeof req.body?.q === 'string'
          ? req.body.q
          : '';

      const trimmed = rawText.trim().slice(0, FREE_TTS_MAX_INPUT_CHARS);
      if (!trimmed) {
        res.status(400).json({ error: 'Seslendirilecek metin boş olamaz.' });
        return;
      }

      const rawLang =
        req.method === 'GET'
          ? typeof req.query.tl === 'string'
            ? req.query.tl
            : 'tr'
          : typeof req.body?.tl === 'string'
          ? req.body.tl
          : 'tr';
      const lang = /^[a-z]{2}(?:-[A-Z]{2})?$/i.test(rawLang.trim()) ? rawLang.trim() : 'tr';

      const chunks = splitTextForFreeTts(trimmed, FREE_TTS_MAX_CHUNK_CHARS);
      if (chunks.length === 0) {
        res.status(400).json({ error: 'Seslendirilebilir metin bulunamadı.' });
        return;
      }

      const dedupKey = crypto
        .createHash('sha256')
        .update(`${lang.toLowerCase()}|${trimmed}`)
        .digest('hex');

      let entry = inFlightFreeTtsRequests.get(dedupKey);
      if (!entry) {
        const sharedController = new AbortController();
        const jobPromise = (async (): Promise<Buffer> => {
          const rawBuffers: Buffer[] = new Array<Buffer>(chunks.length);
          let nextIdx = 0;
          const workerCount = Math.min(FREE_TTS_CONCURRENCY, chunks.length);
          await Promise.all(
            Array.from({ length: workerCount }, async () => {
              try {
                while (!sharedController.signal.aborted) {
                  const idx = nextIdx++;
                  if (idx >= chunks.length) break;
                  rawBuffers[idx] = await fetchFreeTtsChunkWithRetry(
                    chunks[idx],
                    lang,
                    sharedController.signal
                  );
                }
              } catch (workerErr) {
                if (!sharedController.signal.aborted) {
                  sharedController.abort();
                }
                throw workerErr;
              }
            })
          );

          if (sharedController.signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          const buffers = rawBuffers.map((buf, idx) =>
            idx === 0 ? buf : stripLeadingId3v2(buf)
          );
          return Buffer.concat(buffers);
        })();

        entry = {
          promise: jobPromise,
          controller: sharedController,
          waiters: 0,
        };
        inFlightFreeTtsRequests.set(dedupKey, entry);
        void jobPromise
          .catch(() => {})
          .finally(() => {
            if (inFlightFreeTtsRequests.get(dedupKey) === entry) {
              inFlightFreeTtsRequests.delete(dedupKey);
            }
          });
      }

      activeEntry = entry;
      entry.waiters += 1;

      const mergedMp3 = await entry.promise;

      if (clientDisconnected || res.writableEnded) {
        return;
      }

      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(mergedMp3.length));
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(mergedMp3);
    } catch (err: unknown) {
      if (clientDisconnected || res.writableEnded) {
        return;
      }
      console.error('Free TTS API error:', err);
      const status =
        err instanceof Error && /HTTP\s+429/i.test(err.message)
          ? 429
          : 502;
      res.status(status).json({
        error:
          status === 429
            ? 'Ücretsiz seslendirme servisi geçici hız sınırına ulaştı. Lütfen kısa bir süre bekleyin.'
            : 'Ücretsiz bulut seslendirme verisi alınamadı.',
      });
    } finally {
      releaseWaiter();
      req.off('close', onReqClose);
      res.off('close', onResClose);
    }
  };

  app.get('/api/tts/free', freeTtsRateLimiter, requireOptionalAccessPin, handleFreeTtsRequest);
  app.post('/api/tts/free', freeTtsRateLimiter, requireOptionalAccessPin, handleFreeTtsRequest);

  app.post(
    '/api/scraper/inspect',
    scraperRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      try {
        const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!url) {
          res.status(400).json({ error: 'Lütfen geçerli bir web adresi (URL) girin.' });
          return;
        }
        const result = await inspectNovelUrl(url);
        res.json(result);
      } catch (err: unknown) {
        console.error('Scraper inspect API error:', err);
        const status = err instanceof ScraperError ? err.statusCode : 400;
        const blocked =
          (err instanceof ScraperError && err.isCloudflareBlocked) ||
          status === 403 ||
          status === 429 ||
          status === 503;
        const message = getSafePublicErrorMessage(
          status,
          'Sayfa bağlantıları taranırken bir hata oluştu.',
          err
        );
        res.status(status).json({ error: message, blocked });
      }
    }
  );

  app.post(
    '/api/scraper/chapter',
    scraperRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      try {
        const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!url) {
          res.status(400).json({ error: 'Bölüm adresi (URL) eksik.' });
          return;
        }
        const result = await fetchChapterContent(url);
        res.json(result);
      } catch (err: unknown) {
        console.error('Scraper chapter API error:', err);
        const status = err instanceof ScraperError ? err.statusCode : 400;
        const blocked =
          (err instanceof ScraperError && err.isCloudflareBlocked) ||
          status === 403 ||
          status === 429 ||
          status === 503;
        const message = getSafePublicErrorMessage(
          status,
          'Bölüm içeriği alınırken bir hata oluştu.',
          err
        );
        res.status(status).json({ error: message, blocked });
      }
    }
  );

  app.post(
    '/api/scrape',
    scraperRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      try {
        const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!url) {
          res.status(400).json({ error: 'Lütfen geçerli bir web adresi (URL) girin.' });
          return;
        }
        const mode = typeof req.body?.mode === 'string' ? req.body.mode : 'chapter';
        const result =
          mode === 'inspect' ? await inspectNovelUrl(url) : await fetchChapterContent(url);
        res.json(result);
      } catch (err: unknown) {
        console.error('Scrape API error:', err);
        const status = err instanceof ScraperError ? err.statusCode : 400;
        const blocked =
          (err instanceof ScraperError && err.isCloudflareBlocked) ||
          status === 403 ||
          status === 429 ||
          status === 503;
        const message = getSafePublicErrorMessage(
          status,
          'Sayfa içeriği alınırken bir hata oluştu.',
          err
        );
        res.status(status).json({ error: message, blocked });
      }
    }
  );

  app.post(
    '/api/fetch-html',
    scraperRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
      try {
        const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!url) {
          res.status(400).json({ error: 'Lütfen geçerli bir web adresi (URL) girin.', blocked: false });
          return;
        }
        const result = await fetchRawHtmlSource(url);
        res.json(result);
      } catch (err: unknown) {
        console.error('Fetch raw HTML API error:', err);
        const status = err instanceof ScraperError ? err.statusCode : 400;
        const blocked =
          (err instanceof ScraperError && err.isCloudflareBlocked) ||
          status === 403 ||
          status === 429 ||
          status === 503;
        const message = blocked
          ? 'Bu site otomatik HTML çekmeyi engelliyor (Cloudflare). Aşağıdaki Tarayıcı İçi İndirici (Yer İmi) kodunu kullanın.'
          : getSafePublicErrorMessage(
              status,
              'Sayfanın HTML kaynağı getirilemedi.',
              err
            );
        res.status(status).json({ error: message, blocked });
      }
    }
  );

  const VALID_SCRAPE_JOB_ID_RE = /^sjob_[a-f0-9]{16,64}$/i;

  app.get(
    '/api/scraper/jobs/:jobId',
    scraperJobPollRateLimiter,
    requireOptionalAccessPin,
    (req, res) => {
      const jobId = String(req.params.jobId || '').trim();
      if (!VALID_SCRAPE_JOB_ID_RE.test(jobId)) {
        res.status(400).json({ error: 'Geçersiz indirme işi kimliği.' });
        return;
      }
      const since = Number(req.query.since ?? 0);
      const limit = Number(req.query.limit ?? 20);
      const snapshot = pollServerScrapeJob(jobId, since, limit);
      if (!snapshot) {
        res.status(404).json({
          error: 'Sunucu indirme işi bulunamadı.',
          code: 'JOB_NOT_FOUND'
        });
        return;
      }
      res.json(snapshot);
    }
  );

  app.post(
    '/api/scraper/jobs/:jobId/ack',
    scraperJobPollRateLimiter,
    requireOptionalAccessPin,
    (req, res) => {
      const jobId = String(req.params.jobId || '').trim();
      if (!VALID_SCRAPE_JOB_ID_RE.test(jobId)) {
        res.status(400).json({ error: 'Geçersiz indirme işi kimliği.' });
        return;
      }
      const upToSeq = Number(req.body?.upToSeq ?? 0);
      const ok = acknowledgeServerScrapeJob(jobId, upToSeq);
      if (!ok) {
        res.status(404).json({
          error: 'Sunucu indirme işi bulunamadı.',
          code: 'JOB_NOT_FOUND'
        });
        return;
      }
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/scraper/jobs/:jobId/stop',
    scraperRateLimiter,
    requireOptionalAccessPin,
    (req, res) => {
      const jobId = String(req.params.jobId || '').trim();
      if (!VALID_SCRAPE_JOB_ID_RE.test(jobId)) {
        res.status(400).json({ error: 'Geçersiz indirme işi kimliği.' });
        return;
      }
      const ok = stopServerScrapeJob(jobId);
      if (!ok) {
        res.status(404).json({
          error: 'Sunucu indirme işi bulunamadı.',
          code: 'JOB_NOT_FOUND'
        });
        return;
      }
      res.json({ ok: true });
    }
  );

  app.post(
    '/api/scrape/force-clear',
    scraperRateLimiter,
    requireOptionalAccessPin,
    (req, res) => {
      const host =
        typeof req.body?.host === 'string' ? req.body.host.trim().slice(0, 120) : undefined;
      const bookId =
        typeof req.body?.bookId === 'string' ? req.body.bookId.trim().slice(0, 120) : undefined;
      const cleared = forceClearScrapeQueue({
        ...(host ? { host } : {}),
        ...(bookId ? { bookId } : {})
      });
      res.json({ ok: true, cleared });
    }
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API uç noktası bulunamadı.' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api')) {
        console.error('Unhandled API middleware error:', err);
        const rawStatus =
          typeof err === 'object' &&
          err !== null &&
          'status' in err &&
          typeof err.status === 'number'
            ? err.status
            : 500;
        const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
        const message = getSafePublicErrorMessage(
          status,
          'Sunucu isteği işlenirken beklenmeyen bir hata oluştu.'
        );
        res.status(status).json({ error: message });
        return;
      }
      next(err);
    }
  );

  const httpServer = http.createServer(app);

  // Explicit external bookmarklet script route (before Vite, express.static, and SPA catch-all)
  app.get('/bookmarklet.js', (_req, res) => {
    const bookmarkletPath =
      process.env.NODE_ENV === 'production'
        ? path.resolve(__dirname, 'dist', 'bookmarklet.js')
        : path.resolve(__dirname, 'public', 'bookmarklet.js');
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(bookmarkletPath);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');

    // Explicit Service Worker route BEFORE express.static and SPA catch-all
    app.get('/sw.js', (_req, res) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
      res.sendFile(path.join(distPath, 'sw.js'));
    });

    // Explicit build-generated offline precache manifest route
    app.get('/sw-assets.json', (_req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'sw-assets.json'));
    });

    // Explicit Web App Manifest route with standard MIME type
    app.get(['/manifest.json', '/manifest.webmanifest'], (_req, res) => {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'manifest.json'));
    });

    app.use(
      express.static(distPath, {
        setHeaders(res, filePath) {
          if (path.basename(filePath) === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (req, res) => {
      if (
        req.path.startsWith('/assets/') ||
        /\.(?:js|mjs|css|map|woff|woff2|png|jpg|jpeg|svg|ico|webp)$/i.test(req.path)
      ) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  if (process.env.NODE_ENV === 'production' && !CONFIGURED_ACCESS_PIN) {
    console.warn(
      '[GÜVENLİK UYARISI] NODE_ENV=production ortamında OBLIVION_ACCESS_PIN tanımlı değil! Tüm /api/* uç noktaları PIN doğrulaması olmadan erişime açıktır. Üretim ortamında güçlü bir OBLIVION_ACCESS_PIN tanımlayın.'
    );
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`OBLIVION server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
