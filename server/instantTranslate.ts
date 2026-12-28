export type InstantTranslateProvider = 'google-post' | 'google-mobile' | 'mymemory';

export interface InstantTranslateInput {
  title?: string;
  paragraphs: string[];
  sourceLang?: string;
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
  public readonly detail?: string;

  constructor(
    message: string,
    statusCode = 502,
    code = 'INSTANT_TRANSLATE_ERROR',
    detail?: string
  ) {
    super(message);
    this.name = 'InstantTranslateError';
    this.statusCode = statusCode;
    this.code = code;
    this.detail = detail;
  }
}

const REQUEST_TIMEOUT_MS = 10_000;
const BLOCK_MAX_CHARS = 1400;
const GOOGLE_MOBILE_MAX_CHARS = 900;
const MYMEMORY_MAX_CHARS = 450;
const MAX_PARAGRAPHS = 450;
const MAX_PARAGRAPH_CHARS = 8_000;
const MAX_TOTAL_CHARS = 120_000;
const BATCH_CONCURRENCY = 2;

const SAFE_LANG_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function decodeHtmlEntities(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

/**
 * Strips all HTML tags, script/style blocks, and control characters from translated
 * plain text so downstream rendering is protected against XSS.
 */
export function sanitizePlainTranslatedText(raw: string): string {
  const input = typeof raw === 'string' ? raw : '';
  if (!input) return '';

  const decoded = decodeHtmlEntities(input);
  return decoded
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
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

function splitTextByMaxChars(text: string, maxChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const parts: string[] = [];
  let remaining = trimmed;

  while (remaining.length > maxChars) {
    const slice = remaining.slice(0, maxChars);
    let splitIdx = -1;

    // 1. Prefer newline boundary
    const nlIdx = slice.lastIndexOf('\n');
    if (nlIdx >= Math.floor(maxChars * 0.35)) {
      splitIdx = nlIdx + 1;
    }

    // 2. Otherwise prefer sentence boundary
    if (splitIdx === -1) {
      const sentenceMatches = [...slice.matchAll(/[.!?…]["”’')]*\s+/g)];
      if (sentenceMatches.length > 0) {
        const last = sentenceMatches[sentenceMatches.length - 1];
        if (typeof last.index === 'number' && last.index >= Math.floor(maxChars * 0.3)) {
          splitIdx = last.index + last[0].length;
        }
      }
    }

    // 3. Otherwise prefer comma/semicolon or whitespace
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

function shortReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || 'bilinmeyen hata');
  return msg
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('TIMEOUT')), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal
    });
  } catch (err: unknown) {
    if (controller.signal.aborted) {
      throw new Error('Zaman aşımı (10 sn)');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tier 1: Google Translate POST endpoint (avoids HTTP 414/400 on long UTF-8 queries).
 */
async function translateViaGooglePost(text: string, targetLang: string): Promise<string> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
    targetLang
  )}&dt=t`;

  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      Accept: 'application/json,text/plain,*/*',
      'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7'
    },
    body: `q=${encodeURIComponent(text)}`
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const payload = (await res.json()) as unknown;
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
    throw new Error('Beklenmeyen JSON biçimi');
  }

  let out = '';
  for (const seg of payload[0] as unknown[]) {
    if (Array.isArray(seg) && typeof seg[0] === 'string') {
      out += seg[0];
    }
  }

  if (!out.trim()) {
    throw new Error('Boş yanıt');
  }
  return out;
}

/**
 * Tier 2: Google Translate Mobile HTML endpoint (max 900-char sub-chunks).
 */
async function translateViaGoogleMobileHtml(text: string, targetLang: string): Promise<string> {
  const pieces = splitTextByMaxChars(text, GOOGLE_MOBILE_MAX_CHARS);
  const translatedPieces: string[] = [];

  for (const piece of pieces) {
    const url = `https://translate.google.com/m?sl=auto&tl=${encodeURIComponent(
      targetLang
    )}&q=${encodeURIComponent(piece)}`;

    const res = await fetchWithTimeout(url, {
      method: 'GET',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7'
      }
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const html = await res.text();
    const match = html.match(
      /<div[^>]*class=["'][^"']*\bresult-container\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
    );
    if (!match || !match[1]) {
      throw new Error('result-container bulunamadı');
    }

    const extracted = decodeHtmlEntities(
      match[1]
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
    ).trim();

    if (!extracted) {
      throw new Error('Boş mobil çeviri yanıtı');
    }

    translatedPieces.push(extracted);
  }

  return translatedPieces.join('\n');
}

/**
 * Tier 3: MyMemory fallback strictly split into <= 450-char sentence chunks (never hits 500-char cap).
 */
async function translateViaMyMemory(
  text: string,
  targetLang: string,
  sourceLang?: string
): Promise<string> {
  const effectiveSourceLang =
    sourceLang && SAFE_LANG_RE.test(sourceLang) ? encodeURIComponent(sourceLang) : 'autodetect';
  const lines = text.split('\n');
  const translatedLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      translatedLines.push('');
      continue;
    }

    const pieces = splitTextByMaxChars(trimmed, MYMEMORY_MAX_CHARS);
    const outPieces: string[] = [];

    for (const piece of pieces) {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
        piece
      )}&langpair=${effectiveSourceLang}|${encodeURIComponent(targetLang)}`;

      const res = await fetchWithTimeout(url, {
        method: 'GET',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept: 'application/json'
        }
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const json = (await res.json()) as {
        responseStatus?: unknown;
        responseDetails?: unknown;
        responseData?: { translatedText?: unknown };
      };

      const statusNum = Number(json?.responseStatus);
      const translated =
        typeof json?.responseData?.translatedText === 'string'
          ? json.responseData.translatedText.trim()
          : '';

      if (
        !translated ||
        statusNum === 429 ||
        statusNum === 403 ||
        /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(translated)
      ) {
        const reason =
          typeof json?.responseDetails === 'string' && json.responseDetails.trim()
            ? json.responseDetails.trim()
            : `Durum ${statusNum || 'hata'}`;
        throw new Error(reason);
      }

      outPieces.push(decodeHtmlEntities(translated));
    }

    translatedLines.push(outPieces.join(' '));
  }

  return translatedLines.join('\n');
}

async function translateRawBlockWith3TierChain(
  text: string,
  targetLang: string,
  sourceLang?: string
): Promise<{ translated: string; provider: InstantTranslateProvider }> {
  const errors: string[] = [];

  // Tier 1: Google Translate POST
  try {
    const translated = await translateViaGooglePost(text, targetLang);
    return { translated, provider: 'google-post' };
  } catch (err) {
    errors.push(`Google POST: ${shortReason(err)}`);
  }

  // Tier 2: Google Translate Mobile HTML
  try {
    const translated = await translateViaGoogleMobileHtml(text, targetLang);
    return { translated, provider: 'google-mobile' };
  } catch (err) {
    errors.push(`Google Mobil: ${shortReason(err)}`);
  }

  // Tier 3: MyMemory (<= 450-char chunks)
  try {
    const translated = await translateViaMyMemory(text, targetLang, sourceLang);
    return { translated, provider: 'mymemory' };
  } catch (err) {
    errors.push(`MyMemory: ${shortReason(err)}`);
  }

  const combinedDetail = errors.join(' | ');
  const allTimedOut = errors.every((e) => /Zaman aşımı/i.test(e));
  throw new InstantTranslateError(
    allTimedOut
      ? 'Anlık çeviri sağlayıcıları zaman aşımına uğradı. Lütfen tekrar deneyin.'
      : 'Anlık çeviri sağlayıcılarına şu anda ulaşılamıyor. Lütfen kısa bir süre sonra tekrar deneyin.',
    allTimedOut ? 504 : 503,
    allTimedOut ? 'TIMEOUT' : 'ALL_PROVIDERS_FAILED',
    combinedDetail
  );
}

async function translateParagraphGroup(
  group: string[],
  targetLang: string,
  sourceLang?: string
): Promise<{ paragraphs: string[]; provider: InstantTranslateProvider }> {
  if (group.length === 0) {
    return { paragraphs: [], provider: 'google-post' };
  }

  if (group.length === 1) {
    const single = group[0];
    if (!single) {
      return { paragraphs: [''], provider: 'google-post' };
    }
    if (single.length > BLOCK_MAX_CHARS) {
      const pieces = splitTextByMaxChars(single, BLOCK_MAX_CHARS);
      const translatedPieces: string[] = [];
      let lastProvider: InstantTranslateProvider = 'google-post';
      for (const piece of pieces) {
        const res = await translateRawBlockWith3TierChain(piece, targetLang, sourceLang);
        lastProvider = res.provider;
        const clean = sanitizePlainTranslatedText(res.translated);
        if (clean) translatedPieces.push(clean);
      }
      return {
        paragraphs: [translatedPieces.join(' ') || sanitizePlainTranslatedText(single)],
        provider: lastProvider
      };
    }

    const res = await translateRawBlockWith3TierChain(single, targetLang, sourceLang);
    return {
      paragraphs: [sanitizePlainTranslatedText(res.translated) || sanitizePlainTranslatedText(single)],
      provider: res.provider
    };
  }

  // Join paragraphs with '\n' within the 1,400-char block cap
  const joined = group.join('\n');
  const res = await translateRawBlockWith3TierChain(joined, targetLang, sourceLang);

  const splitLines = res.translated
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => sanitizePlainTranslatedText(line))
    .filter((line) => line.length > 0);

  if (splitLines.length === group.length) {
    return { paragraphs: splitLines, provider: res.provider };
  }

  // If a provider merged or inserted a newline, bisect the group to guarantee 1:1 paragraph alignment
  const mid = Math.ceil(group.length / 2);
  const left = await translateParagraphGroup(group.slice(0, mid), targetLang, sourceLang);
  const right = await translateParagraphGroup(group.slice(mid), targetLang, sourceLang);
  return {
    paragraphs: [...left.paragraphs, ...right.paragraphs],
    provider: right.provider || left.provider
  };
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

    if (text.length > BLOCK_MAX_CHARS) {
      flush();
      batches.push({ indices: [i], texts: [text] });
      continue;
    }

    const separatorCost = currentTexts.length > 0 ? 1 : 0; // '\n'
    if (currentChars + separatorCost + text.length > BLOCK_MAX_CHARS && currentTexts.length > 0) {
      flush();
    }

    currentIndices.push(i);
    currentTexts.push(text);
    currentChars += (currentTexts.length > 1 ? 1 : 0) + text.length;
  }

  flush();
  return batches;
}

export async function instantTranslateBatch(
  input: InstantTranslateInput
): Promise<InstantTranslateResult> {
  const rawLang = typeof input.targetLang === 'string' ? input.targetLang.trim() : 'tr';
  const targetLang = SAFE_LANG_RE.test(rawLang) ? rawLang : 'tr';
  const rawSourceLang = typeof input.sourceLang === 'string' ? input.sourceLang.trim() : '';
  const sourceLang = SAFE_LANG_RE.test(rawSourceLang) ? rawSourceLang : undefined;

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
      provider: 'google-post'
    };
  }

  if (totalChars > MAX_TOTAL_CHARS) {
    throw new InstantTranslateError(
      'Bölüm metni anlık çeviri boyut sınırını aşıyor.',
      413,
      'PAYLOAD_TOO_LARGE'
    );
  }

  const combinedItems = cleanTitle ? [cleanTitle, ...cleanParagraphs] : [...cleanParagraphs];
  const outputSlots = new Array<string>(combinedItems.length).fill('');
  const batches = buildParagraphBatches(combinedItems);

  let chosenProvider: InstantTranslateProvider = 'google-post';
  let nextBatchIdx = 0;

  const worker = async () => {
    while (true) {
      const myIdx = nextBatchIdx++;
      if (myIdx >= batches.length) return;
      const batch = batches[myIdx];
      const res = await translateParagraphGroup(batch.texts, targetLang, sourceLang);
      // Record fallback tier if any batch used a fallback provider
      if (res.provider === 'mymemory') {
        chosenProvider = 'mymemory';
      } else if (res.provider === 'google-mobile' && chosenProvider === 'google-post') {
        chosenProvider = 'google-mobile';
      }
      for (let i = 0; i < batch.indices.length; i++) {
        const targetSlot = batch.indices[i];
        outputSlots[targetSlot] =
          res.paragraphs[i] ?? sanitizePlainTranslatedText(batch.texts[i]);
      }
    }
  };

  const workerCount = Math.min(BATCH_CONCURRENCY, Math.max(1, batches.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const translatedTitle = cleanTitle
    ? outputSlots[0] || sanitizePlainTranslatedText(cleanTitle)
    : null;
  const translatedParagraphs = cleanTitle ? outputSlots.slice(1) : outputSlots;

  return {
    ok: true,
    translatedTitle,
    translatedParagraphs,
    provider: chosenProvider
  };
}
