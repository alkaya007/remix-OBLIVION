import { GoogleGenAI } from '@google/genai';

export type TranslationStyleV2 = 'litrpg' | 'xianxia' | 'dark_fantasy' | 'modern';

export type TranslationErrorCodeV2 =
  | 'INVALID_KEY'
  | 'RATE_LIMIT'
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

export interface TestConnectionResultV2 {
  ok: true;
  model: string;
  latencyMs: number;
}

export const MAX_CHUNK_CHARS_V2 = 3500;
export const GEMINI_CHUNK_TIMEOUT_MS_V2 = 35_000;
export const GEMINI_TEST_TIMEOUT_MS_V2 = 20_000;

export const TRANSLATION_MODEL_CHAIN_V2 = [
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const;

export const ALLOWED_MODELS = new Set<string>(TRANSLATION_MODEL_CHAIN_V2);

const STYLE_INSTRUCTIONS_V2: Record<TranslationStyleV2, string> = {
  litrpg:
    'ÜSLUP — LİTRPG / SİSTEM: Oyun arayüzü bildirimlerini, köşeli parantez içindeki sistem mesajlarını ([Seviye Atladın], [Durum], [Yetenek], [Görev] vb.), durum (stat) pencerelerini, seviye/puan değerlerini ve yetenek adlarını köşeli parantez yapısını koruyarak net, düzenli ve tutarlı bir Türkçeyle çevir.',
  xianxia:
    'ÜSLUP — XIANXIA / WUXIA: Resmi hitapları (Usta, Kıdemli, Tarikat, Genç Efendi, Kıdemli Kardeş vb.), mezhep/klan adlarını, dövüş tekniklerini ve gelişim (cultivation) aşaması terimlerini özenle koru; epik, akıcı ve edebi bir Türkçe kullan.',
  dark_fantasy:
    'ÜSLUP — KARANLIK FANTASTİK: Karanlık, tekinsiz ve gotik atmosferi koru; kadim unvanları, büyü/lanet terminolojisini ve ağırbaşlı diyalog tonunu güçlü, etkileyici ve edebi bir Türkçeyle aktar.',
  modern:
    'ÜSLUP — MODERN / AKICI: Karakter diyaloglarını ve anlatımı yapay çeviri kalıplarından uzak, doğal, akıcı ve güncel konuşma Türkçesine uyarla.',
};

export class TranslationServiceError extends Error {
  public readonly code: TranslationErrorCodeV2;
  public readonly httpStatus: number;
  public readonly detail: string;
  public readonly retryAfterSec?: number;
  public readonly isDailyQuota?: boolean;

  constructor(options: {
    code: TranslationErrorCodeV2;
    httpStatus: number;
    message: string;
    detail: string;
    retryAfterSec?: number;
    isDailyQuota?: boolean;
  }) {
    super(options.message);
    this.name = 'TranslationServiceError';
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.detail = sanitizeTechnicalDetail(options.detail);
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
}

export function sanitizeTechnicalDetail(raw: string): string {
  return String(raw || '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[API_KEY_REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 420);
}

function extractErrorMessage(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message || '';
  if (typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === 'string') return rec.message;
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
  if (/\b401\b|UNAUTHENTICATED/i.test(msg)) return 401;
  if (/\b403\b|PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) return 403;
  if (/\b404\b|NOT_FOUND/i.test(msg)) return 404;
  if (/\b503\b|UNAVAILABLE|overloaded/i.test(msg)) return 503;
  if (/\b504\b|DEADLINE_EXCEEDED|timeout|timed out|AbortError/i.test(msg)) return 504;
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

function isModelUnavailableOrOverloaded(err: unknown, status: number): boolean {
  const msg = extractErrorMessage(err);
  if (status === 404 || status === 503) return true;
  return /model.*not found|not supported for generateContent|overloaded|UNAVAILABLE|model.*unavailable/i.test(
    msg
  );
}

function isTimeoutError(err: unknown, status: number): boolean {
  if (status === 504 || status === 408) return true;
  const msg = extractErrorMessage(err);
  if (err instanceof Error && err.name === 'AbortError') return true;
  return /DEADLINE_EXCEEDED|zaman aşımı|timed out|timeout|aborted/i.test(msg);
}

function classifyGeminiError(err: unknown, model: string): TranslationServiceError {
  if (err instanceof TranslationServiceError) {
    return err;
  }

  const status = extractHttpStatus(err);
  const rawMsg = extractErrorMessage(err) || 'Bilinmeyen Gemini API hatası';
  const detail = sanitizeTechnicalDetail(`[${model}] ${status ? `HTTP ${status}: ` : ''}${rawMsg}`);

  if (isInvalidApiKeyError(err, status)) {
    return new TranslationServiceError({
      code: 'INVALID_KEY',
      httpStatus: status === 401 ? 401 : 403,
      message: 'Gemini API anahtarı geçersiz veya yetkisiz. Ayarlar > API Yönetimi bölümünü kontrol edin.',
      detail,
    });
  }

  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(rawMsg)) {
    const retryAfterSec = parseRetryAfterSec(err);
    const isDailyQuota = isDailyQuotaMessage(rawMsg);
    return new TranslationServiceError({
      code: 'RATE_LIMIT',
      httpStatus: 429,
      message: isDailyQuota
        ? 'Gemini API günlük kullanım kotası doldu.'
        : `Gemini API hız limiti (429) aşıldı. ${retryAfterSec} sn sonra tekrar denenebilir.`,
      detail,
      retryAfterSec,
      isDailyQuota,
    });
  }

  if (isModelNotFoundError(err, status)) {
    return new TranslationServiceError({
      code: 'MODEL_NOT_FOUND',
      httpStatus: 404,
      message: `Gemini modeli (${model}) bulunamadı veya kullanımdan kaldırıldı (404).`,
      detail,
    });
  }

  if (isTimeoutError(err, status)) {
    return new TranslationServiceError({
      code: 'TIMEOUT',
      httpStatus: 504,
      message: `Gemini API ${Math.round(GEMINI_CHUNK_TIMEOUT_MS_V2 / 1000)} saniye içinde yanıt vermedi (Zaman aşımı).`,
      detail,
    });
  }

  if (/SAFETY|PROHIBITED_CONTENT|BLOCKLIST|RECITATION|HARM_CATEGORY/i.test(rawMsg)) {
    return new TranslationServiceError({
      code: 'SAFETY_BLOCK',
      httpStatus: 422,
      message: 'Bu metin parçası Gemini güvenlik filtresi tarafından engellendi.',
      detail,
    });
  }

  return new TranslationServiceError({
    code: 'SERVER_ERROR',
    httpStatus: status >= 400 && status < 600 ? status : 502,
    message: 'Gemini çeviri servisiyle iletişim sırasında teknik bir hata oluştu.',
    detail,
  });
}

interface ModelAttemptFailure {
  model: string;
  error: TranslationServiceError;
}

function formatModelAttemptSummary(attempts: ModelAttemptFailure[]): string {
  return attempts
    .map(({ model, error }) => {
      if (error.code === 'MODEL_NOT_FOUND') {
        return `${model}: MODEL_NOT_FOUND (404)`;
      }
      if (error.code === 'SERVER_ERROR' && error.httpStatus >= 400) {
        return `${model}: SERVER_ERROR (${error.httpStatus})`;
      }
      return `${model}: ${error.code}`;
    })
    .join(', ');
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
      detail: 'Exhausted fallback model chain without result',
    });
  }
  if (attempts.length === 1) {
    return attempts[0].error;
  }

  const summary = formatModelAttemptSummary(attempts);

  // If ANY model hit 429 RATE_LIMIT (even if fallback models returned 404/503),
  // classify as RATE_LIMIT so the client triggers key rotation & quota countdown.
  const rateLimitAttempts = attempts.filter((a) => a.error.code === 'RATE_LIMIT');
  if (rateLimitAttempts.length > 0) {
    const isDailyQuota = rateLimitAttempts.every((a) => Boolean(a.error.isDailyQuota));
    const retryCandidates = rateLimitAttempts
      .map((a) => a.error.retryAfterSec)
      .filter((sec): sec is number => typeof sec === 'number' && Number.isFinite(sec) && sec > 0);
    const retryAfterSec =
      retryCandidates.length > 0 ? Math.min(...retryCandidates) : 20;

    return new TranslationServiceError({
      code: 'RATE_LIMIT',
      httpStatus: 429,
      message: isDailyQuota
        ? 'Gemini API günlük kullanım kotası doldu.'
        : `Gemini API hız limiti (429) aşıldı. ${retryAfterSec} sn sonra tekrar denenebilir.`,
      detail: summary,
      retryAfterSec,
      isDailyQuota,
    });
  }

  if (attempts.every((a) => a.error.code === 'MODEL_NOT_FOUND')) {
    return new TranslationServiceError({
      code: 'MODEL_NOT_FOUND',
      httpStatus: 404,
      message: 'Denenen hiçbir Gemini çeviri modeli erişilebilir değil (404).',
      detail: summary,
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
        message: `Gemini API ${Math.round(timeoutMs / 1000)} saniye içinde yanıt vermedi (Zaman aşımı).`,
        detail: `Client-enforced request timeout after ${timeoutMs}ms`,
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

function buildModelFallbackList(requestedModel?: string): string[] {
  const list: string[] = [];
  if (requestedModel && ALLOWED_MODELS.has(requestedModel.trim())) {
    list.push(requestedModel.trim());
  }
  for (const model of TRANSLATION_MODEL_CHAIN_V2) {
    if (!list.includes(model)) {
      list.push(model);
    }
  }
  return list;
}

function buildSystemInstruction(
  style: TranslationStyleV2,
  glossary: GlossaryRuleV2[],
  withTitleMarkers: boolean,
  titleOnly: boolean
): string {
  const rules: string[] = [
    'Sen profesyonel bir edebiyat ve fantastik roman çevirmenisin. Verilen İngilizce veya yabancı dildeki roman metnini anlam kaybı olmadan, akıcı, doğal ve edebi bir Türkçeye çevir.',
    'KESİN ÇIKTI KURALLARI:',
    '1. SADECE çevrilmiş Türkçe metni döndür. Asla "İşte çeviri:", "İşte çeviriniz:", "Here is the translation:", açıklama, yorum, not veya markdown kod bloğu (```) yazma.',
    '2. Paragraf yapısını ve satır boşluklarını (çift satır / tek satır ayrımı) kaynak metinle BİREBİR aynı koru. Paragraf birleştirme, bölme veya cümle atlama yapma.',
    '3. Köşeli parantez içindeki sistem ve oyun bildirimlerini ([Level Up], [Status], [System Notice] vb.) köşeli parantez içinde temiz Türkçeye çevir (ör. [Seviye Atladın], [Durum]).',
    '4. Diyalog tırnaklarını ve noktalama bütünlüğünü koru. Görsel yer tutucu etiketleri varsa (ör. [[IMG_0]]) harfiyen koru, asla silme veya değiştirme.',
    '5. Zaten Türkçe olan ifadeleri bozmadan doğal tut.',
  ];

  if (titleOnly) {
    rules.push('6. Sana yalnızca bir bölüm başlığı verilecek. SADECE çevrilmiş Türkçe bölüm başlığını tek satır halinde döndür.');
  } else if (withTitleMarkers) {
    rules.push(
      '6. Sana bölüm başlığı ve metin birlikte verilecek. Çıktını KESİNLİKLE şu iki ayırıcı etiketle döndür:\n<<<TITLE>>>\n<çevrilmiş bölüm başlığı>\n<<<BODY>>>\n<çevrilmiş bölüm metni>'
    );
  }

  rules.push('', STYLE_INSTRUCTIONS_V2[style]);

  if (glossary.length > 0) {
    const glossaryLines = glossary.map((r) => `- "${r.find}" => "${r.replaceWith}"`).join('\n');
    rules.push(
      '',
      'TERİM SÖZLÜĞÜ (Aşağıdaki özel isim ve terimleri BİREBİR belirtildiği gibi çevir):',
      glossaryLines
    );
  }

  return rules.join('\n');
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```$/);
  return fenced ? fenced[1].trim() : trimmed;
}

function parseTitleAndBody(rawOutput: string): {
  translatedTitle: string | null;
  translatedText: string;
} {
  const cleaned = stripCodeFences(rawOutput);
  const titleIdx = cleaned.indexOf('<<<TITLE>>>');
  const bodyIdx = cleaned.indexOf('<<<BODY>>>');

  if (titleIdx !== -1 && bodyIdx !== -1 && bodyIdx > titleIdx) {
    const titlePart = cleaned
      .slice(titleIdx + '<<<TITLE>>>'.length, bodyIdx)
      .trim()
      .replace(/^["'«]+|["'»]+$/g, '')
      .replace(/\s+/g, ' ');
    const bodyPart = cleaned.slice(bodyIdx + '<<<BODY>>>'.length).trim();
    return {
      translatedTitle: titlePart || null,
      translatedText: bodyPart,
    };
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
      message: 'Metin parçası Gemini güvenlik politikası nedeniyle engellendi.',
      detail: `[${model}] promptFeedback.blockReason=${promptBlock}`,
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
      message: 'Metin parçası Gemini güvenlik filtresine takıldı.',
      detail: `[${model}] candidate.finishReason=${finishReason}`,
    });
  }

  const text = (response?.text ?? '').trim();
  if (!text) {
    throw new TranslationServiceError({
      code: 'EMPTY_RESPONSE',
      httpStatus: 502,
      message: 'Gemini API boş çeviri yanıtı döndürdü.',
      detail: `[${model}] Empty text output (finishReason=${finishReason || 'UNKNOWN'})`,
    });
  }

  return text;
}

export async function translateChunkV2(
  input: TranslateChunkInputV2
): Promise<TranslateChunkResultV2> {
  const style = normalizeTranslationStyleV2(input.style);
  const glossary = sanitizeGlossaryRulesV2(input.glossary);
  const titleOnly = Boolean(input.titleOnly);
  const cleanText = typeof input.text === 'string' ? input.text.trim() : '';
  const cleanTitle = typeof input.title === 'string' ? input.title.trim().slice(0, 300) : '';
  const cleanContext =
    typeof input.chapterContext === 'string' ? input.chapterContext.trim().slice(0, 500) : '';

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

  const withTitleMarkers = !titleOnly && cleanTitle.length > 0;
  const systemInstruction = buildSystemInstruction(style, glossary, withTitleMarkers, titleOnly);

  const userParts: string[] = [];
  if (cleanContext) {
    userParts.push(`Bağlam (çevirme, yalnızca tutarlılık için): ${cleanContext}`);
  }
  if (titleOnly) {
    userParts.push(`Başlık:\n${cleanTitle}`);
  } else if (withTitleMarkers) {
    userParts.push(`<<<TITLE>>>\n${cleanTitle}\n<<<BODY>>>\n${cleanText}`);
  } else {
    userParts.push(cleanText);
  }
  const contents = userParts.join('\n\n');

  const models = buildModelFallbackList(input.model);
  const ai = new GoogleGenAI({
    apiKey: input.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const attemptLogs: ModelAttemptFailure[] = [];

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const startedAt = Date.now();
    try {
      const response = await runWithAbortTimeout(GEMINI_CHUNK_TIMEOUT_MS_V2, (abortSignal) =>
        ai.models.generateContent({
          model,
          contents,
          config: {
            abortSignal,
            systemInstruction,
            temperature: 0.3,
          },
        })
      );

      const rawText = inspectCandidateSafetyOrEmpty(response, model);
      const latencyMs = Date.now() - startedAt;

      if (titleOnly) {
        const cleanedTitle = stripCodeFences(rawText)
          .replace(/^<<<TITLE>>>\s*/i, '')
          .split(/\r?\n/)[0]
          .trim()
          .replace(/^["'«]+|["'»]+$/g, '');
        return {
          translatedText: cleanedTitle || cleanTitle,
          translatedTitle: cleanedTitle || cleanTitle,
          usedModel: model,
          latencyMs,
        };
      }

      if (withTitleMarkers) {
        const parsed = parseTitleAndBody(rawText);
        if (!parsed.translatedText) {
          throw new TranslationServiceError({
            code: 'EMPTY_RESPONSE',
            httpStatus: 502,
            message: 'Gemini API boş gövde yanıtı döndürdü.',
            detail: `[${model}] Missing body content after <<<BODY>>> marker`,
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
    } catch (err) {
      const classified = classifyGeminiError(err, model);
      attemptLogs.push({ model, error: classified });

      // Never fall back on invalid key or safety block
      if (classified.code === 'INVALID_KEY' || classified.code === 'SAFETY_BLOCK') {
        throw classified;
      }

      const status = extractHttpStatus(err);
      const canFallback =
        i < models.length - 1 &&
        (classified.code === 'MODEL_NOT_FOUND' ||
          isModelUnavailableOrOverloaded(err, status) ||
          classified.code === 'RATE_LIMIT');

      if (canFallback) {
        continue;
      }

      throw buildExhaustedChainError(
        attemptLogs,
        'Çeviri isteği tüm modellerde başarısız oldu.'
      );
    }
  }

  throw buildExhaustedChainError(
    attemptLogs,
    'Çeviri isteği tüm modellerde başarısız oldu.'
  );
}

export async function testTranslationConnectionV2(options: {
  apiKey: string;
  model?: string;
}): Promise<TestConnectionResultV2> {
  const models = buildModelFallbackList(options.model);
  const ai = new GoogleGenAI({
    apiKey: options.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const attemptLogs: ModelAttemptFailure[] = [];

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const startedAt = Date.now();
    try {
      const response = await runWithAbortTimeout(GEMINI_TEST_TIMEOUT_MS_V2, (abortSignal) =>
        ai.models.generateContent({
          model,
          contents: 'Translate the single word "Hello" to Turkish. Reply with one word only.',
          config: {
            abortSignal,
            temperature: 0,
          },
        })
      );
      inspectCandidateSafetyOrEmpty(response, model);
      return {
        ok: true,
        model,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    } catch (err) {
      const classified = classifyGeminiError(err, model);
      attemptLogs.push({ model, error: classified });

      if (classified.code === 'INVALID_KEY') {
        throw classified;
      }

      const status = extractHttpStatus(err);
      const canFallback =
        i < models.length - 1 &&
        (classified.code === 'MODEL_NOT_FOUND' ||
          isModelUnavailableOrOverloaded(err, status) ||
          classified.code === 'RATE_LIMIT');

      if (canFallback) {
        continue;
      }

      throw buildExhaustedChainError(
        attemptLogs,
        'API bağlantı testi başarısız oldu.'
      );
    }
  }

  throw buildExhaustedChainError(
    attemptLogs,
    'API bağlantı testi başarısız oldu.'
  );
}
