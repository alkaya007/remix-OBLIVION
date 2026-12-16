export type InstantTranslateProvider = 'google-translate' | 'fallback';

export interface InstantTranslateInput {
  title?: string;
  paragraphs: string[];
  targetLang?: string;
}

export interface InstantTranslateResult {
  ok: true;
  translatedTitle: string | null;
  translatedParagraphs: string[];
  provider: InstantTranslateProvider;
}

export class InstantTranslateError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 502, code = 'INSTANT_TRANSLATE_ERROR') {
    super(message);
    this.name = 'InstantTranslateError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const INSTANT_TRANSLATE_TIMEOUT_MS = 12_000;
const GOOGLE_BATCH_MAX_CHARS = 3600;
const LINGVA_BATCH_MAX_CHARS = 1100;
const MYMEMORY_CHUNK_MAX_CHARS = 440;
const MAX_PARAGRAPHS = 400;
const MAX_PARAGRAPH_CHARS = 8_000;
const MAX_TOTAL_CHARS = 120_000;
const BATCH_CONCURRENCY = 2;

const SAFE_LANG_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Strictly allowlisted public fallback hosts (no user-supplied URLs)
const LINGVA_BASE_URLS = [
  'https://lingva.ml',
  'https://lingva.thedaviddelta.com',
] as const;

export function sanitizePlainTranslatedText(raw: string): string {
  const input = typeof raw === 'string' ? raw : '';
  if (!input) return '';

  return input
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '')
    .replace(/&gt;/gi, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t\r\n]+/g, ' ')
    .trim();
}

function normalizeSourceParagraph(raw: string): string {
  return String(raw || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, MAX_PARAGRAPH_CHARS);
}

function splitLongText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const parts: string[] = [];
  let remaining = text.trim();

  while (remaining.length > maxChars) {
    const slice = remaining.slice(0, maxChars);
    let splitIdx = -1;

    const sentenceMatches = [...slice.matchAll(/[.!?…]["”’')]*\s+/g)];
    if (sentenceMatches.length > 0) {
      const last = sentenceMatches[sentenceMatches.length - 1];
      if (typeof last.index === 'number' && last.index >= Math.floor(maxChars * 0.35)) {
        splitIdx = last.index + last[0].length;
      }
    }

    if (splitIdx === -1) {
      const spaceIdx = slice.lastIndexOf(' ');
      splitIdx = spaceIdx >= Math.floor(maxChars * 0.25) ? spaceIdx + 1 : maxChars;
    }

    const head = remaining.slice(0, splitIdx).trim();
    if (head) parts.push(head);
    remaining = remaining.slice(splitIdx).trim();
  }

  if (remaining) parts.push(remaining);
  return parts;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = INSTANT_TRANSLATE_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('INSTANT_TRANSLATE_TIMEOUT')), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function translateRawTextViaGoogle(text: string, targetLang: string): Promise<string> {
  const queryUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    targetLang
  )}&dt=t`;

  const parseGooglePayload = (payload: unknown): string => {
    if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
      throw new Error('Unexpected Google Translate response structure');
    }
    const segments = payload[0] as unknown[];
    let out = '';
    for (const seg of segments) {
      if (Array.isArray(seg) && typeof seg[0] === 'string') {
        out += seg[0];
      }
    }
    if (!out.trim()) {
      throw new Error('Empty Google Translate response');
    }
    return out;
  };

  // Prefer POST form body to prevent HTTP 414 URI Too Long on multi-paragraph UTF-8 batches
  let res = await fetchWithTimeout(queryUrl, {
    method: 'POST',
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      Accept: 'application/json,text/plain,*/*',
    },
    body: `q=${encodeURIComponent(text)}`,
  });

  if (res.status === 405 && text.length <= 1800) {
    res = await fetchWithTimeout(`${queryUrl}&q=${encodeURIComponent(text)}`, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json,text/plain,*/*',
      },
    });
  }

  if (!res.ok) {
    const err = new Error(`Google Translate HTTP ${res.status}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }

  const data = (await res.json()) as unknown;
  return parseGooglePayload(data);
}

async function translateRawTextViaLingva(text: string, targetLang: string): Promise<string> {
  const pieces = splitLongText(text, LINGVA_BATCH_MAX_CHARS);
  let lastErr: unknown;

  for (const baseUrl of LINGVA_BASE_URLS) {
    try {
      const translatedPieces: string[] = [];
      for (const piece of pieces) {
        const encoded = encodeURIComponent(piece).replace(/%2F/g, '%252F');
        const url = `${baseUrl}/api/v1/auto/${encodeURIComponent(targetLang)}/${encoded}`;
        const res = await fetchWithTimeout(url, {
          method: 'GET',
          headers: {
            'User-Agent': BROWSER_USER_AGENT,
            Accept: 'application/json',
          },
        });
        if (!res.ok) {
          throw new Error(`Lingva HTTP ${res.status}`);
        }
        const json = (await res.json()) as { translation?: unknown };
        if (typeof json?.translation !== 'string' || !json.translation.trim()) {
          throw new Error('Empty Lingva response');
        }
        translatedPieces.push(json.translation);
      }
      return translatedPieces.join(' ');
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Lingva fallback failed');
}

async function translateRawTextViaMyMemory(text: string, targetLang: string): Promise<string> {
  const pieces = splitLongText(text, MYMEMORY_CHUNK_MAX_CHARS);
  const translatedPieces: string[] = [];

  for (const piece of pieces) {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
      piece
    )}&langpair=en|${encodeURIComponent(targetLang)}`;
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`MyMemory HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      responseStatus?: unknown;
      responseData?: { translatedText?: unknown };
    };
    const translated =
      typeof json?.responseData?.translatedText === 'string'
        ? json.responseData.translatedText.trim()
        : '';
    if (!translated || Number(json?.responseStatus) === 429) {
      throw new Error('MyMemory empty or rate-limited');
    }
    translatedPieces.push(translated);
  }

  return translatedPieces.join(' ');
}

async function translateSingleParagraphViaFallback(
  paragraph: string,
  targetLang: string
): Promise<string> {
  if (!paragraph) return '';
  try {
    const lingvaOut = await translateRawTextViaLingva(paragraph, targetLang);
    return sanitizePlainTranslatedText(lingvaOut) || sanitizePlainTranslatedText(paragraph);
  } catch {
    const mmOut = await translateRawTextViaMyMemory(paragraph, targetLang);
    return sanitizePlainTranslatedText(mmOut) || sanitizePlainTranslatedText(paragraph);
  }
}

async function translateParagraphGroupViaGoogle(
  group: string[],
  targetLang: string
): Promise<string[]> {
  if (group.length === 0) return [];

  if (group.length === 1) {
    const single = group[0];
    if (!single) return [''];
    if (single.length > GOOGLE_BATCH_MAX_CHARS) {
      const parts = splitLongText(single, GOOGLE_BATCH_MAX_CHARS);
      const translatedParts: string[] = [];
      for (const part of parts) {
        const res = await translateRawTextViaGoogle(part, targetLang);
        translatedParts.push(sanitizePlainTranslatedText(res));
      }
      return [translatedParts.filter(Boolean).join(' ')];
    }
    const res = await translateRawTextViaGoogle(single, targetLang);
    return [sanitizePlainTranslatedText(res)];
  }

  // Every input paragraph has internal newlines flattened, so joining with '\n\n' preserves 1:1 boundaries
  const joined = group.join('\n\n');
  const rawTranslated = await translateRawTextViaGoogle(joined, targetLang);
  const splitParts = rawTranslated
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((part) => sanitizePlainTranslatedText(part))
    .filter((part) => part.length > 0);

  if (splitParts.length === group.length) {
    return splitParts;
  }

  // If Google merged or split a line boundary, divide batch in half to preserve exact 1:1 paragraph order
  const mid = Math.ceil(group.length / 2);
  const [left, right] = await Promise.all([
    translateParagraphGroupViaGoogle(group.slice(0, mid), targetLang),
    translateParagraphGroupViaGoogle(group.slice(mid), targetLang),
  ]);
  return [...left, ...right];
}

async function translateParagraphGroupWithFallback(
  group: string[],
  targetLang: string
): Promise<{ paragraphs: string[]; provider: InstantTranslateProvider }> {
  try {
    const translated = await translateParagraphGroupViaGoogle(group, targetLang);
    return { paragraphs: translated, provider: 'google-translate' };
  } catch {
    // Fallback to Lingva -> MyMemory for this batch
    const results: string[] = [];
    for (const para of group) {
      if (!para) {
        results.push('');
        continue;
      }
      const translated = await translateSingleParagraphViaFallback(para, targetLang);
      results.push(translated);
    }
    return { paragraphs: results, provider: 'fallback' };
  }
}

interface IndexedBatch {
  indices: number[];
  texts: string[];
}

function buildParagraphBatches(paragraphs: string[]): IndexedBatch[] {
  const batches: IndexedBatch[] = [];
  let currentIndices: number[] = [];
  let currentTexts: string[] = [];
  let currentChars = 0;

  const flush = () => {
    if (currentTexts.length > 0) {
      batches.push({ indices: currentIndices, texts: currentTexts });
      currentIndices = [];
      currentTexts = [];
      currentChars = 0;
    }
  };

  for (let i = 0; i < paragraphs.length; i++) {
    const text = paragraphs[i];
    if (!text) continue;

    if (text.length > GOOGLE_BATCH_MAX_CHARS) {
      flush();
      batches.push({ indices: [i], texts: [text] });
      continue;
    }

    const extra = currentTexts.length > 0 ? 2 : 0;
    if (currentChars + extra + text.length > GOOGLE_BATCH_MAX_CHARS && currentTexts.length > 0) {
      flush();
    }

    currentIndices.push(i);
    currentTexts.push(text);
    currentChars += (currentTexts.length > 1 ? 2 : 0) + text.length;
  }

  flush();
  return batches;
}

export async function instantTranslateBatch(
  input: InstantTranslateInput
): Promise<InstantTranslateResult> {
  const rawLang = typeof input.targetLang === 'string' ? input.targetLang.trim() : 'tr';
  const targetLang = SAFE_LANG_RE.test(rawLang) ? rawLang : 'tr';

  if (!Array.isArray(input.paragraphs)) {
    throw new InstantTranslateError('Çevrilecek paragraf listesi geçersiz.', 400, 'BAD_REQUEST');
  }

  if (input.paragraphs.length > MAX_PARAGRAPHS) {
    throw new InstantTranslateError(
      `Tek bölümde en fazla ${MAX_PARAGRAPHS} paragraf anlık çevrilebilir.`,
      413,
      'PAYLOAD_TOO_LARGE'
    );
  }

  const cleanTitle =
    typeof input.title === 'string' ? normalizeSourceParagraph(input.title).slice(0, 300) : '';
  const cleanParagraphs = input.paragraphs.map((p) =>
    typeof p === 'string' ? normalizeSourceParagraph(p) : ''
  );

  const totalChars =
    cleanTitle.length + cleanParagraphs.reduce((acc, p) => acc + p.length, 0);

  if (totalChars === 0) {
    return {
      ok: true,
      translatedTitle: cleanTitle || null,
      translatedParagraphs: cleanParagraphs,
      provider: 'google-translate',
    };
  }

  if (totalChars > MAX_TOTAL_CHARS) {
    throw new InstantTranslateError(
      'Bölüm metni anlık çeviri boyut sınırını aşıyor.',
      413,
      'PAYLOAD_TOO_LARGE'
    );
  }

  // Prepend title as slot 0 when present so title + opening paragraphs translate in one round-trip
  const combinedItems = cleanTitle ? [cleanTitle, ...cleanParagraphs] : [...cleanParagraphs];
  const outputSlots = new Array<string>(combinedItems.length).fill('');
  const batches = buildParagraphBatches(combinedItems);

  let usedFallback = false;
  let nextBatchIdx = 0;
  let firstError: unknown = null;

  const worker = async () => {
    while (true) {
      const myIdx = nextBatchIdx++;
      if (myIdx >= batches.length) return;
      const batch = batches[myIdx];
      try {
        const res = await translateParagraphGroupWithFallback(batch.texts, targetLang);
        if (res.provider === 'fallback') {
          usedFallback = true;
        }
        for (let i = 0; i < batch.indices.length; i++) {
          const targetSlot = batch.indices[i];
          outputSlots[targetSlot] =
            res.paragraphs[i] ?? sanitizePlainTranslatedText(batch.texts[i]);
        }
      } catch (err) {
        if (!firstError) firstError = err;
        throw err;
      }
    }
  };

  try {
    const workerCount = Math.min(BATCH_CONCURRENCY, Math.max(1, batches.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } catch (err) {
    const cause = firstError || err;
    const msg = cause instanceof Error ? cause.message : String(cause || '');
    const isTimeout = /TIMEOUT|AbortError|aborted/i.test(msg);
    throw new InstantTranslateError(
      isTimeout
        ? 'Anlık çeviri servisi zaman aşımına uğradı. Lütfen tekrar deneyin.'
        : 'Anlık çeviri servisine şu anda ulaşılamıyor. Lütfen tekrar deneyin.',
      isTimeout ? 504 : 503,
      isTimeout ? 'TIMEOUT' : 'SERVICE_UNAVAILABLE'
    );
  }

  const translatedTitle = cleanTitle ? outputSlots[0] || sanitizePlainTranslatedText(cleanTitle) : null;
  const translatedParagraphs = cleanTitle ? outputSlots.slice(1) : outputSlots;

  return {
    ok: true,
    translatedTitle,
    translatedParagraphs,
    provider: usedFallback ? 'fallback' : 'google-translate',
  };
}
