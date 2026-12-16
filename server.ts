import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'url';
import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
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
  pollServerScrapeJob,
  stopServerScrapeJob
} from './server/scrapeQueue.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

type PoolKeyStatus = 'active' | 'standby' | 'rate_limited';

interface KeyPoolEntry {
  id: string;
  label: string;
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
  if (newEvents.length === 0) return;
  const existing: ServerKeyEvent[] = Array.isArray(res.locals._oblivionKeyEvents)
    ? (res.locals._oblivionKeyEvents as ServerKeyEvent[])
    : [];
  const merged = [...existing, ...newEvents];
  res.locals._oblivionKeyEvents = merged;
  res.setHeader('X-Oblivion-Key-Events', JSON.stringify(merged));
}

async function executeWithKeyPool<T>(
  mode: 'text' | 'tts',
  operation: (ai: GoogleGenAI) => Promise<T>
): Promise<T> {
  refreshPoolStatuses();
  if (geminiKeyPool.length === 0) {
    throw new NoPoolKeysError();
  }

  let attempts = 0;
  let lastError: unknown;

  while (attempts < geminiKeyPool.length) {
    refreshPoolStatuses();
    let candidateIdx = -1;
    for (let offset = 0; offset < geminiKeyPool.length; offset++) {
      const idx = (activePoolIndex + offset) % geminiKeyPool.length;
      if (geminiKeyPool[idx].status !== 'rate_limited') {
        candidateIdx = idx;
        break;
      }
    }

    if (candidateIdx === -1) {
      throw new PoolExhaustedError();
    }

    activePoolIndex = candidateIdx;
    const entry = geminiKeyPool[candidateIdx];
    entry.status = 'active';
    geminiKeyPool.forEach((item, idx) => {
      if (idx !== candidateIdx && item.status !== 'rate_limited') {
        item.status = 'standby';
      }
    });

    try {
      return await operation(mode === 'tts' ? entry.ttsAi : entry.textAi);
    } catch (err) {
      lastError = err;
      const status = extractGeminiStatus(err);
      if (status === 429) {
        entry.status = 'rate_limited';
        entry.cooldownUntil = Date.now() + 90_000;
        activePoolIndex = (candidateIdx + 1) % geminiKeyPool.length;
        attempts++;
        continue;
      }
      throw err;
    }
  }

  if (extractGeminiStatus(lastError) === 429) {
    throw new PoolExhaustedError();
  }
  throw lastError;
}

async function executeWithRequestKeyPool<T>(
  req: express.Request,
  res: express.Response,
  mode: 'text' | 'tts',
  operation: (ai: GoogleGenAI) => Promise<T>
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
        const result = await operation(ai);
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
    recordKeyEventsHeader(res, events);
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

const TRANSLATION_STYLE_INSTRUCTIONS: Record<'xianxia' | 'litrpg' | 'modern', string> = {
  xianxia:
    '\n\nÜSLUP PROFİLİ — XIANXIA / FANTASTİK: Resmi hitapları (Usta, Kıdemli, Tarikat, Genç Efendi, Kıdemli Kardeş vb.), mezhep/klan adlarını ve gelişim (cultivation) aşaması terimlerini özenle koru; epik, akıcı ve edebi bir Türkçe kullan.',
  litrpg:
    '\n\nÜSLUP PROFİLİ — LİTRPG / SİSTEM: Oyun arayüzü bildirimlerini, köşeli parantez ([...]) mesajlarını, durum (stat) pencerelerini, seviye/puan değerlerini ve yetenek açıklamalarını net, düzenli ve teknik bütünlüğünü bozmadan Türkçeye aktar.',
  modern:
    '\n\nÜSLUP PROFİLİ — MODERN / GÜNLÜK: Karakter diyaloglarını ve anlatımı yapay kalıplardan uzak, doğal, akıcı ve güncel konuşma Türkçesine uyarla.',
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

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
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

      const response = await executeWithRequestKeyPool(req, res, 'text', (ai) =>
        withGeminiTimeout((abortSignal) =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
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
        const initialUsedRelay = Boolean(req.body?.initialUsedRelay);
        const rawTargets = Array.isArray(req.body?.targets) ? req.body.targets : [];

        const job = await createServerScrapeJob({
          bookTitle,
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

      const response = await executeWithRequestKeyPool(req, res, 'text', (ai) =>
        withGeminiTimeout((abortSignal) =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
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

  const generateWithTranslationModel = async (
    req: express.Request,
    res: express.Response,
    params: {
      contents: string;
      systemInstruction: string;
      responseSchema?: Record<string, unknown>;
    }
  ) => {
    const modelsToTry = ['gemini-2.5-flash', 'gemini-4-hydrogen'];
    let lastError: unknown;

    for (let i = 0; i < modelsToTry.length; i++) {
      const model = modelsToTry[i];
      try {
        return await executeWithRequestKeyPool(req, res, 'text', (ai) =>
          withGeminiTimeout(
            (abortSignal) =>
              ai.models.generateContent({
                model,
                contents: params.contents,
                config: {
                  abortSignal,
                  systemInstruction: params.systemInstruction,
                  ...(params.responseSchema
                    ? {
                        responseMimeType: 'application/json',
                        responseSchema: params.responseSchema as never,
                      }
                    : {}),
                },
              }),
            GEMINI_REQUEST_TIMEOUT_MS
          )
        );
      } catch (err) {
        lastError = err;
        const status = extractGeminiStatus(err);
        if ((status === 404 || status === 503) && i < modelsToTry.length - 1) {
          continue;
        }
        throw err;
      }
    }
    throw lastError;
  };

  interface SanitizedGlossaryRule {
    find: string;
    replaceWith: string;
  }

  const sanitizeGlossaryRules = (raw: unknown): SanitizedGlossaryRule[] => {
    if (!Array.isArray(raw)) return [];
    const rules: SanitizedGlossaryRule[] = [];
    for (const entry of raw.slice(0, 150)) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const find = typeof item.find === 'string' ? item.find.trim().slice(0, 120) : '';
      const replaceWith =
        typeof item.replaceWith === 'string' ? item.replaceWith.trim().slice(0, 120) : '';
      if (!find || !replaceWith) continue;
      rules.push({ find, replaceWith });
    }
    return rules;
  };

  const formatGlossaryInstruction = (rules: SanitizedGlossaryRule[]): string => {
    if (rules.length === 0) return '';
    const lines = rules.map((r) => `- "${r.find}" => "${r.replaceWith}"`).join('\n');
    return `\n\nTERİM SÖZLÜĞÜ KURALLARI (Birebir uygula, özel isim ve terimleri tutarlı kullan):\n${lines}`;
  };

  app.post(
    '/api/translate/metadata',
    translateRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
    try {
      if (!hasAnyExecutionKeySource(req)) {
        res.status(503).json({
          error: 'Çeviri servisi için API anahtarı yapılandırılmamış. Ayarlar > API Yönetimi sekmesinden anahtar ekleyin.',
          code: 'NO_API_KEY',
        });
        return;
      }

      const translateBookMeta = req.body?.translateBookMeta !== false;
      const bookTitle =
        typeof req.body?.bookTitle === 'string' ? req.body.bookTitle.trim().slice(0, 220) : '';
      const rawNotes =
        typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 4000) : '';
      const glossary = sanitizeGlossaryRules(req.body?.termDictionary);
      const rawStyle = req.body?.translationStyle;
      const styleKey: 'xianxia' | 'litrpg' | 'modern' =
        rawStyle === 'litrpg' || rawStyle === 'modern' || rawStyle === 'xianxia'
          ? rawStyle
          : 'xianxia';

      const rawTitles: unknown[] = Array.isArray(req.body?.chapterTitles)
        ? req.body.chapterTitles
        : [];
      const sanitizedTitles: Array<{ index: number; title: string }> = [];
      for (const item of rawTitles.slice(0, 60)) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const index = Number(rec.index);
        const title =
          typeof rec.title === 'string' ? rec.title.trim().slice(0, 220) : '';
        if (!Number.isInteger(index) || index < 0 || !title) continue;
        sanitizedTitles.push({ index, title });
      }

      if (!translateBookMeta && sanitizedTitles.length === 0) {
        res.status(400).json({ error: 'Çevrilecek başlık veya bilgi bulunamadı.' });
        return;
      }

      const glossaryBlock = formatGlossaryInstruction(glossary);
      const styleBlock = TRANSLATION_STYLE_INSTRUCTIONS[styleKey];
      const systemInstruction =
        'Sen ödüllü bir edebiyat ve fantastik roman çevirmenisin. Verilen kitap adını, açıklamasını ve bölüm başlıklarını kaynak metnin anlamını ve üslubunu koruyarak akıcı, edebi, doğal bir Türkçeye çevir. Zaten Türkçe olan ifadeleri bozmadan doğal hale getir. Özel isimlerde ve terimlerde sözlüğe birebir sadık kal.' +
        styleBlock +
        glossaryBlock;

      const payloadObj = {
        bookTitle: translateBookMeta ? bookTitle : '',
        notes: translateBookMeta ? rawNotes : '',
        chapterTitles: sanitizedTitles,
      };

      const response = await generateWithTranslationModel(req, res, {
        contents: `Aşağıdaki JSON verisindeki metinleri Türkçeye çevir ve aynı JSON şemasıyla döndür. Bölüm index numaralarını kesinlikle değiştirme.\n\n${JSON.stringify(payloadObj)}`,
        systemInstruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            translatedBookTitle: { type: Type.STRING },
            translatedNotes: { type: Type.STRING },
            translatedChapterTitles: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.INTEGER },
                  title: { type: Type.STRING },
                },
                required: ['index', 'title'],
              },
            },
          },
          required: ['translatedBookTitle', 'translatedNotes', 'translatedChapterTitles'],
        },
      });

      const rawJson = (response?.text ?? '').trim();
      let parsed: {
        translatedBookTitle?: unknown;
        translatedNotes?: unknown;
        translatedChapterTitles?: unknown;
      };
      try {
        parsed = JSON.parse(rawJson) as typeof parsed;
      } catch {
        res.status(502).json({ error: 'Çeviri yanıtı işlenemedi. Lütfen tekrar deneyin.' });
        return;
      }

      const titleMap = new Map<number, string>();
      if (Array.isArray(parsed.translatedChapterTitles)) {
        for (const entry of parsed.translatedChapterTitles) {
          if (!entry || typeof entry !== 'object') continue;
          const rec = entry as Record<string, unknown>;
          const idx = Number(rec.index);
          const t = typeof rec.title === 'string' ? rec.title.trim() : '';
          if (Number.isInteger(idx) && t) {
            titleMap.set(idx, t);
          }
        }
      }

      const translatedChapterTitles = sanitizedTitles.map((orig) => ({
        index: orig.index,
        title: titleMap.get(orig.index) || orig.title,
      }));

      res.json({
        translatedBookTitle:
          translateBookMeta &&
          typeof parsed.translatedBookTitle === 'string' &&
          parsed.translatedBookTitle.trim()
            ? parsed.translatedBookTitle.trim()
            : bookTitle,
        translatedNotes:
          translateBookMeta && typeof parsed.translatedNotes === 'string'
            ? parsed.translatedNotes.trim()
            : rawNotes,
        translatedChapterTitles,
      });
    } catch (err: unknown) {
      console.error('Metadata translate API error:', err);
      const status = extractGeminiStatus(err);
      const code =
        err instanceof PoolExhaustedError
          ? err.code
          : status === 429
          ? 'RATE_LIMIT'
          : undefined;
      const message =
        status === 429
          ? 'Gemini API kullanım kotası veya hız limiti (429) aşıldı.'
          : status === 401 || status === 403
          ? 'Gemini API anahtarı doğrulanamadı. Ayarlar > API Yönetimi bölümünü kontrol edin.'
          : getSafePublicErrorMessage(
              status,
              'Kitap bilgileri çevrilirken bir hata oluştu.',
              err
            );
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message, code });
    }
  });

  app.post(
    '/api/translate/mega-batch',
    translateRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
    try {
      if (!hasAnyExecutionKeySource(req)) {
        res.status(503).json({
          error: 'Çeviri servisi için API anahtarı yapılandırılmamış. Ayarlar > API Yönetimi sekmesinden anahtar ekleyin.',
          code: 'NO_API_KEY',
        });
        return;
      }

      const rawPayload = typeof req.body?.payload === 'string' ? req.body.payload.trim() : '';
      if (!rawPayload) {
        res.status(400).json({ error: 'Çevrilecek bölüm paketi boş.' });
        return;
      }
      if (rawPayload.length > 32000) {
        res.status(413).json({ error: 'Paket boyutu izin verilen sınırı aşıyor.' });
        return;
      }

      const bookTitle =
        typeof req.body?.bookTitle === 'string' ? req.body.bookTitle.trim().slice(0, 220) : '';
      const glossary = sanitizeGlossaryRules(req.body?.termDictionary);
      const rawStyle = req.body?.translationStyle;
      const styleKey: 'xianxia' | 'litrpg' | 'modern' =
        rawStyle === 'litrpg' || rawStyle === 'modern' || rawStyle === 'xianxia'
          ? rawStyle
          : 'xianxia';

      const glossaryBlock = formatGlossaryInstruction(glossary);
      const styleBlock = TRANSLATION_STYLE_INSTRUCTIONS[styleKey];
      const repairHintBlock = req.body?.repairHint
        ? '\n7. ONARIM NOTU: Önceki denemede eksik veya İngilizce kalan yerler oldu. Tüm cümleleri eksiksiz ve tamamen Türkçeye çevir.'
        : '';

      const systemInstruction =
        'Sen deneyimli bir edebi roman çevirmenisin. Sana <BOLUM_BASLANGIC id="..."> ... </BOLUM_BITIS> etiketleri içinde birden fazla roman bölümü verilecek. Tüm bölümleri anlam kaybı olmadan, akıcı, edebi ve doğal bir Türkçeye çevir.\n' +
        'KESİN YAPI VE ETİKET KURALLARI:\n' +
        '1. Her bölüm için girişteki <BOLUM_BASLANGIC id="..."> etiketini, <BASLIK>...</BASLIK> etiketini, her <p id="...">...</p> paragraf etiketini ve kapanıştaki </BOLUM_BITIS> etiketini AYNI id numaraları ve AYNI sırayla koru.\n' +
        '2. Paragraf birleştirme, paragraf bölme, id numarası değiştirme veya bölüm atlama kesinlikle yapma.\n' +
        '3. Paragrafların içindeki <em>...</em>, <strong>...</strong>, <u>...</u>, <s>...</s>, <sup>...</sup>, <sub>...</sub>, <br/> ve <img .../> biçim etiketlerini koru; görsel yer tutucu olan <img .../> etiketlerini ASLA silme.\n' +
        '4. Yanıtını doğrudan <BOLUM_BASLANGIC ...> ile başlat ve </BOLUM_BITIS> ile bitir. Markdown kod bloğu (```), ek açıklama veya not yazma.\n' +
        '5. Diyalog tırnaklarını (“...”, "...", —) ve noktalama bütünlüğünü koru.\n' +
        '6. Zaten akıcı Türkçe olan kısımları anlamı bozmadan doğal tut.' +
        repairHintBlock +
        styleBlock +
        glossaryBlock;

      const userPrompt = [
        bookTitle ? `Kitap Adı: ${bookTitle}` : '',
        'Aşağıdaki paketlenmiş bölümleri etiket yapısını ve paragraf/bölüm id numaralarını birebir koruyarak Türkçeye çevir:',
        '',
        rawPayload,
      ]
        .filter(Boolean)
        .join('\n');

      const response = await generateWithTranslationModel(req, res, {
        contents: userPrompt,
        systemInstruction,
      });

      const rawText = (response?.text ?? '').trim();
      const finishReason = response?.candidates?.[0]?.finishReason || 'STOP';

      if (!rawText) {
        res.status(502).json({
          error: 'Paket çeviri yanıtı alınamadı, tekli moda geçiliyor.',
          code: 'MEGA_BATCH_FALLBACK',
        });
        return;
      }

      res.json({
        rawText,
        finishReason,
      });
    } catch (err: unknown) {
      console.error('Mega-Batch translate API error:', err);
      const status = extractGeminiStatus(err);
      const isTimeout =
        status === 504 ||
        status === 408 ||
        /zaman aşımı|timeout|timed out/i.test(extractErrorMessageText(err));
      if (isTimeout) {
        res.status(502).json({
          error: 'Paket çeviri yanıtı alınamadı, tekli moda geçiliyor.',
          code: 'MEGA_BATCH_FALLBACK',
        });
        return;
      }
      const code =
        err instanceof PoolExhaustedError
          ? err.code
          : status === 429
          ? 'RATE_LIMIT'
          : undefined;
      const message =
        status === 429
          ? 'Gemini API kullanım kotası veya hız limiti (429) aşıldı.'
          : status === 401 || status === 403
          ? 'Gemini API anahtarı doğrulanamadı. Ayarlar > API Yönetimi bölümünü kontrol edin.'
          : getSafePublicErrorMessage(status, 'Paket çeviri sırasında bir hata oluştu.', err);
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message, code });
    }
  });

  app.post(
    '/api/translate/chapter',
    translateRateLimiter,
    requireOptionalAccessPin,
    async (req, res) => {
    try {
      if (!hasAnyExecutionKeySource(req)) {
        res.status(503).json({
          error: 'Çeviri servisi için API anahtarı yapılandırılmamış. Ayarlar > API Yönetimi sekmesinden anahtar ekleyin.',
          code: 'NO_API_KEY',
        });
        return;
      }

      const bookTitle =
        typeof req.body?.bookTitle === 'string' ? req.body.bookTitle.trim().slice(0, 220) : '';
      const chapterTitle =
        typeof req.body?.chapterTitle === 'string' ? req.body.chapterTitle.trim().slice(0, 220) : '';
      const translateTitle = req.body?.translateTitle !== false;
      const glossary = sanitizeGlossaryRules(req.body?.termDictionary);
      const rawStyle = req.body?.translationStyle;
      const styleKey: 'xianxia' | 'litrpg' | 'modern' =
        rawStyle === 'litrpg' || rawStyle === 'modern' || rawStyle === 'xianxia'
          ? rawStyle
          : 'xianxia';

      const rawParagraphs: unknown[] = Array.isArray(req.body?.paragraphs)
        ? req.body.paragraphs
        : [];
      const paragraphs: string[] = [];
      for (const p of rawParagraphs.slice(0, 180)) {
        if (typeof p !== 'string') continue;
        const cleaned = p.trim().slice(0, 5000);
        if (cleaned.length > 0) {
          paragraphs.push(cleaned);
        }
      }

      if (paragraphs.length === 0) {
        res.status(400).json({ error: 'Çevrilecek bölüm paragrafı bulunamadı.' });
        return;
      }

      const glossaryBlock = formatGlossaryInstruction(glossary);
      const styleBlock = TRANSLATION_STYLE_INSTRUCTIONS[styleKey];
      const repairHintBlock = req.body?.repairHint
        ? '\n5. ÖNEMLİ ONARIM NOTU: Önceki çeviri denemesi yarım kesilmiş veya İngilizce ifadeler bırakmıştı. Hiçbir cümleyi atlamadan, kısaltmadan veya İngilizce bırakmadan TAMAMINI eksiksiz Türkçeye çevir.'
        : '';
      const systemInstruction =
        'Sen deneyimli bir edebi roman çevirmenisin. Verilen roman bölümünü anlam kaybı olmadan, akıcı, edebi ve doğal bir Türkçeye çevir.\n' +
        'KESİN KURALLAR:\n' +
        '1. Girdi dizisindeki her bir paragrafı birebir aynı sırada çevir ve ÇIKTI dizisinin eleman sayısını girdi dizisiyle TAM OLARAK EŞİT tut.\n' +
        '2. Paragraf birleştirme, bölme veya metin atlama yapma.\n' +
        '3. Diyalog tırnaklarını (“...”, "...", —) ve noktalama bütünlüğünü özenle koru.\n' +
        '4. Zaten akıcı Türkçe olan paragrafları gerekmedikçe bozma.' +
        repairHintBlock +
        styleBlock +
        glossaryBlock;

      const userPayload = {
        bookTitle,
        chapterTitle: translateTitle ? chapterTitle : '',
        paragraphs,
      };

      const response = await generateWithTranslationModel(req, res, {
        contents: `Aşağıdaki bölüm başlığını ve ${paragraphs.length} adet paragrafı Türkçeye çevir. "translatedParagraphs" dizisi mutlaka ${paragraphs.length} elemanlı olmalıdır.\n\n${JSON.stringify(userPayload)}`,
        systemInstruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            translatedTitle: { type: Type.STRING },
            translatedParagraphs: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['translatedTitle', 'translatedParagraphs'],
        },
      });

      const rawJson = (response?.text ?? '').trim();
      let parsed: {
        translatedTitle?: unknown;
        translatedParagraphs?: unknown;
      };
      try {
        parsed = JSON.parse(rawJson) as typeof parsed;
      } catch {
        res.status(502).json({ error: 'Bölüm çeviri yanıtı ayrıştırılamadı.' });
        return;
      }

      const rawOut = Array.isArray(parsed.translatedParagraphs)
        ? parsed.translatedParagraphs.map((item) => (typeof item === 'string' ? item.trim() : ''))
        : [];

      if (rawOut.length === 0) {
        res.status(502).json({ error: 'Çevrilmiş paragraf üretilemedi.' });
        return;
      }

      const alignedParagraphs = paragraphs.map((orig, idx) => {
        const candidate = rawOut[idx];
        return candidate && candidate.length > 0 ? candidate : orig;
      });

      // If Gemini merged or returned extra trailing lines beyond input length, append extras to the final paragraph only if needed
      if (rawOut.length > paragraphs.length) {
        const extras = rawOut.slice(paragraphs.length).filter((x) => x.length > 0);
        if (extras.length > 0) {
          alignedParagraphs[alignedParagraphs.length - 1] = [
            alignedParagraphs[alignedParagraphs.length - 1],
            ...extras,
          ].join(' ');
        }
      }

      res.json({
        translatedTitle:
          translateTitle &&
          typeof parsed.translatedTitle === 'string' &&
          parsed.translatedTitle.trim()
            ? parsed.translatedTitle.trim()
            : chapterTitle,
        translatedParagraphs: alignedParagraphs,
      });
    } catch (err: unknown) {
      console.error('Chapter translate API error:', err);
      const status = extractGeminiStatus(err);
      const code =
        err instanceof PoolExhaustedError
          ? err.code
          : status === 429
          ? 'RATE_LIMIT'
          : undefined;
      const message =
        status === 429
          ? 'Gemini API kullanım kotası veya hız limiti (429) aşıldı.'
          : status === 401 || status === 403
          ? 'Gemini API anahtarı doğrulanamadı. Ayarlar > API Yönetimi bölümünü kontrol edin.'
          : getSafePublicErrorMessage(status, 'Bölüm çevrilirken bir hata oluştu.', err);
      res.status(status >= 400 && status < 600 ? status : 500).json({ error: message, code });
    }
  });

  app.post('/api/tts', ttsRateLimiter, requireOptionalAccessPin, async (req, res) => {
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

      const response = await executeWithRequestKeyPool(req, res, 'tts', (ai) =>
        withGeminiTimeout((abortSignal) =>
          ai.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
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
      );

      const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const base64Audio = inlineData?.data;

      if (!base64Audio) {
        res.status(502).json({ error: 'Ses verisi üretilemedi.' });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: inlineData?.mimeType || 'audio/wav',
      });
    } catch (err: unknown) {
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

  const handleFreeTtsRequest: express.RequestHandler = async (req, res) => {
    const requestAbortController = new AbortController();
    const onReqClose = () => {
      if (!req.complete || req.aborted || req.socket?.destroyed) {
        requestAbortController.abort();
      }
    };
    const onResClose = () => {
      if (!res.writableEnded) {
        requestAbortController.abort();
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

      const rawBuffers: Buffer[] = new Array<Buffer>(chunks.length);
      let nextIdx = 0;
      const workerCount = Math.min(FREE_TTS_CONCURRENCY, chunks.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (!requestAbortController.signal.aborted) {
            const idx = nextIdx++;
            if (idx >= chunks.length) break;
            rawBuffers[idx] = await fetchFreeTtsChunkWithRetry(
              chunks[idx],
              lang,
              requestAbortController.signal
            );
          }
        })
      );

      if (requestAbortController.signal.aborted || res.writableEnded) {
        return;
      }

      const buffers = rawBuffers.map((buf, idx) =>
        idx === 0 ? buf : stripLeadingId3v2(buf)
      );

      const mergedMp3 = Buffer.concat(buffers);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(mergedMp3.length));
      res.setHeader(
        'Cache-Control',
        CONFIGURED_ACCESS_PIN ? 'private, max-age=3600' : 'public, max-age=3600'
      );
      res.status(200).send(mergedMp3);
    } catch (err: unknown) {
      if (requestAbortController.signal.aborted || res.writableEnded) {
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
    express.json({ limit: '16kb' }),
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

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (base === 'sw.js' || base === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`OBLIVION server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
