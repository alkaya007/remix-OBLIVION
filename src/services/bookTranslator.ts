import { buildAndDownloadBookEpub } from './backgroundScraper';
import * as FenrirDB from './db';
import {
  getEarliestCooldownWaitMs,
  getLocalKeyPoolSnapshot,
  subscribeLocalKeysReady
} from './localKeyPool';
import {
  countPlainWordsFromHtml,
  evaluateTranslationQuality
} from './translationQuality';
import { DEFAULT_TRANSLATION_STYLE } from './translationStyles';
import { apiFetch } from '../utils/apiAuth';
import { sanitizeChapterHtml } from '../utils/htmlSanitizer';
import type { BookTermRule, BookTranslationState, TranslationStyleId } from '../types';

export type TranslationJobStatus = 'idle' | 'translating' | 'paused' | 'completed';
export type TranslationPauseReason = 'manual' | 'offline' | 'rate_limit' | 'error';

export interface TranslationJob {
  bookId: string;
  bookTitle: string;
  status: TranslationJobStatus;
  pauseReason?: TranslationPauseReason;
  done: number;
  total: number;
  currentChapterIndex: number;
  currentChapterTitle: string;
  errorMessage: string | null;
  queuedBookIds: string[];
  startedAt: number;
  updatedAt: number;
}

export interface BookTranslatedEvent {
  bookId: string;
  chapterIndex?: number;
  metadataUpdated?: boolean;
  epubDownloadedFilename?: string;
  epubBlockedReason?: string;
}

export interface TranslationVerificationResult {
  verified: boolean;
  bookTitle: string;
  totalChapters: number;
  translatedCount: number;
  pendingCount: number;
  faultyCount: number;
  reason?: string;
}

interface ExtractedRichBlock {
  kind: 'text' | 'standalone_image';
  tag: 'p' | 'h2' | 'blockquote' | 'img';
  paragraphId?: number;
  taggedHtml: string;
  plainText: string;
  rawHtml: string;
  placeholderImgIds: string[];
}

interface PreparedChapterForBatch {
  chapterIndex: number;
  originalTitle: string;
  originalContent: string;
  originalWordCount: number;
  isRepairPass: boolean;
  blocks: ExtractedRichBlock[];
  translatableCount: number;
  imageMap: Map<string, string>;
  formattedXml: string;
}

export interface ParsedMegaBatchChapter {
  chapterIndex: number;
  translatedTitle: string;
  paragraphsById: Map<number, string>;
  complete: boolean;
}

export interface ParsedMegaBatchResult {
  chapters: ParsedMegaBatchChapter[];
  hadIncompleteTrailing: boolean;
}

class TranslationApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const INTER_REQUEST_DELAY_MS = 1400;
const METADATA_BATCH_SIZE = 50;
const MEGA_BATCH_MAX_CHARS = 9000;
const MEGA_BATCH_MIN_CHARS = 3500;
const MEGA_BATCH_MAX_CHAPTERS = 3;
const MEGA_BATCH_SINGLE_CHAPTER_HARD_LIMIT = 17000;
const CHUNK_CHAR_LIMIT = 6500;
const CHUNK_MAX_PARAGRAPHS = 50;
const TRANSLATE_REQUEST_TIMEOUT_MS = 70_000;

let currentJob: TranslationJob | null = null;
let currentAbortController: AbortController | null = null;
let queuedIds: string[] = [];
let globalListenersBound = false;
let rateLimitResumeTimerId: number | null = null;
let rateLimitResumeBookId: string | null = null;
const deletedBookIds = new Set<string>();

function clearRateLimitResumeTimer() {
  if (rateLimitResumeTimerId !== null) {
    window.clearTimeout(rateLimitResumeTimerId);
    rateLimitResumeTimerId = null;
  }
  rateLimitResumeBookId = null;
}

const jobListeners = new Set<() => void>();
const translatedListeners = new Set<(event: BookTranslatedEvent) => void>();

function emitJobChange() {
  jobListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber error
    }
  });
}

function emitTranslated(event: BookTranslatedEvent) {
  translatedListeners.forEach((fn) => {
    try {
      fn(event);
    } catch {
      // Ignore subscriber error
    }
  });
}

function setJobState(updater: (prev: TranslationJob | null) => TranslationJob | null) {
  currentJob = updater(currentJob);
  emitJobChange();
}

function ensureGlobalListeners() {
  if (globalListenersBound) return;
  globalListenersBound = true;

  if (typeof window !== 'undefined') {
    window.addEventListener('offline', () => {
      if (currentJob?.status === 'translating') {
        pauseWithReason('offline', 'İnternet bağlantısı kesildi. Bağlantı dönünce otomatik devam edecek.');
      }
    });

    window.addEventListener('online', () => {
      if (currentJob?.status === 'paused' && currentJob.pauseReason === 'offline') {
        void resumeBookTranslation(currentJob.bookId);
      }
    });
  }

  // Auto-resume from 429 pause as soon as a new/ready local API key is added
  subscribeLocalKeysReady((readyCount) => {
    if (readyCount > 0 && currentJob?.status === 'paused' && currentJob.pauseReason === 'rate_limit') {
      void resumeBookTranslation(currentJob.bookId);
    }
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeXmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildRateLimitPauseMessage(): string {
  const snap = getLocalKeyPoolSnapshot();
  if (snap.totalKeys > 0 && snap.readyCount === 0) {
    if (snap.dailyExhaustedCount > 0 && snap.cooldownCount === 0) {
      return 'Tüm anahtarların günlük kotası doldu (11:00 TRT sıfırlanır). Yeni API anahtarı eklendiğinde kaldığı bölümden otomatik devam edecek.';
    }
    return 'Tüm anahtarlar hız/kota sınırına (429) ulaştı. Yeni API anahtarı eklendiğinde kaldığı bölümden otomatik devam edecek.';
  }
  return 'API hız/kota limiti (429) doldu. Yeni anahtar ekleyebilir veya kısa bir süre bekleyip "Devam Et"e dokunabilirsiniz.';
}

const BLOCK_ELEMENT_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'li',
  'figure',
  'ul',
  'ol',
  'div'
]);

const INLINE_TAG_REMAP: Record<string, string> = {
  em: 'em',
  i: 'em',
  strong: 'strong',
  b: 'strong',
  u: 'u',
  s: 's',
  sub: 'sub',
  sup: 'sup'
};

function extractSafeImgElementHtml(el: Element): string | null {
  const src = (el.getAttribute('src') || '').trim();
  if (!src) return null;
  const alt = (el.getAttribute('alt') || '').trim();
  const title = (el.getAttribute('title') || '').trim();
  const attrs = [`src="${escapeXmlAttr(src)}"`];
  if (alt) attrs.push(`alt="${escapeXmlAttr(alt)}"`);
  if (title) attrs.push(`title="${escapeXmlAttr(title)}"`);
  return `<img ${attrs.join(' ')}/>`;
}

function serializeInlineChildNodes(
  node: Node,
  imageMap: Map<string, string>,
  imgCounterRef: { value: number },
  placeholderImgIds: string[]
): string {
  if (node.nodeType === 3) {
    return escapeHtml((node.textContent || '').replace(/\s+/g, ' '));
  }
  if (node.nodeType !== 1) return '';

  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (tag === 'br') {
    return '<br/>';
  }

  if (tag === 'img') {
    const safeImg = extractSafeImgElementHtml(el);
    if (!safeImg) return '';
    const imgId = String(imgCounterRef.value++);
    imageMap.set(imgId, safeImg);
    placeholderImgIds.push(imgId);
    return `<img id="${imgId}"/>`;
  }

  let inner = '';
  for (const child of Array.from(el.childNodes)) {
    inner += serializeInlineChildNodes(child, imageMap, imgCounterRef, placeholderImgIds);
  }

  const mappedTag = INLINE_TAG_REMAP[tag];
  if (mappedTag && inner) {
    return `<${mappedTag}>${inner}</${mappedTag}>`;
  }
  return inner;
}

function prepareChapterForMegaBatch(
  chapterIndex: number,
  originalTitle: string,
  originalContent: string,
  originalWordCount: number,
  isRepairPass: boolean
): PreparedChapterForBatch {
  const imageMap = new Map<string, string>();
  const imgCounterRef = { value: 0 };
  const blocks: ExtractedRichBlock[] = [];
  let paragraphIdCounter = 0;

  const raw = (originalContent || '').trim();
  if (raw && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(raw, 'text/html');
      const candidates: Element[] = [];
      const walk = (root: Element) => {
        for (const child of Array.from(root.children)) {
          const tag = child.tagName.toLowerCase();
          if (tag === 'img') {
            candidates.push(child);
            continue;
          }
          if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6' || tag === 'p' || tag === 'blockquote' || tag === 'li' || tag === 'figure') {
            const hasInnerBlock = Boolean(child.querySelector('h1, h2, h3, h4, h5, h6, p, blockquote, li, figure'));
            if (hasInnerBlock) {
              walk(child);
            } else {
              candidates.push(child);
            }
            continue;
          }
          if (BLOCK_ELEMENT_TAGS.has(tag)) {
            const hasInnerBlock = Boolean(child.querySelector('h1, h2, h3, h4, h5, h6, p, blockquote, li, figure, div, ul, ol'));
            if (hasInnerBlock) {
              walk(child);
            } else {
              candidates.push(child);
            }
            continue;
          }
          candidates.push(child);
        }
      };
      walk(doc.body);

      for (const el of candidates) {
        const elTag = el.tagName.toLowerCase();
        if (elTag === 'img') {
          const safeImg = extractSafeImgElementHtml(el);
          if (safeImg) {
            blocks.push({
              kind: 'standalone_image',
              tag: 'img',
              taggedHtml: '',
              plainText: '',
              rawHtml: `<p>${safeImg}</p>`,
              placeholderImgIds: []
            });
          }
          continue;
        }

        const placeholderImgIds: string[] = [];
        let serialized = '';
        for (const child of Array.from(el.childNodes)) {
          serialized += serializeInlineChildNodes(child, imageMap, imgCounterRef, placeholderImgIds);
        }
        serialized = serialized.replace(/\s+/g, ' ').trim();
        const plainText = (el.textContent || '').replace(/\s+/g, ' ').trim();

        if (!plainText && placeholderImgIds.length > 0) {
          // Pure image block — preserve verbatim without wasting LLM tokens
          const imgsHtml = placeholderImgIds
            .map((id) => imageMap.get(id) || '')
            .filter(Boolean)
            .join('');
          if (imgsHtml) {
            blocks.push({
              kind: 'standalone_image',
              tag: 'img',
              taggedHtml: '',
              plainText: '',
              rawHtml: `<p>${imgsHtml}</p>`,
              placeholderImgIds: []
            });
          }
          continue;
        }

        if (!plainText && !serialized) continue;

        const blockTag: ExtractedRichBlock['tag'] =
          elTag === 'h1' || elTag === 'h2' || elTag === 'h3' || elTag === 'h4' || elTag === 'h5' || elTag === 'h6'
            ? 'h2'
            : elTag === 'blockquote'
            ? 'blockquote'
            : 'p';

        const pId = paragraphIdCounter++;
        const rawRebuilt = restoreInlinePlaceholders(serialized, imageMap, placeholderImgIds);
        blocks.push({
          kind: 'text',
          tag: blockTag,
          paragraphId: pId,
          taggedHtml: serialized,
          plainText,
          rawHtml:
            blockTag === 'h2'
              ? `<h2>${rawRebuilt}</h2>`
              : blockTag === 'blockquote'
              ? `<blockquote><p>${rawRebuilt}</p></blockquote>`
              : `<p>${rawRebuilt}</p>`,
          placeholderImgIds
        });
      }
    } catch {
      // Fallback below
    }
  }

  if (blocks.length === 0 && raw) {
    const plainLines = raw
      .replace(/<[^>]+>/g, '\n')
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of plainLines) {
      const pId = paragraphIdCounter++;
      const escaped = escapeHtml(line);
      blocks.push({
        kind: 'text',
        tag: 'p',
        paragraphId: pId,
        taggedHtml: escaped,
        plainText: line,
        rawHtml: `<p>${escaped}</p>`,
        placeholderImgIds: []
      });
    }
  }

  const textBlocks = blocks.filter((b) => b.kind === 'text');
  const lines: string[] = [
    `<BOLUM_BASLANGIC id="${chapterIndex}">`,
    `<BASLIK>${escapeHtml(originalTitle || `Bölüm ${chapterIndex + 1}`)}</BASLIK>`
  ];
  for (const blk of textBlocks) {
    lines.push(`<p id="${blk.paragraphId}">${blk.taggedHtml}</p>`);
  }
  lines.push('</BOLUM_BITIS>');

  return {
    chapterIndex,
    originalTitle,
    originalContent,
    originalWordCount,
    isRepairPass,
    blocks,
    translatableCount: textBlocks.length,
    imageMap,
    formattedXml: lines.join('\n')
  };
}

function sanitizeTranslatedInlineMarkup(
  rawInline: string,
  imageMap: Map<string, string>,
  expectedImgIds: string[]
): string {
  const trimmed = (rawInline || '').trim();
  if (!trimmed) return '';

  const restoredIds = new Set<string>();
  let sanitized = '';

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(trimmed, 'text/html');
      const walkInline = (node: Node): string => {
        if (node.nodeType === 3) {
          return escapeHtml(node.textContent || '');
        }
        if (node.nodeType !== 1) return '';

        const el = node as Element;
        const tag = el.tagName.toLowerCase();

        if (tag === 'br') {
          return '<br/>';
        }
        if (tag === 'img') {
          const id = (el.getAttribute('id') || '').trim();
          if (id && imageMap.has(id)) {
            restoredIds.add(id);
            return imageMap.get(id)!;
          }
          const src = (el.getAttribute('src') || '').trim();
          if (src && (src.startsWith('oblivion-img://') || src.startsWith('data:image/'))) {
            return extractSafeImgElementHtml(el) || '';
          }
          return '';
        }

        let inner = '';
        for (const child of Array.from(el.childNodes)) {
          inner += walkInline(child);
        }

        const mapped = INLINE_TAG_REMAP[tag];
        if (mapped && inner) {
          return `<${mapped}>${inner}</${mapped}>`;
        }
        return inner;
      };

      for (const child of Array.from(doc.body.childNodes)) {
        sanitized += walkInline(child);
      }
    } catch {
      sanitized = escapeHtml(trimmed.replace(/<[^>]+>/g, ''));
    }
  } else {
    sanitized = trimmed
      .replace(/<(?!\/?(?:em|strong|i|b|u|s|sub|sup|br|img)\b)[^>]+>/gi, '')
      .replace(/<img\b[^>]*\bid=["']?(\d+)["']?[^>]*\/?>/gi, (_m, id: string) => {
        if (imageMap.has(id)) {
          restoredIds.add(id);
          return imageMap.get(id)!;
        }
        return '';
      });
  }

  // Auto-recover any inline image placeholder accidentally dropped by the model
  const missingImgs: string[] = [];
  for (const id of expectedImgIds) {
    if (!restoredIds.has(id)) {
      const imgHtml = imageMap.get(id);
      if (imgHtml) missingImgs.push(imgHtml);
    }
  }

  return [sanitized.trim(), ...missingImgs].filter(Boolean).join(' ').trim();
}

function restoreInlinePlaceholders(
  taggedHtml: string,
  imageMap: Map<string, string>,
  expectedImgIds: string[]
): string {
  return sanitizeTranslatedInlineMarkup(taggedHtml, imageMap, expectedImgIds);
}

function rebuildHtmlFromPreparedChapter(
  prepared: PreparedChapterForBatch,
  paragraphsById: Map<number, string>
): string {
  const htmlParts: string[] = [];

  for (const block of prepared.blocks) {
    if (block.kind === 'standalone_image') {
      htmlParts.push(block.rawHtml);
      continue;
    }

    const pId = block.paragraphId!;
    const rawCandidate = paragraphsById.get(pId);
    const innerHtml =
      rawCandidate && rawCandidate.trim()
        ? sanitizeTranslatedInlineMarkup(rawCandidate, prepared.imageMap, block.placeholderImgIds)
        : restoreInlinePlaceholders(block.taggedHtml, prepared.imageMap, block.placeholderImgIds);

    if (!innerHtml) continue;
    if (block.tag === 'h2') {
      htmlParts.push(`<h2>${innerHtml}</h2>`);
    } else if (block.tag === 'blockquote') {
      htmlParts.push(`<blockquote><p>${innerHtml}</p></blockquote>`);
    } else {
      htmlParts.push(`<p>${innerHtml}</p>`);
    }
  }

  const rawJoined = htmlParts.join('');
  return sanitizeChapterHtml(rawJoined, { allowInternalImageRefs: true });
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

export function parseMegaBatchResponse(
  rawText: string,
  expectedChapters: Array<{ chapterIndex: number; expectedParagraphCount: number; fallbackTitle: string }>
): ParsedMegaBatchResult {
  const cleaned = (rawText || '')
    .trim()
    .replace(/^```(?:xml|html|txt)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const expectedMap = new Map(expectedChapters.map((c) => [c.chapterIndex, c]));
  const startRegex = /<BOLUM_BASLANGIC\b[^>]*\bid=["']?(\d+)["']?[^>]*>/gi;
  const starts: Array<{ chapterIndex: number; contentStart: number; tagStart: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = startRegex.exec(cleaned)) !== null) {
    const chapterIndex = Number(match[1]);
    if (Number.isInteger(chapterIndex)) {
      starts.push({
        chapterIndex,
        tagStart: match.index,
        contentStart: match.index + match[0].length
      });
    }
  }

  const chapters: ParsedMegaBatchChapter[] = [];
  let hadIncompleteTrailing = false;

  for (let i = 0; i < starts.length; i++) {
    const current = starts[i];
    const nextStart = i + 1 < starts.length ? starts[i + 1].tagStart : cleaned.length;
    const rawSlice = cleaned.slice(current.contentStart, nextStart);
    const closeMatch = /<\/BOLUM_BITIS\s*>/i.exec(rawSlice);

    if (!closeMatch) {
      hadIncompleteTrailing = true;
      continue;
    }

    const sectionBody = rawSlice.slice(0, closeMatch.index);
    const trailingAfterClose = rawSlice.slice(closeMatch.index + closeMatch[0].length).trim();
    if (trailingAfterClose && /<BOLUM_BASLANGIC|<p\b|<BASLIK/i.test(trailingAfterClose)) {
      hadIncompleteTrailing = true;
    }

    const expected = expectedMap.get(current.chapterIndex);
    if (!expected) continue;

    const titleMatch = /<BASLIK>([\s\S]*?)<\/BASLIK>/i.exec(sectionBody);
    const translatedTitle = titleMatch?.[1]
      ? decodeBasicXmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
      : expected.fallbackTitle;

    const paragraphsById = new Map<number, string>();
    const pRegex = /<p\b[^>]*\bid=["']?(\d+)["']?[^>]*>([\s\S]*?)<\/p>/gi;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = pRegex.exec(sectionBody)) !== null) {
      const pId = Number(pMatch[1]);
      if (Number.isInteger(pId)) {
        paragraphsById.set(pId, pMatch[2].trim());
      }
    }

    // Fallback sequential alignment if model omitted id attributes on <p> tags
    if (paragraphsById.size === 0) {
      const plainPRegex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
      let seqIdx = 0;
      while ((pMatch = plainPRegex.exec(sectionBody)) !== null) {
        paragraphsById.set(seqIdx++, pMatch[1].trim());
      }
    }

    // Verify paragraph coverage so a truncated chapter isn't saved as complete
    const minRequired =
      expected.expectedParagraphCount >= 4
        ? Math.ceil(expected.expectedParagraphCount * 0.75)
        : expected.expectedParagraphCount;
    const isComplete = expected.expectedParagraphCount === 0 || paragraphsById.size >= minRequired;

    if (!isComplete) {
      hadIncompleteTrailing = true;
      continue;
    }

    chapters.push({
      chapterIndex: current.chapterIndex,
      translatedTitle: translatedTitle || expected.fallbackTitle,
      paragraphsById,
      complete: true
    });
  }

  if (starts.length === 0 && cleaned.length > 0) {
    hadIncompleteTrailing = true;
  }

  return { chapters, hadIncompleteTrailing };
}

function splitNotesPreservingSources(notes: string): {
  translatable: string;
  sourceLines: string[];
} {
  const lines = (notes || '').split('\n');
  const sourceLines: string[] = [];
  const otherLines: string[] = [];

  for (const line of lines) {
    if (/^\s*Kaynak:\s*https?:\/\/\S+/i.test(line)) {
      sourceLines.push(line.trim());
    } else if (line.trim()) {
      otherLines.push(line);
    }
  }

  return {
    translatable: otherLines.join('\n').trim(),
    sourceLines
  };
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);

    const onAbort = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort);
  });
}

async function postTranslateJson<T>(
  endpoint: string,
  payload: unknown,
  signal: AbortSignal
): Promise<T> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new TranslationApiError('İnternet bağlantısı yok.', 0, 'OFFLINE');
  }

  const reqController = new AbortController();
  let timedOut = false;
  const onParentAbort = () => reqController.abort();
  if (signal.aborted) {
    reqController.abort();
  } else {
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    reqController.abort();
  }, TRANSLATE_REQUEST_TIMEOUT_MS);

  let res: Response;
  let data: Record<string, unknown> = {};
  try {
    res = await apiFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: reqController.signal
    });
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      // Non-JSON response
    }
  } catch (err) {
    if (timedOut && !signal.aborted) {
      throw new TranslationApiError(
        'Çeviri isteği zaman aşımına uğradı (70 sn). İnternet bağlantınızı kontrol edip tekrar deneyin.',
        408,
        'TIMEOUT'
      );
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new TranslationApiError(
      'Sunucuya bağlanılamadı. İnternet bağlantınızı kontrol edin.',
      0,
      'OFFLINE'
    );
  } finally {
    window.clearTimeout(timeoutId);
    signal.removeEventListener('abort', onParentAbort);
  }

  if (!res.ok) {
    const msg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Çeviri sunucusu hatası (${res.status}).`;
    const code =
      typeof data.code === 'string'
        ? data.code
        : res.status === 429
        ? 'RATE_LIMIT'
        : undefined;
    throw new TranslationApiError(msg, res.status, code);
  }

  return data as T;
}

async function persistBookTranslationState(bookId: string, state: BookTranslationState) {
  if (deletedBookIds.has(bookId)) return;
  try {
    await FenrirDB.updateBookPartial(bookId, { translationState: state });
    if (!deletedBookIds.has(bookId)) {
      emitTranslated({ bookId, metadataUpdated: true });
    }
  } catch {
    // Ignore persistence failure for secondary state
  }
}

export async function verifyBookFullyTranslated(
  bookId: string
): Promise<TranslationVerificationResult> {
  const [book, metas, chapters] = await Promise.all([
    FenrirDB.getBook(bookId),
    FenrirDB.getBookChaptersList(bookId),
    FenrirDB.getAllBookChapters(bookId)
  ]);

  if (!book) {
    return {
      verified: false,
      bookTitle: '',
      totalChapters: 0,
      translatedCount: 0,
      pendingCount: 0,
      faultyCount: 0,
      reason: 'Kitap bulunamadı.'
    };
  }

  const expectedTotal = Math.max(book.totalChapters || 0, metas.length);
  if (expectedTotal === 0 || chapters.length === 0) {
    return {
      verified: false,
      bookTitle: book.title,
      totalChapters: 0,
      translatedCount: 0,
      pendingCount: 0,
      faultyCount: 0,
      reason: 'Kitapta doğrulanacak bölüm bulunamadı.'
    };
  }

  let translatedCount = 0;
  let pendingCount = 0;
  let faultyCount = 0;

  for (const ch of chapters) {
    const status = ch.translationStatus || ch.status;
    if (status === 'faulty') {
      faultyCount++;
      continue;
    }
    if (status !== 'translated' && !ch.isTranslated) {
      pendingCount++;
      continue;
    }

    const report = evaluateTranslationQuality({
      translatedHtmlOrText: ch.content,
      originalWordCount: ch.originalWordCount
    });
    if (!report.isHealthy) {
      faultyCount++;
      continue;
    }
    translatedCount++;
  }

  const missingCount = Math.max(0, expectedTotal - chapters.length);
  pendingCount += missingCount;

  const verified = pendingCount === 0 && faultyCount === 0 && translatedCount === expectedTotal;
  let reason: string | undefined;
  if (!verified) {
    const parts: string[] = [];
    if (pendingCount > 0) parts.push(`${pendingCount} bölüm henüz çevrilmedi`);
    if (faultyCount > 0) parts.push(`${faultyCount} bölüm eksik/hatalı görünüyor`);
    reason = parts.join(', ') || 'Tüm bölümler tam doğrulanamadı.';
  }

  return {
    verified,
    bookTitle: book.title,
    totalChapters: expectedTotal,
    translatedCount,
    pendingCount,
    faultyCount,
    reason
  };
}

async function translateSingleChapterChunked(params: {
  bookId: string;
  bookTitle: string;
  translationStyle: TranslationStyleId;
  termDictionary: BookTermRule[];
  prepared: PreparedChapterForBatch;
  signal: AbortSignal;
}): Promise<{ title: string; html: string }> {
  const { bookTitle, translationStyle, termDictionary, prepared, signal } = params;
  const textBlocks = prepared.blocks.filter((b) => b.kind === 'text');

  if (textBlocks.length === 0) {
    return {
      title: prepared.originalTitle,
      html: sanitizeChapterHtml(prepared.originalContent, { allowInternalImageRefs: true })
    };
  }

  const chunks: ExtractedRichBlock[][] = [];
  let activeChunk: ExtractedRichBlock[] = [];
  let activeChars = 0;

  for (const blk of textBlocks) {
    if (
      activeChunk.length > 0 &&
      (activeChars + blk.taggedHtml.length > CHUNK_CHAR_LIMIT ||
        activeChunk.length >= CHUNK_MAX_PARAGRAPHS)
    ) {
      chunks.push(activeChunk);
      activeChunk = [];
      activeChars = 0;
    }
    activeChunk.push(blk);
    activeChars += blk.taggedHtml.length;
  }
  if (activeChunk.length > 0) {
    chunks.push(activeChunk);
  }

  let finalTitle = prepared.originalTitle;
  const paragraphsById = new Map<number, string>();

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const chunk = chunks[cIdx];
    const res = await postTranslateJson<{
      translatedTitle: string;
      translatedParagraphs: string[];
    }>(
      '/api/translate/chapter',
      {
        bookTitle,
        chapterTitle: prepared.originalTitle,
        translateTitle: cIdx === 0,
        paragraphs: chunk.map((b) => b.taggedHtml),
        termDictionary,
        translationStyle,
        repairHint: prepared.isRepairPass
      },
      signal
    );

    if (cIdx === 0 && res.translatedTitle?.trim()) {
      finalTitle = res.translatedTitle.trim();
    }

    const outList = Array.isArray(res.translatedParagraphs) ? res.translatedParagraphs : [];
    for (let pIdx = 0; pIdx < chunk.length; pIdx++) {
      const blk = chunk[pIdx];
      paragraphsById.set(blk.paragraphId!, outList[pIdx] || blk.taggedHtml);
    }

    if (cIdx < chunks.length - 1) {
      const ok = await abortableDelay(INTER_REQUEST_DELAY_MS, signal);
      if (!ok) throw new DOMException('Aborted', 'AbortError');
    }
  }

  return {
    title: finalTitle,
    html: rebuildHtmlFromPreparedChapter(prepared, paragraphsById)
  };
}

let pendingPauseReason: TranslationPauseReason | null = null;
let pendingPauseMessage: string | null = null;

function pauseWithReason(reason: TranslationPauseReason, message: string | null) {
  pendingPauseReason = reason;
  pendingPauseMessage = message;
  currentAbortController?.abort();
}

async function runTranslationForBook(
  bookId: string,
  options?: {
    styleOverride?: TranslationStyleId;
    autoDownloadTranslatedEpub?: boolean;
  }
): Promise<void> {
  ensureGlobalListeners();
  clearRateLimitResumeTimer();
  if (deletedBookIds.has(bookId)) {
    return;
  }

  let book = await FenrirDB.getBook(bookId);
  if (!book) {
    setJobState(() => null);
    return;
  }

  const updatesNeeded: Parameters<typeof FenrirDB.updateBookPartial>[1] = {};
  if (options?.styleOverride && options.styleOverride !== book.translationStyle) {
    updatesNeeded.translationStyle = options.styleOverride;
  }
  if (!book.autoTranslateNewChapters) {
    updatesNeeded.autoTranslateNewChapters = true;
  }
  if (
    options?.autoDownloadTranslatedEpub !== undefined &&
    options.autoDownloadTranslatedEpub !== book.autoDownloadTranslatedEpub
  ) {
    updatesNeeded.autoDownloadTranslatedEpub = options.autoDownloadTranslatedEpub;
  }

  if (Object.keys(updatesNeeded).length > 0) {
    const updated = await FenrirDB.updateBookPartial(bookId, updatesNeeded);
    if (updated) {
      book = updated;
    }
  }

  const progress = await FenrirDB.getBookTranslationProgress(bookId);
  if (progress.total === 0) {
    return;
  }

  const finalizeAndMaybeExportEpub = async (latestTotal: number, latestDone: number) => {
    const latestBook = (await FenrirDB.getBook(bookId)) || book!;
    await persistBookTranslationState(bookId, {
      status: 'completed',
      updatedAt: Date.now()
    });

    setJobState((prev) =>
      prev && prev.bookId === bookId
        ? {
            ...prev,
            status: 'completed',
            pauseReason: undefined,
            done: latestDone,
            total: latestTotal || prev.total,
            errorMessage: null,
            queuedBookIds: [...queuedIds],
            updatedAt: Date.now()
          }
        : prev
    );

    if (latestBook.autoDownloadTranslatedEpub) {
      const verification = await verifyBookFullyTranslated(bookId);
      if (verification.verified) {
        try {
          const filename = await buildAndDownloadBookEpub(bookId);
          emitTranslated({ bookId, metadataUpdated: true, epubDownloadedFilename: filename });
        } catch (err) {
          emitTranslated({
            bookId,
            metadataUpdated: true,
            epubBlockedReason:
              err instanceof Error ? err.message : 'Türkçe EPUB oluşturulamadı.'
          });
        }
      } else {
        emitTranslated({
          bookId,
          metadataUpdated: true,
          epubBlockedReason: `EPUB indirilmedi: ${verification.reason || 'Tüm bölümler doğrulanamadı.'}`
        });
      }
    }
  };

  if (progress.pendingIndices.length === 0 && book.metadataTranslated) {
    setJobState(() => ({
      bookId: book!.id,
      bookTitle: book!.title,
      status: 'completed',
      done: progress.translatedCount,
      total: progress.total,
      currentChapterIndex: Math.max(0, progress.total - 1),
      currentChapterTitle: '',
      errorMessage: null,
      queuedBookIds: [...queuedIds],
      startedAt: Date.now(),
      updatedAt: Date.now()
    }));
    await finalizeAndMaybeExportEpub(progress.total, progress.translatedCount);
    return;
  }

  const controller = new AbortController();
  currentAbortController = controller;
  pendingPauseReason = null;
  pendingPauseMessage = null;

  const startedAt = Date.now();
  const initialDone = progress.translatedCount;
  const totalChapters = progress.total;

  setJobState(() => ({
    bookId: book!.id,
    bookTitle: book!.title,
    status: 'translating',
    done: initialDone,
    total: totalChapters,
    currentChapterIndex: progress.pendingIndices[0] ?? 0,
    currentChapterTitle: book!.metadataTranslated
      ? 'Bölümler paketleniyor...'
      : 'Kitap bilgileri çevriliyor...',
    errorMessage: null,
    queuedBookIds: [...queuedIds],
    startedAt,
    updatedAt: startedAt
  }));

  await persistBookTranslationState(bookId, {
    status: 'translating',
    updatedAt: Date.now()
  });

  const handlePauseOrFailure = async (reason: TranslationPauseReason, message: string | null) => {
    if (deletedBookIds.has(bookId)) {
      clearRateLimitResumeTimer();
      return;
    }

    const latestProgress = await FenrirDB.getBookTranslationProgress(bookId).catch(() => ({
      total: totalChapters,
      translatedCount: currentJob?.done ?? initialDone,
      pendingIndices: []
    }));

    if (deletedBookIds.has(bookId)) {
      clearRateLimitResumeTimer();
      return;
    }

    const pausedState: BookTranslationState = {
      status: 'paused',
      pauseReason: reason,
      lastError: message || undefined,
      updatedAt: Date.now()
    };
    await persistBookTranslationState(bookId, pausedState);

    if (deletedBookIds.has(bookId)) {
      clearRateLimitResumeTimer();
      return;
    }

    setJobState((prev) =>
      prev && prev.bookId === bookId
        ? {
            ...prev,
            status: 'paused',
            pauseReason: reason,
            done: latestProgress.translatedCount,
            total: latestProgress.total || prev.total,
            errorMessage: message,
            queuedBookIds: [...queuedIds],
            updatedAt: Date.now()
          }
        : prev
    );

    if (reason === 'rate_limit') {
      const waitMs = getEarliestCooldownWaitMs();
      if (typeof waitMs === 'number' && waitMs > 0) {
        clearRateLimitResumeTimer();
        const scheduledDelay = Math.min(waitMs + 300, 10 * 60_000);
        rateLimitResumeBookId = bookId;
        rateLimitResumeTimerId = window.setTimeout(() => {
          rateLimitResumeTimerId = null;
          rateLimitResumeBookId = null;
          if (
            !deletedBookIds.has(bookId) &&
            currentJob?.bookId === bookId &&
            currentJob.status === 'paused' &&
            currentJob.pauseReason === 'rate_limit'
          ) {
            void resumeBookTranslation(bookId);
          }
        }, scheduledDelay);
      }
    } else {
      clearRateLimitResumeTimer();
    }
  };

  try {
    const termDictionary: BookTermRule[] = book.termDictionary || [];
    const activeStyle: TranslationStyleId = book.translationStyle || DEFAULT_TRANSLATION_STYLE;

    // 1. Translate Book Title, Notes, and Chapter Titles first if not already done
    if (!book.metadataTranslated) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await handlePauseOrFailure(
          'offline',
          'İnternet bağlantısı yok. Bağlantı dönünce otomatik devam edecek.'
        );
        return;
      }

      const chaptersMeta = await FenrirDB.getBookChaptersList(bookId);
      const { translatable: translatableNotes, sourceLines } = splitNotesPreservingSources(
        book.notes || ''
      );

      let translatedTitle = book.title;
      let translatedNotes = book.notes || '';

      const totalBatches = Math.max(1, Math.ceil(chaptersMeta.length / METADATA_BATCH_SIZE));

      for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
        if (deletedBookIds.has(bookId)) {
          return;
        }
        if (controller.signal.aborted) {
          await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
          return;
        }

        const slice = chaptersMeta.slice(
          batchIdx * METADATA_BATCH_SIZE,
          (batchIdx + 1) * METADATA_BATCH_SIZE
        );

        const isFirst = batchIdx === 0;
        const isLastBatch = batchIdx === totalBatches - 1;
        const metaRes = await postTranslateJson<{
          translatedBookTitle: string;
          translatedNotes: string;
          translatedChapterTitles: Array<{ index: number; title: string }>;
        }>(
          '/api/translate/metadata',
          {
            translateBookMeta: isFirst,
            bookTitle: isFirst ? book.title : '',
            notes: isFirst ? translatableNotes : '',
            chapterTitles: slice.map((c) => ({ index: c.index, title: c.title })),
            termDictionary,
            translationStyle: activeStyle
          },
          controller.signal
        );

        if (deletedBookIds.has(bookId)) {
          return;
        }

        if (isFirst) {
          if (metaRes.translatedBookTitle?.trim()) {
            translatedTitle = metaRes.translatedBookTitle.trim();
          }
          const combinedNotes = [metaRes.translatedNotes?.trim() || '', ...sourceLines]
            .filter(Boolean)
            .join('\n');
          translatedNotes = combinedNotes;
        }

        const batchTitles = Array.isArray(metaRes.translatedChapterTitles)
          ? metaRes.translatedChapterTitles
          : [];

        const updatedBook = await FenrirDB.saveTranslatedBookMetadata(bookId, {
          ...(isFirst ? { title: translatedTitle, notes: translatedNotes } : {}),
          chapterTitles: batchTitles,
          metadataTranslated: isLastBatch
        });

        if (deletedBookIds.has(bookId)) {
          return;
        }

        if (updatedBook) {
          book = updatedBook;
          setJobState((prev) =>
            prev && prev.bookId === bookId
              ? {
                  ...prev,
                  bookTitle: updatedBook.title,
                  currentChapterTitle: isLastBatch
                    ? 'Bölümler paketleniyor...'
                    : `Başlıklar çevriliyor (${Math.min(
                        chaptersMeta.length,
                        (batchIdx + 1) * METADATA_BATCH_SIZE
                      )}/${chaptersMeta.length})...`,
                  updatedAt: Date.now()
                }
              : prev
          );
        }
        emitTranslated({ bookId, metadataUpdated: true });

        if (!isLastBatch) {
          const ok = await abortableDelay(1200, controller.signal);
          if (!ok) {
            await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
            return;
          }
        }
      }

      const okAfterMeta = await abortableDelay(INTER_REQUEST_DELAY_MS, controller.signal);
      if (!okAfterMeta) {
        await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
        return;
      }
    }

    // 2. Smart Mega-Batch Packaging + Partial Recovery + Single-Chapter Chunked Fallback
    const [latestProgress, chaptersMetaList] = await Promise.all([
      FenrirDB.getBookTranslationProgress(bookId),
      FenrirDB.getBookChaptersList(bookId)
    ]);

    const attemptMap = new Map<number, number>();
    for (const meta of chaptersMetaList) {
      if (typeof meta.translationRepairAttempts === 'number') {
        attemptMap.set(meta.index, meta.translationRepairAttempts);
      }
    }

    const queue = [...latestProgress.pendingIndices];
    let doneCount = latestProgress.translatedCount;
    let currentCharBudget = MEGA_BATCH_MAX_CHARS;
    let currentMaxChapters = MEGA_BATCH_MAX_CHAPTERS;
    const forceChunkedSingle = new Set<number>();
    let consecutiveSingleServerErrors = 0;

    const isTransientServerOrTimeoutError = (err: unknown): boolean => {
      if (controller.signal.aborted) return false;
      if (err instanceof DOMException && err.name === 'AbortError') return false;
      if (!(err instanceof TranslationApiError)) return false;
      if (
        err.status === 429 ||
        err.status === 401 ||
        err.status === 403 ||
        err.status === 0 ||
        err.code === 'RATE_LIMIT' ||
        err.code === 'ALL_KEYS_RATE_LIMITED' ||
        err.code === 'OFFLINE' ||
        err.code === 'NO_API_KEY' ||
        err.code === 'ACCESS_PIN_REQUIRED'
      ) {
        return false;
      }
      if (
        err.code === 'TIMEOUT' ||
        err.code === 'MEGA_BATCH_FALLBACK' ||
        err.status === 408 ||
        err.status === 500 ||
        err.status === 502 ||
        err.status === 503 ||
        err.status === 504
      ) {
        return true;
      }
      return /harici servis|yanıt vermiyor|zaman aşımı|timeout|paket çeviri/i.test(err.message);
    };

    const recordCompletedOrFaultyChapter = async (
      prepared: PreparedChapterForBatch,
      finalTitle: string,
      finalHtml: string
    ) => {
      if (deletedBookIds.has(bookId)) return;
      const qualityReport = evaluateTranslationQuality({
        translatedHtmlOrText: finalHtml,
        originalWordCount: prepared.originalWordCount
      });

      if (qualityReport.isHealthy) {
        await FenrirDB.saveTranslatedChapter(
          bookId,
          prepared.chapterIndex,
          finalTitle,
          finalHtml,
          { originalWordCount: prepared.originalWordCount }
        );
        doneCount++;

        setJobState((prev) =>
          prev && prev.bookId === bookId
            ? {
                ...prev,
                done: doneCount,
                currentChapterIndex: prepared.chapterIndex,
                currentChapterTitle: finalTitle,
                updatedAt: Date.now()
              }
            : prev
        );
        emitTranslated({ bookId, chapterIndex: prepared.chapterIndex });
      } else {
        const prevAttempts = attemptMap.get(prepared.chapterIndex) ?? 0;
        const nextAttempt = prevAttempts + 1;
        attemptMap.set(prepared.chapterIndex, nextAttempt);

        if (nextAttempt < 2) {
          // Keep clean original untouched in chapterBodies and retry at end
          await FenrirDB.markChaptersTranslationFaulty(bookId, [
            {
              index: prepared.chapterIndex,
              reason:
                qualityReport.reasonText ||
                'Eksik veya İngilizce kalmış çeviri tespit edildi.',
              repairAttempts: nextAttempt,
              originalWordCount: prepared.originalWordCount
            }
          ]);
          queue.push(prepared.chapterIndex);
          emitTranslated({ bookId, chapterIndex: prepared.chapterIndex });
        } else {
          await FenrirDB.markChaptersTranslationFaulty(bookId, [
            {
              index: prepared.chapterIndex,
              reason:
                qualityReport.reasonText ||
                '2 denemeden sonra kısmi çeviri olarak işaretlendi.',
              repairAttempts: 2,
              originalWordCount: prepared.originalWordCount,
              contentOverride: finalHtml,
              titleOverride: finalTitle
            }
          ]);
          emitTranslated({ bookId, chapterIndex: prepared.chapterIndex });
        }
      }
    };

    while (queue.length > 0) {
      if (deletedBookIds.has(bookId)) {
        return;
      }
      if (controller.signal.aborted) {
        await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
        return;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await handlePauseOrFailure(
          'offline',
          'İnternet bağlantısı kesildi. Bağlantı dönünce otomatik devam edecek.'
        );
        return;
      }

      const firstIndex = queue[0];
      const firstChapter = await FenrirDB.getChapter(bookId, firstIndex);
      if (!firstChapter) {
        queue.shift();
        continue;
      }

      const firstOriginalWordCount =
        typeof firstChapter.originalWordCount === 'number' && firstChapter.originalWordCount > 0
          ? firstChapter.originalWordCount
          : countPlainWordsFromHtml(firstChapter.content);
      const firstPrepared = prepareChapterForMegaBatch(
        firstIndex,
        firstChapter.title,
        firstChapter.content,
        firstOriginalWordCount,
        (attemptMap.get(firstIndex) ?? 0) > 0 || firstChapter.translationStatus === 'faulty'
      );

      // Single giant chapter or previously truncated 1-chapter packet -> use /api/translate/chapter chunked mode
      if (
        forceChunkedSingle.has(firstIndex) ||
        firstPrepared.formattedXml.length > MEGA_BATCH_SINGLE_CHAPTER_HARD_LIMIT
      ) {
        queue.shift();
        setJobState((prev) =>
          prev && prev.bookId === bookId
            ? {
                ...prev,
                currentChapterIndex: firstIndex,
                currentChapterTitle: firstPrepared.isRepairPass
                  ? `Onarım: ${firstChapter.title}`
                  : firstChapter.title,
                done: doneCount,
                total: latestProgress.total,
                updatedAt: Date.now()
              }
            : prev
        );

        let singleResult: { title: string; html: string };
        try {
          singleResult = await translateSingleChapterChunked({
            bookId,
            bookTitle: book.title,
            translationStyle: activeStyle,
            termDictionary,
            prepared: firstPrepared,
            signal: controller.signal
          });
        } catch (err) {
          queue.unshift(firstIndex);
          if (isTransientServerOrTimeoutError(err)) {
            consecutiveSingleServerErrors++;
            if (consecutiveSingleServerErrors < 2) {
              setJobState((prev) =>
                prev && prev.bookId === bookId
                  ? {
                      ...prev,
                      currentChapterIndex: firstIndex,
                      currentChapterTitle: `Sunucu yanıtı gecikti, tekrar deneniyor: ${firstChapter.title}`,
                      updatedAt: Date.now()
                    }
                  : prev
              );
              const okRetry = await abortableDelay(2000, controller.signal);
              if (!okRetry) {
                await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
                return;
              }
              continue;
            }
            const status = err instanceof TranslationApiError ? err.status : 502;
            const code = err instanceof TranslationApiError ? err.code : undefined;
            throw new TranslationApiError(
              'Tekli bölüm çevirisi art arda 2 kez sunucu/zaman aşımı hatası verdi. Kısa bir süre sonra "Devam Et" ile kaldığınız bölümden sürdürebilirsiniz.',
              status,
              code
            );
          }
          throw err;
        }

        consecutiveSingleServerErrors = 0;

        await recordCompletedOrFaultyChapter(
          firstPrepared,
          singleResult.title,
          singleResult.html
        );

        if (queue.length > 0) {
          const ok = await abortableDelay(INTER_REQUEST_DELAY_MS, controller.signal);
          if (!ok) {
            await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
            return;
          }
        }
        continue;
      }

      // Build Mega-Batch packet up to currentCharBudget & currentMaxChapters
      const packet: PreparedChapterForBatch[] = [firstPrepared];
      queue.shift();
      let packetChars = firstPrepared.formattedXml.length;

      while (queue.length > 0 && packet.length < currentMaxChapters) {
        const nextIdx = queue[0];
        if (forceChunkedSingle.has(nextIdx)) break;

        const nextChapter = await FenrirDB.getChapter(bookId, nextIdx);
        if (!nextChapter) {
          queue.shift();
          continue;
        }

        const nextOriginalWordCount =
          typeof nextChapter.originalWordCount === 'number' && nextChapter.originalWordCount > 0
            ? nextChapter.originalWordCount
            : countPlainWordsFromHtml(nextChapter.content);
        const nextPrepared = prepareChapterForMegaBatch(
          nextIdx,
          nextChapter.title,
          nextChapter.content,
          nextOriginalWordCount,
          (attemptMap.get(nextIdx) ?? 0) > 0 || nextChapter.translationStatus === 'faulty'
        );

        if (nextPrepared.formattedXml.length > MEGA_BATCH_SINGLE_CHAPTER_HARD_LIMIT) {
          break;
        }

        const addedLen = nextPrepared.formattedXml.length + 2; // +\n\n separator
        if (packetChars + addedLen > currentCharBudget) {
          break;
        }

        packet.push(nextPrepared);
        queue.shift();
        packetChars += addedLen;
      }

      const rangeLabel =
        packet.length === 1
          ? packet[0].originalTitle
          : `Paket (${packet.length} bölüm: #${packet[0].chapterIndex + 1}–#${packet[packet.length - 1].chapterIndex + 1})`;

      setJobState((prev) =>
        prev && prev.bookId === bookId
          ? {
              ...prev,
              currentChapterIndex: packet[0].chapterIndex,
              currentChapterTitle: rangeLabel,
              done: doneCount,
              total: latestProgress.total,
              updatedAt: Date.now()
            }
          : prev
      );

      let batchResponse: { rawText: string; finishReason?: string };
      try {
        batchResponse = await postTranslateJson<{
          rawText: string;
          finishReason?: string;
        }>(
          '/api/translate/mega-batch',
          {
            bookTitle: book.title,
            payload: packet.map((p) => p.formattedXml).join('\n\n'),
            termDictionary,
            translationStyle: activeStyle,
            repairHint: packet.some((p) => p.isRepairPass)
          },
          controller.signal
        );
      } catch (err) {
        // Put packet chapters back cleanly at front of queue so progress is preserved on pause/resume
        for (let i = packet.length - 1; i >= 0; i--) {
          queue.unshift(packet[i].chapterIndex);
        }

        if (isTransientServerOrTimeoutError(err)) {
          forceChunkedSingle.add(packet[0].chapterIndex);
          currentCharBudget = Math.max(
            MEGA_BATCH_MIN_CHARS,
            Math.floor(currentCharBudget * 0.65)
          );
          currentMaxChapters = Math.max(1, currentMaxChapters - 1);
          setJobState((prev) =>
            prev && prev.bookId === bookId
              ? {
                  ...prev,
                  currentChapterIndex: packet[0].chapterIndex,
                  currentChapterTitle: `Paket yanıt vermedi, tekli moda geçiliyor: ${packet[0].originalTitle}`,
                  updatedAt: Date.now()
                }
              : prev
          );
          const okFallback = await abortableDelay(1200, controller.signal);
          if (!okFallback) {
            await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
            return;
          }
          continue;
        }
        throw err;
      }

      consecutiveSingleServerErrors = 0;

      const parsed = parseMegaBatchResponse(
        batchResponse.rawText,
        packet.map((p) => ({
          chapterIndex: p.chapterIndex,
          expectedParagraphCount: p.translatableCount,
          fallbackTitle: p.originalTitle
        }))
      );

      const completedByIndex = new Map(parsed.chapters.map((c) => [c.chapterIndex, c]));
      const uncompletedIndices: number[] = [];
      let completedCountInPacket = 0;

      // Save each completed chapter immediately to chapterBodies; keep incomplete trailing chapters pending
      for (const prepared of packet) {
        const result = completedByIndex.get(prepared.chapterIndex);
        if (!result) {
          uncompletedIndices.push(prepared.chapterIndex);
          continue;
        }
        const rebuiltHtml = rebuildHtmlFromPreparedChapter(prepared, result.paragraphsById);
        await recordCompletedOrFaultyChapter(prepared, result.translatedTitle, rebuiltHtml);
        completedCountInPacket++;
      }

      // Restore uncompleted chapters to the front of queue in exact order
      for (let i = uncompletedIndices.length - 1; i >= 0; i--) {
        queue.unshift(uncompletedIndices[i]);
      }

      const hitTokenLimit =
        batchResponse.finishReason === 'MAX_TOKENS' ||
        parsed.hadIncompleteTrailing ||
        uncompletedIndices.length > 0;

      if (hitTokenLimit) {
        if (packet.length === 1 && uncompletedIndices.length === 1) {
          // Single chapter failed/truncated in Mega-Batch -> fall back to chunked paragraph translation
          forceChunkedSingle.add(packet[0].chapterIndex);
        } else {
          currentCharBudget = Math.max(
            MEGA_BATCH_MIN_CHARS,
            Math.floor(currentCharBudget * 0.6)
          );
          currentMaxChapters = Math.max(
            1,
            Math.min(currentMaxChapters - 1, Math.max(1, completedCountInPacket || 1))
          );
        }
      } else if (completedCountInPacket === packet.length) {
        currentCharBudget = Math.min(MEGA_BATCH_MAX_CHARS, currentCharBudget + 2500);
        currentMaxChapters = Math.min(MEGA_BATCH_MAX_CHAPTERS, currentMaxChapters + 1);
      }

      if (queue.length > 0) {
        const ok = await abortableDelay(INTER_REQUEST_DELAY_MS, controller.signal);
        if (!ok) {
          await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
          return;
        }
      }
    }

    // 3. Completed translation pass for this book
    if (deletedBookIds.has(bookId)) {
      return;
    }
    const finalProgress = await FenrirDB.getBookTranslationProgress(bookId);
    if (deletedBookIds.has(bookId)) {
      return;
    }
    await finalizeAndMaybeExportEpub(
      finalProgress.total || latestProgress.total,
      finalProgress.translatedCount
    );

    // Start next queued book if any
    if (queuedIds.length > 0) {
      const nextBookId = queuedIds.shift()!;
      setJobState((prev) => (prev ? { ...prev, queuedBookIds: [...queuedIds] } : prev));
      void runTranslationForBook(nextBookId);
    }
  } catch (err) {
    if (deletedBookIds.has(bookId)) {
      return;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      await handlePauseOrFailure(pendingPauseReason || 'manual', pendingPauseMessage);
      return;
    }

    if (err instanceof TranslationApiError) {
      if (err.code === 'OFFLINE' || err.status === 0) {
        await handlePauseOrFailure(
          'offline',
          'İnternet bağlantısı kesildi. Bağlantı geri geldiğinde otomatik devam edecek.'
        );
        return;
      }
      if (
        err.status === 429 ||
        err.code === 'RATE_LIMIT' ||
        err.code === 'ALL_KEYS_RATE_LIMITED'
      ) {
        await handlePauseOrFailure('rate_limit', buildRateLimitPauseMessage());
        return;
      }
      await handlePauseOrFailure('error', err.message);
      return;
    }

    await handlePauseOrFailure(
      'error',
      err instanceof Error ? err.message : 'Çeviri sırasında beklenmeyen bir hata oluştu.'
    );
  } finally {
    if (currentAbortController === controller) {
      currentAbortController = null;
    }
  }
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

export function subscribeBookTranslated(
  listener: (event: BookTranslatedEvent) => void
): () => void {
  translatedListeners.add(listener);
  return () => {
    translatedListeners.delete(listener);
  };
}

export function startBookTranslation(
  bookId: string,
  styleOverride?: TranslationStyleId,
  options?: { autoDownloadTranslatedEpub?: boolean }
): 'started' | 'queued' | 'already_running' {
  ensureGlobalListeners();
  deletedBookIds.delete(bookId);
  clearRateLimitResumeTimer();
  const pendingMetaUpdates: Parameters<typeof FenrirDB.updateBookPartial>[1] = {};
  if (styleOverride) {
    pendingMetaUpdates.translationStyle = styleOverride;
  }
  if (options?.autoDownloadTranslatedEpub !== undefined) {
    pendingMetaUpdates.autoDownloadTranslatedEpub = options.autoDownloadTranslatedEpub;
  }
  if (Object.keys(pendingMetaUpdates).length > 0) {
    void FenrirDB.updateBookPartial(bookId, pendingMetaUpdates).catch(() => {});
  }

  if (currentJob?.status === 'translating') {
    if (currentJob.bookId === bookId) return 'already_running';
    if (!queuedIds.includes(bookId)) {
      queuedIds.push(bookId);
      setJobState((prev) => (prev ? { ...prev, queuedBookIds: [...queuedIds] } : prev));
    }
    return 'queued';
  }

  queuedIds = queuedIds.filter((id) => id !== bookId);
  void runTranslationForBook(bookId, {
    styleOverride,
    autoDownloadTranslatedEpub: options?.autoDownloadTranslatedEpub
  });
  return 'started';
}

export function pauseBookTranslation() {
  clearRateLimitResumeTimer();
  if (currentJob?.status === 'translating') {
    pauseWithReason('manual', 'Çeviri kullanıcı tarafından duraklatıldı.');
  }
}

export function resumeBookTranslation(bookId?: string) {
  const targetId = bookId || currentJob?.bookId;
  if (!targetId || deletedBookIds.has(targetId)) return;
  clearRateLimitResumeTimer();
  if (currentJob?.status === 'translating') {
    if (currentJob.bookId !== targetId && !queuedIds.includes(targetId)) {
      queuedIds.push(targetId);
      setJobState((prev) => (prev ? { ...prev, queuedBookIds: [...queuedIds] } : prev));
    }
    return;
  }
  void runTranslationForBook(targetId);
}

export function dismissTranslationBanner() {
  if (currentJob && currentJob.status !== 'translating') {
    clearRateLimitResumeTimer();
    currentJob = null;
    emitJobChange();
  }
}

export function cancelTranslationIfBookMatches(bookId: string) {
  deletedBookIds.add(bookId);
  if (rateLimitResumeBookId === bookId || currentJob?.bookId === bookId) {
    clearRateLimitResumeTimer();
  }
  queuedIds = queuedIds.filter((id) => id !== bookId);
  if (currentJob?.bookId === bookId) {
    if (currentJob.status === 'translating') {
      currentAbortController?.abort();
    }
    currentJob = null;
    emitJobChange();
  } else if (currentJob) {
    setJobState((prev) => (prev ? { ...prev, queuedBookIds: [...queuedIds] } : prev));
  }
}

export async function scanAndQueueBrokenTranslations(bookId: string): Promise<{
  scannedCount: number;
  faultyCount: number;
  outcome?: 'started' | 'queued' | 'already_running';
}> {
  const [book, chapters] = await Promise.all([
    FenrirDB.getBook(bookId),
    FenrirDB.getAllBookChapters(bookId)
  ]);

  const faultyEntries: Array<{
    index: number;
    reason: string;
    repairAttempts: number;
    originalWordCount?: number;
  }> = [];
  let scannedCount = 0;

  for (const ch of chapters) {
    if (ch.translationStatus !== 'translated' && ch.translationStatus !== 'faulty') {
      continue;
    }
    scannedCount++;
    const report = evaluateTranslationQuality({
      translatedHtmlOrText: ch.content,
      originalWordCount: ch.originalWordCount
    });
    if (ch.translationStatus === 'faulty' || !report.isHealthy) {
      faultyEntries.push({
        index: ch.index,
        reason:
          report.reasonText ||
          ch.translationIssueReason ||
          'Eksik veya İngilizce kalmış çeviri tespit edildi.',
        repairAttempts: 0,
        originalWordCount: ch.originalWordCount
      });
    }
  }

  if (faultyEntries.length > 0) {
    await FenrirDB.markChaptersTranslationFaulty(bookId, faultyEntries);
    emitTranslated({ bookId, metadataUpdated: true });
    const outcome = startBookTranslation(bookId, book?.translationStyle);
    return {
      scannedCount,
      faultyCount: faultyEntries.length,
      outcome
    };
  }

  return {
    scannedCount,
    faultyCount: 0
  };
}
