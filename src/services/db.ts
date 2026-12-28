import type {
  Book,
  BookHighlight,
  BookMissingDownloadSummary,
  BookProgressHistoryRecord,
  BookStorageBreakdown,
  BookTermRule,
  BookTranslationState,
  ChapterBodyRecord,
  ChapterContent,
  ChapterMeta,
  ChapterOriginalRecord,
  ChapterTranslationStatus,
  DownloadJobRecord,
  EmbeddedImageAsset,
  HighlightColor,
  ImageRecord,
  ProgressHistoryEntry,
  ReadingProgressRecord,
  ReadingShelfStatus,
  StorageOverview,
  TranslationStyleId
} from '../types';
import type { FileSystemDirectoryHandleLike } from '../utils/folderBackup';
import { extractChapterNumberFromTitle } from '../utils/chapterEditorUtils';
import { generateAutoCoverDataUrl } from './coverGenerator';
import { DEFAULT_TRANSLATION_STYLE, isValidTranslationStyle } from './translationStyles';

const DB_NAME = 'FenrirReaderDB';
const DB_VERSION = 5;

const PROGRESS_MIRROR_PREFIX = 'oblivion_progress_';
const PROGRESS_HISTORY_MIRROR_PREFIX = 'oblivion_progress_history_';
const MAX_PROGRESS_HISTORY = 5;

const inMemoryProgressCache = new Map<string, ReadingProgressRecord>();
const inMemoryHistoryCache = new Map<string, ProgressHistoryEntry[]>();
const progressChangeListeners = new Set<(bookId: string, progress: ReadingProgressRecord | null) => void>();

export function subscribeReadingProgressChanges(
  listener: (bookId: string, progress: ReadingProgressRecord | null) => void
): () => void {
  progressChangeListeners.add(listener);
  return () => {
    progressChangeListeners.delete(listener);
  };
}

function notifyReadingProgressChanged(
  bookId: string,
  progress: ReadingProgressRecord | null
): void {
  progressChangeListeners.forEach((fn) => {
    try {
      fn(bookId, progress);
    } catch {
      // Ignore listener error
    }
  });
}

function clampScrollPercent(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Number(Math.max(0, Math.min(1, num)).toFixed(4));
}

function normalizeNonNegInt(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.floor(num);
}

function normalizeReadingProgressRecord(
  raw: Partial<ReadingProgressRecord> & { bookId: string }
): ReadingProgressRecord {
  const chapterIndex = normalizeNonNegInt(raw.chapterIndex);
  return {
    bookId: raw.bookId,
    chapterIndex,
    chapterId:
      typeof raw.chapterId === 'string' && raw.chapterId.trim()
        ? raw.chapterId.trim()
        : `${raw.bookId}_${chapterIndex}`,
    paragraphIndex: normalizeNonNegInt(raw.paragraphIndex),
    scrollPercent: clampScrollPercent(raw.scrollPercent),
    chapterTitle:
      typeof raw.chapterTitle === 'string' && raw.chapterTitle.trim()
        ? raw.chapterTitle.trim()
        : `Bölüm ${chapterIndex + 1}`,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
        ? raw.updatedAt
        : Date.now()
  };
}

function normalizeProgressHistoryEntries(
  rawList: unknown,
  bookId: string
): ProgressHistoryEntry[] {
  if (!Array.isArray(rawList)) return [];
  const normalized: ProgressHistoryEntry[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<ProgressHistoryEntry>;
    const chapterIndex = normalizeNonNegInt(raw.chapterIndex);
    const paragraphIndex = normalizeNonNegInt(raw.paragraphIndex);
    const scrollPercent = clampScrollPercent(raw.scrollPercent);
    const updatedAt =
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
        ? raw.updatedAt
        : Date.now();
    const bookPercent =
      typeof raw.bookPercent === 'number' && Number.isFinite(raw.bookPercent)
        ? Math.max(0, Math.min(100, Math.round(raw.bookPercent)))
        : 0;
    normalized.push({
      id:
        typeof raw.id === 'string' && raw.id.trim()
          ? raw.id.trim()
          : `${bookId}_${chapterIndex}_${paragraphIndex}_${updatedAt}`,
      bookId,
      chapterIndex,
      chapterId:
        typeof raw.chapterId === 'string' && raw.chapterId.trim()
          ? raw.chapterId.trim()
          : `${bookId}_${chapterIndex}`,
      chapterTitle:
        typeof raw.chapterTitle === 'string' && raw.chapterTitle.trim()
          ? raw.chapterTitle.trim()
          : `Bölüm ${chapterIndex + 1}`,
      paragraphIndex,
      scrollPercent,
      bookPercent,
      updatedAt
    });
  }
  normalized.sort((a, b) => b.updatedAt - a.updatedAt);
  return dedupeHistoryEntries(normalized).slice(0, MAX_PROGRESS_HISTORY);
}

function isSameHistoryCheckpoint(a: ProgressHistoryEntry, b: ProgressHistoryEntry): boolean {
  if (a.chapterIndex !== b.chapterIndex) return false;
  const pDiff = Math.abs(a.paragraphIndex - b.paragraphIndex);
  const sDiff = Math.abs(a.scrollPercent - b.scrollPercent);
  return pDiff < 5 && sDiff < 0.08;
}

function dedupeHistoryEntries(sortedNewestFirst: ProgressHistoryEntry[]): ProgressHistoryEntry[] {
  const result: ProgressHistoryEntry[] = [];
  for (const candidate of sortedNewestFirst) {
    if (result.some((kept) => isSameHistoryCheckpoint(kept, candidate))) {
      continue;
    }
    result.push(candidate);
    if (result.length >= MAX_PROGRESS_HISTORY) break;
  }
  return result;
}

function mergeProgressIntoHistory(
  existingEntries: ProgressHistoryEntry[],
  record: ReadingProgressRecord,
  totalChapters: number
): ProgressHistoryEntry[] {
  const safeTotal = Math.max(1, totalChapters || 1);
  const bookPercent = Math.min(
    100,
    Math.max(0, Math.round(((record.chapterIndex + record.scrollPercent) / safeTotal) * 100))
  );
  const nextEntry: ProgressHistoryEntry = {
    id: `${record.bookId}_${record.chapterIndex}_${record.paragraphIndex}_${record.updatedAt}`,
    bookId: record.bookId,
    chapterIndex: record.chapterIndex,
    chapterId: record.chapterId,
    chapterTitle: record.chapterTitle,
    paragraphIndex: record.paragraphIndex,
    scrollPercent: record.scrollPercent,
    bookPercent,
    updatedAt: record.updatedAt
  };

  const filtered = existingEntries
    .filter((entry) => !isSameHistoryCheckpoint(entry, nextEntry))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  return [nextEntry, ...filtered].slice(0, MAX_PROGRESS_HISTORY);
}

export function readReadingProgressMirror(bookId: string): ReadingProgressRecord | null {
  if (!bookId || typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${PROGRESS_MIRROR_PREFIX}${bookId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReadingProgressRecord>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeReadingProgressRecord({ ...parsed, bookId });
  } catch {
    return null;
  }
}

function writeReadingProgressMirror(record: ReadingProgressRecord): void {
  inMemoryProgressCache.set(record.bookId, record);
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(`${PROGRESS_MIRROR_PREFIX}${record.bookId}`, JSON.stringify(record));
  } catch {
    // Ignore storage quota errors
  }
}

function readProgressHistoryMirror(bookId: string): ProgressHistoryEntry[] {
  if (!bookId || typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(`${PROGRESS_HISTORY_MIRROR_PREFIX}${bookId}`);
    if (!raw) return inMemoryHistoryCache.get(bookId) || [];
    const parsed = JSON.parse(raw) as unknown;
    return normalizeProgressHistoryEntries(parsed, bookId);
  } catch {
    return inMemoryHistoryCache.get(bookId) || [];
  }
}

function writeProgressHistoryMirror(bookId: string, entries: ProgressHistoryEntry[]): void {
  const normalized = normalizeProgressHistoryEntries(entries, bookId);
  inMemoryHistoryCache.set(bookId, normalized);
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      `${PROGRESS_HISTORY_MIRROR_PREFIX}${bookId}`,
      JSON.stringify(normalized)
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clearReadingProgressMirrors(bookId: string): void {
  inMemoryProgressCache.delete(bookId);
  inMemoryHistoryCache.delete(bookId);
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(`${PROGRESS_MIRROR_PREFIX}${bookId}`);
    localStorage.removeItem(`${PROGRESS_HISTORY_MIRROR_PREFIX}${bookId}`);
    localStorage.removeItem(`oblivion_tts_progress_${bookId}`);
  } catch {
    // Ignore storage errors
  }
}

export function isZeroOverwriteAttempt(
  existing: Pick<ReadingProgressRecord, 'chapterIndex'> | null | undefined,
  nextChapterIndex: number,
  nextScrollPercent: number
): boolean {
  if (!existing || existing.chapterIndex <= 0) return false;
  const safeChapter = normalizeNonNegInt(nextChapterIndex);
  const safeScroll = clampScrollPercent(nextScrollPercent);
  return safeChapter === 0 && safeScroll <= 0.0001;
}

function pickAuthoritativeProgress(
  idbRecord: ReadingProgressRecord | null | undefined,
  mirrorRecord: ReadingProgressRecord | null | undefined
): {
  progress: ReadingProgressRecord | null;
  needsIdbHeal: boolean;
  needsMirrorSync: boolean;
} {
  if (mirrorRecord && !idbRecord) {
    return { progress: mirrorRecord, needsIdbHeal: true, needsMirrorSync: false };
  }
  if (idbRecord && !mirrorRecord) {
    return { progress: idbRecord, needsIdbHeal: false, needsMirrorSync: true };
  }
  if (!idbRecord && !mirrorRecord) {
    return { progress: null, needsIdbHeal: false, needsMirrorSync: false };
  }
  if (!idbRecord || !mirrorRecord) {
    return { progress: idbRecord || mirrorRecord || null, needsIdbHeal: false, needsMirrorSync: false };
  }

  // If IDB accidentally regressed to chapter 0 / scroll 0 while mirror holds > chapter 1 progress
  if (
    mirrorRecord.chapterIndex > 0 &&
    idbRecord.chapterIndex === 0 &&
    idbRecord.scrollPercent <= 0.0001 &&
    mirrorRecord.updatedAt >= idbRecord.updatedAt - 5000
  ) {
    return { progress: mirrorRecord, needsIdbHeal: true, needsMirrorSync: false };
  }

  // Symmetric guard: if mirror accidentally regressed to chapter 0 / scroll 0 while IDB holds > chapter 1 progress
  if (
    idbRecord.chapterIndex > 0 &&
    mirrorRecord.chapterIndex === 0 &&
    mirrorRecord.scrollPercent <= 0.0001 &&
    idbRecord.updatedAt >= mirrorRecord.updatedAt - 5000
  ) {
    return { progress: idbRecord, needsIdbHeal: false, needsMirrorSync: true };
  }

  if (mirrorRecord.updatedAt > idbRecord.updatedAt) {
    return { progress: mirrorRecord, needsIdbHeal: true, needsMirrorSync: false };
  }
  if (idbRecord.updatedAt > mirrorRecord.updatedAt) {
    return { progress: idbRecord, needsIdbHeal: false, needsMirrorSync: true };
  }
  return { progress: idbRecord, needsIdbHeal: false, needsMirrorSync: false };
}

function hydrateBookWithProgress(
  book: Book,
  progress: ReadingProgressRecord | null | undefined
): Book {
  const normalized = normalizeBook(book);
  if (!progress) return normalized;
  const maxIdx = Math.max(0, (normalized.totalChapters || 1) - 1);
  const safeIdx = Math.max(0, Math.min(maxIdx, progress.chapterIndex));
  const nextReadTime = Math.max(normalized.lastReadTime || 0, progress.updatedAt || 0);
  const nextReadAt = Math.max(
    normalized.lastReadAt || normalized.lastReadTime || 0,
    progress.updatedAt || 0
  );
  return {
    ...normalized,
    currentChapterIndex: safeIdx,
    scrollProgress: progress.scrollPercent,
    lastParagraphIndex: progress.paragraphIndex,
    lastReadTime: nextReadTime || normalized.lastReadTime,
    lastReadAt: nextReadAt || normalized.lastReadAt
  };
}

let dbInstance: IDBDatabase | null = null;
let dbOpenPromise: Promise<IDBDatabase> | null = null;

function countWordsFromHtml(html: string): number {
  if (!html) return 0;
  const plain = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return 0;
  return plain.split(' ').length;
}

function getUtf8ByteLength(text: string): number {
  if (!text) return 0;
  let bytes = 0;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

const coverChangeListeners = new Set<(bookId: string) => void>();

export function subscribeBookCoverChanges(listener: (bookId: string) => void): () => void {
  coverChangeListeners.add(listener);
  return () => {
    coverChangeListeners.delete(listener);
  };
}

function notifyBookCoverChanged(bookId: string): void {
  coverChangeListeners.forEach((fn) => {
    try {
      fn(bookId);
    } catch {
      // Ignore listener error
    }
  });
}

const bookActivityListeners = new Set<(bookId: string, lastActivityAt: number) => void>();
const lastActivityTouchMap = new Map<string, number>();

export function subscribeBookActivityChanges(
  listener: (bookId: string, lastActivityAt: number) => void
): () => void {
  bookActivityListeners.add(listener);
  return () => {
    bookActivityListeners.delete(listener);
  };
}

function notifyBookActivityChanged(bookId: string, lastActivityAt: number): void {
  bookActivityListeners.forEach((fn) => {
    try {
      fn(bookId, lastActivityAt);
    } catch {
      // Ignore listener error
    }
  });
}

export function touchBookActivity(
  bookId: string | null | undefined,
  options?: { throttleMs?: number }
): void {
  if (!bookId) return;
  const throttleMs = typeof options?.throttleMs === 'number' ? Math.max(0, options.throttleMs) : 0;
  const now = Date.now();
  const prevTouchedAt = lastActivityTouchMap.get(bookId) || 0;
  if (throttleMs > 0 && now - prevTouchedAt < throttleMs) {
    return;
  }
  lastActivityTouchMap.set(bookId, now);
  void updateBookPartial(bookId, { lastActivityAt: now }).catch(() => {});
}

async function blobToArrayBufferSafe(blob: Blob | null | undefined): Promise<ArrayBuffer | null> {
  if (!blob || !(blob instanceof Blob) || blob.size <= 0) return null;
  try {
    if (typeof blob.arrayBuffer === 'function') {
      const buf = await blob.arrayBuffer();
      return buf && buf.byteLength > 0 ? buf : null;
    }
  } catch {
    return null;
  }
  if (typeof FileReader !== 'undefined') {
    try {
      return await new Promise<ArrayBuffer | null>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          resolve(reader.result instanceof ArrayBuffer && reader.result.byteLength > 0 ? reader.result : null);
        };
        reader.onerror = () => resolve(null);
        reader.readAsArrayBuffer(blob);
      });
    } catch {
      return null;
    }
  }
  return null;
}

export function dataUrlToBlob(
  dataUrl: string
): { blob: Blob; bytes: ArrayBuffer; mimeType: string } | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return null;
  const meta = dataUrl.slice(5, commaIdx);
  const dataPart = dataUrl.slice(commaIdx + 1);
  const rawMime = (meta.split(';')[0] || 'image/jpeg').toLowerCase().trim();
  const mimeType = rawMime === 'image/x-png'
    ? 'image/png'
    : rawMime === 'image/pjpeg'
    ? 'image/jpeg'
    : rawMime || 'image/jpeg';
  const isBase64 = meta.toLowerCase().includes(';base64');

  try {
    if (isBase64) {
      const cleanedBase64 = dataPart.replace(/\s+/g, '');
      const binary = atob(cleanedBase64);
      const len = binary.length;
      if (len === 0) return null;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const buffer = bytes.buffer;
      return { blob: new Blob([buffer], { type: mimeType }), bytes: buffer, mimeType };
    }
    const decoded = decodeURIComponent(dataPart);
    const bytes = new TextEncoder().encode(decoded);
    if (bytes.byteLength === 0) return null;
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return { blob: new Blob([buffer], { type: mimeType }), bytes: buffer, mimeType };
  } catch {
    return null;
  }
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('Görsel okunamadı.'));
        }
      };
      reader.onerror = () => reject(reader.error || new Error('Görsel okunamadı.'));
      reader.readAsDataURL(blob);
    });
  }
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:${blob.type || 'image/jpeg'};base64,${btoa(binary)}`;
}

function extractEmbeddedImagesFromHtml(
  bookId: string,
  html: string,
  startingSeq = 0
): { html: string; images: EmbeddedImageAsset[] } {
  if (!html || !html.includes('data:image/')) {
    return { html, images: [] };
  }

  const images: EmbeddedImageAsset[] = [];
  const dataUrlToId = new Map<string, string>();
  let seq = startingSeq;

  const updatedHtml = html.replace(
    /(\b(?:src|href|xlink:href)\s*=\s*)(["'])(data:image\/[^"']+)\2/gi,
    (_full, prefix: string, quote: string, dataUrl: string) => {
      let imgId = dataUrlToId.get(dataUrl);
      if (!imgId) {
        const converted = dataUrlToBlob(dataUrl);
        if (!converted) return `${prefix}${quote}${dataUrl}${quote}`;
        imgId = `${bookId}_img_${Date.now().toString(36)}_${seq++}`;
        dataUrlToId.set(dataUrl, imgId);
        images.push({
          id: imgId,
          blob: converted.blob,
          bytes: converted.bytes,
          mimeType: converted.mimeType
        });
      }
      return `${prefix}${quote}oblivion-img://${imgId}${quote}`;
    }
  );

  return { html: updatedHtml, images };
}

function normalizeRating(value: unknown): number {
  const num = Number(value);
  if (Number.isNaN(num)) return 0;
  return Math.max(0, Math.min(5, num));
}

function normalizeReadChapters(value: unknown, totalChapters?: number): number[] {
  if (!Array.isArray(value)) return [];
  const max = typeof totalChapters === 'number' && totalChapters > 0 ? totalChapters : Infinity;
  const set = new Set<number>();
  for (const item of value) {
    const idx = Number(item);
    if (Number.isInteger(idx) && idx >= 0 && idx < max) {
      set.add(idx);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

function normalizeTermDictionary(value: unknown): BookTermRule[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is BookTermRule =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof (item as BookTermRule).find === 'string' &&
            (item as BookTermRule).find.length > 0 &&
            typeof (item as BookTermRule).replaceWith === 'string'
        )
    )
    .map((item, idx) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `term_${idx}_${Date.now()}`,
      find: item.find,
      replaceWith: item.replaceWith,
      caseSensitive: Boolean(item.caseSensitive),
      wholeWord: item.wholeWord !== false,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : undefined
    }));
}

const VALID_HIGHLIGHT_COLORS = new Set<HighlightColor>([
  'purple',
  'amber',
  'crimson',
  'emerald'
]);

function normalizeHighlights(value: unknown, totalChapters?: number): BookHighlight[] {
  if (!Array.isArray(value)) return [];
  const maxChapter = typeof totalChapters === 'number' && totalChapters > 0 ? totalChapters : Infinity;
  const seen = new Map<string, BookHighlight>();

  for (let i = 0; i < value.length; i++) {
    const item = value[i] as Partial<BookHighlight> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const chapterIndex = Number(item.chapterIndex);
    const paragraphIndex = Number(item.paragraphIndex);
    if (
      !Number.isInteger(chapterIndex) ||
      chapterIndex < 0 ||
      chapterIndex >= maxChapter ||
      !Number.isInteger(paragraphIndex) ||
      paragraphIndex < 0
    ) {
      continue;
    }

    const color: HighlightColor = VALID_HIGHLIGHT_COLORS.has(item.color as HighlightColor)
      ? (item.color as HighlightColor)
      : 'purple';
    const key = `${chapterIndex}:${paragraphIndex}`;
    const excerpt = typeof item.excerpt === 'string' ? item.excerpt.trim().slice(0, 320) : '';
    if (!excerpt) continue;

    seen.set(key, {
      id: typeof item.id === 'string' && item.id ? item.id : `hl_${chapterIndex}_${paragraphIndex}`,
      chapterIndex,
      chapterTitle:
        typeof item.chapterTitle === 'string' && item.chapterTitle.trim()
          ? item.chapterTitle.trim()
          : `Bölüm ${chapterIndex + 1}`,
      paragraphIndex,
      excerpt,
      color,
      note: typeof item.note === 'string' && item.note.trim() ? item.note.trim().slice(0, 240) : undefined,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now()
    });
  }

  return Array.from(seen.values()).sort((a, b) => {
    if (a.chapterIndex !== b.chapterIndex) return a.chapterIndex - b.chapterIndex;
    return a.paragraphIndex - b.paragraphIndex;
  });
}

const VALID_SHELF_STATUSES = new Set<ReadingShelfStatus>([
  'reading',
  'awaiting_update',
  'completed'
]);

function normalizeShelfStatus(
  value: unknown,
  readChapters: number[],
  totalChapters?: number
): ReadingShelfStatus {
  if (VALID_SHELF_STATUSES.has(value as ReadingShelfStatus)) {
    return value as ReadingShelfStatus;
  }
  if (
    typeof totalChapters === 'number' &&
    totalChapters > 0 &&
    readChapters.length >= totalChapters
  ) {
    return 'completed';
  }
  return 'reading';
}

function normalizeTranslationState(value: unknown): BookTranslationState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<BookTranslationState>;
  const validStatus =
    raw.status === 'idle' ||
    raw.status === 'translating' ||
    raw.status === 'paused' ||
    raw.status === 'completed'
      ? raw.status
      : 'idle';
  return {
    status: validStatus,
    pauseReason:
      raw.pauseReason === 'manual' ||
      raw.pauseReason === 'offline' ||
      raw.pauseReason === 'rate_limit' ||
      raw.pauseReason === 'error'
        ? raw.pauseReason
        : undefined,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : undefined,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined
  };
}

function normalizeBook(book: Book): Book {
  let normalizedSourceUrl =
    typeof book.sourceUrl === 'string' && book.sourceUrl.trim()
      ? book.sourceUrl.trim()
      : null;

  if (book.sourceUrl === undefined && typeof book.notes === 'string') {
    const legacyMatch = book.notes.match(/^Kaynak:\s*(https?:\/\/\S+)/i);
    if (legacyMatch?.[1]) {
      normalizedSourceUrl = legacyMatch[1].trim();
    }
  }

  const normalizedLastChapterUrl =
    typeof book.lastScrapedChapterUrl === 'string' && book.lastScrapedChapterUrl.trim()
      ? book.lastScrapedChapterUrl.trim()
      : null;

  const normalizedRead = normalizeReadChapters(book.readChapters, book.totalChapters);

  const rawExternalCover =
    typeof book.cover === 'string' && !book.cover.startsWith('data:')
      ? book.cover
      : typeof book.coverImage === 'string' && !book.coverImage.startsWith('data:')
      ? book.coverImage
      : null;

  const normalized: Book = {
    ...book,
    cover: rawExternalCover,
    coverImageId: typeof book.coverImageId === 'string' && book.coverImageId ? book.coverImageId : null,
    rating: normalizeRating(book.rating),
    notes: typeof book.notes === 'string' ? book.notes : '',
    readChapters: normalizedRead,
    sourceUrl: normalizedSourceUrl,
    lastScrapedChapterUrl: normalizedLastChapterUrl,
    pendingNewCount:
      typeof book.pendingNewCount === 'number' && book.pendingNewCount > 0
        ? Math.floor(book.pendingNewCount)
        : 0,
    lastUpdateCheckAt:
      typeof book.lastUpdateCheckAt === 'number' ? book.lastUpdateCheckAt : undefined,
    autoTranslateNewChapters: Boolean(book.autoTranslateNewChapters),
    autoDownloadTranslatedEpub: Boolean(book.autoDownloadTranslatedEpub),
    termDictionary: normalizeTermDictionary(book.termDictionary),
    highlights: normalizeHighlights(book.highlights, book.totalChapters),
    shelfStatus: normalizeShelfStatus(book.shelfStatus, normalizedRead, book.totalChapters),
    lastReadAt: typeof book.lastReadAt === 'number' ? book.lastReadAt : book.lastReadTime,
    addedAt:
      typeof book.addedAt === 'number' && Number.isFinite(book.addedAt)
        ? book.addedAt
        : typeof book.createdAt === 'number' && Number.isFinite(book.createdAt)
        ? book.createdAt
        : undefined,
    lastActivityAt:
      typeof book.lastActivityAt === 'number' && Number.isFinite(book.lastActivityAt)
        ? book.lastActivityAt
        : undefined,
    metadataTranslated: Boolean(book.metadataTranslated),
    translationStyle: isValidTranslationStyle(book.translationStyle)
      ? book.translationStyle
      : DEFAULT_TRANSLATION_STYLE,
    translationState: normalizeTranslationState(book.translationState),
    ...(book.isHidden ? { isHidden: true } : {})
  };

  if (!book.isHidden) {
    delete normalized.isHidden;
  }
  delete normalized.coverImage;
  return normalized;
}

function normalizeChapterMetaRecord(raw: Partial<ChapterMeta> & { id?: string; bookId?: string }): ChapterMeta {
  const status: ChapterTranslationStatus =
    raw.status === 'translated' || raw.translationStatus === 'translated' || raw.isTranslated
      ? 'translated'
      : raw.status === 'faulty' || raw.translationStatus === 'faulty'
      ? 'faulty'
      : 'pending';

  return {
    id: raw.id,
    bookId: raw.bookId,
    index: typeof raw.index === 'number' ? raw.index : 0,
    title: typeof raw.title === 'string' && raw.title ? raw.title : `Bölüm ${(raw.index ?? 0) + 1}`,
    sourceUrl:
      typeof raw.sourceUrl === 'string' && raw.sourceUrl.trim()
        ? raw.sourceUrl.trim()
        : undefined,
    sourceOrder:
      typeof raw.sourceOrder === 'number' && Number.isFinite(raw.sourceOrder)
        ? raw.sourceOrder
        : undefined,
    status,
    translationStatus: status,
    wordCount: typeof raw.wordCount === 'number' ? raw.wordCount : 0,
    isTranslated: status === 'translated',
    hasOriginal: Boolean(raw.hasOriginal),
    translatedAt: typeof raw.translatedAt === 'number' ? raw.translatedAt : undefined,
    translationRepairAttempts:
      typeof raw.translationRepairAttempts === 'number' ? raw.translationRepairAttempts : 0,
    translationIssueReason:
      typeof raw.translationIssueReason === 'string' ? raw.translationIssueReason : undefined,
    originalWordCount:
      typeof raw.originalWordCount === 'number' ? raw.originalWordCount : undefined
  };
}

function openDB(): Promise<IDBDatabase> {
  if (dbInstance) return Promise.resolve(dbInstance);
  if (dbOpenPromise) return dbOpenPromise;

  dbOpenPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      dbOpenPromise = null;
      reject(new Error('Bu tarayıcı IndexedDB desteklemiyor.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let settled = false;
    let blockedTimer: ReturnType<typeof setTimeout> | null = null;

    const clearBlockedTimer = () => {
      if (blockedTimer !== null) {
        clearTimeout(blockedTimer);
        blockedTimer = null;
      }
    };

    request.onblocked = () => {
      if (settled || blockedTimer !== null) return;
      blockedTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        blockedTimer = null;
        dbOpenPromise = null;
        reject(
          new Error(
            'Veritabanı başka bir sekme tarafından kilitli. Lütfen diğer OBLIVION sekmelerini kapatıp tekrar deneyin.'
          )
        );
      }, 7000);
    };

    request.onupgradeneeded = (event) => {
      clearBlockedTimer();
      const req = event.target as IDBOpenDBRequest;
      const db = req.result;
      const tx = req.transaction;

      if (!db.objectStoreNames.contains('books')) {
        const bookStore = db.createObjectStore('books', { keyPath: 'id' });
        bookStore.createIndex('createdAt', 'createdAt', { unique: false });
        bookStore.createIndex('lastReadTime', 'lastReadTime', { unique: false });
      }

      if (!db.objectStoreNames.contains('chapterMeta')) {
        const metaStore = db.createObjectStore('chapterMeta', { keyPath: 'id' });
        metaStore.createIndex('bookId', 'bookId', { unique: false });
        metaStore.createIndex('book_index', ['bookId', 'index'], { unique: true });
      }

      if (!db.objectStoreNames.contains('chapterBodies')) {
        const bodyStore = db.createObjectStore('chapterBodies', { keyPath: 'id' });
        bodyStore.createIndex('bookId', 'bookId', { unique: false });
      }

      if (!db.objectStoreNames.contains('chapterOriginals')) {
        const origStore = db.createObjectStore('chapterOriginals', { keyPath: 'id' });
        origStore.createIndex('bookId', 'bookId', { unique: false });
      }

      if (!db.objectStoreNames.contains('images')) {
        const imgStore = db.createObjectStore('images', { keyPath: 'id' });
        imgStore.createIndex('bookId', 'bookId', { unique: false });
      }

      if (!db.objectStoreNames.contains('backupTargets')) {
        db.createObjectStore('backupTargets', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('jobs')) {
        const jobsStore = db.createObjectStore('jobs', { keyPath: 'id' });
        jobsStore.createIndex('bookId', 'bookId', { unique: false });
        jobsStore.createIndex('host', 'host', { unique: false });
        jobsStore.createIndex('status', 'status', { unique: false });
        jobsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }

      if (!db.objectStoreNames.contains('readingProgress')) {
        db.createObjectStore('readingProgress', { keyPath: 'bookId' });
      }

      if (!db.objectStoreNames.contains('progressHistory')) {
        db.createObjectStore('progressHistory', { keyPath: 'bookId' });
      }

      const runProgressMigrationToV5 = () => {
        if (!tx) return;
        const bookStore = tx.objectStore('books');
        const progressStore = tx.objectStore('readingProgress');
        const historyStore = tx.objectStore('progressHistory');
        const migrateReq = bookStore.openCursor();
        migrateReq.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const b = cursor.value as Book;
          if (b && b.id) {
            const mirror = readReadingProgressMirror(b.id);
            const hasBookProgress =
              (b.currentChapterIndex || 0) > 0 ||
              (b.scrollProgress || 0) > 0 ||
              (b.lastParagraphIndex || 0) > 0;
            const migratedRecord =
              mirror ||
              (hasBookProgress
                ? normalizeReadingProgressRecord({
                    bookId: b.id,
                    chapterIndex: b.currentChapterIndex || 0,
                    chapterId: `${b.id}_${Math.max(0, b.currentChapterIndex || 0)}`,
                    paragraphIndex: b.lastParagraphIndex || 0,
                    scrollPercent: b.scrollProgress || 0,
                    chapterTitle: `Bölüm ${(b.currentChapterIndex || 0) + 1}`,
                    updatedAt: b.lastReadAt || b.lastReadTime || b.createdAt || Date.now()
                  })
                : null);

            if (migratedRecord) {
              const checkReq = progressStore.get(b.id);
              checkReq.onsuccess = () => {
                if (!checkReq.result) {
                  progressStore.put(migratedRecord);
                }
              };
              if (!mirror) {
                writeReadingProgressMirror(migratedRecord);
              }
              const initialHist = mergeProgressIntoHistory(
                readProgressHistoryMirror(b.id),
                migratedRecord,
                b.totalChapters || 1
              );
              const histCheckReq = historyStore.get(b.id);
              histCheckReq.onsuccess = () => {
                if (!histCheckReq.result) {
                  historyStore.put({
                    bookId: b.id,
                    entries: initialHist,
                    updatedAt: migratedRecord.updatedAt
                  } satisfies BookProgressHistoryRecord);
                }
              };
            }
          }
          cursor.continue();
        };
      };

      if (tx && event.oldVersion > 0 && event.oldVersion < 2) {
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const imgStore = tx.objectStore('images');

        // 1. Deduplicate Book covers (cover / coverImage Base64 -> Blob in images store),
        // then sequentially run the v5 readingProgress migration after this cursor finishes.
        const bookCursorReq = bookStore.openCursor();
        bookCursorReq.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) {
            runProgressMigrationToV5();
            return;
          }

          const rawBook = cursor.value as Book & { coverImage?: string | null };
          const rawCover = rawBook.coverImage || rawBook.cover || null;
          const nextBook: Record<string, unknown> = { ...rawBook };
          delete nextBook.coverImage;

          if (typeof rawCover === 'string' && rawCover.startsWith('data:')) {
            const converted = dataUrlToBlob(rawCover);
            if (converted) {
              const coverId = `cover_${rawBook.id}`;
              imgStore.put({
                id: coverId,
                bookId: rawBook.id,
                kind: 'cover',
                blob: converted.blob,
                mimeType: converted.mimeType,
                createdAt: rawBook.createdAt || Date.now()
              } satisfies ImageRecord);
              nextBook.coverImageId = coverId;
              nextBook.cover = null;
            } else {
              nextBook.coverImageId = null;
              nextBook.cover = null;
            }
          } else if (
            typeof rawCover === 'string' &&
            (rawCover.startsWith('http://') || rawCover.startsWith('https://'))
          ) {
            nextBook.cover = rawCover;
            nextBook.coverImageId = rawBook.coverImageId || null;
          } else {
            nextBook.cover = null;
            nextBook.coverImageId = rawBook.coverImageId || null;
          }

          cursor.update(nextBook);
          cursor.continue();
        };

        // 2. Split legacy chapters -> chapterMeta + chapterBodies (+ extract inline data:image/)
        if (db.objectStoreNames.contains('chapters')) {
          const oldChapterStore = tx.objectStore('chapters');
          const chCursorReq = oldChapterStore.openCursor();
          let migratedImgSeq = 0;

          chCursorReq.onsuccess = (ev) => {
            const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
            if (cursor) {
              const old = cursor.value as ChapterContent & { status?: ChapterTranslationStatus };
              const chId = old.id || `${old.bookId}_${old.index}`;
              const rawHtml = typeof old.content === 'string' ? old.content : '';
              const extracted = extractEmbeddedImagesFromHtml(old.bookId, rawHtml, migratedImgSeq);
              migratedImgSeq += extracted.images.length;

              for (const asset of extracted.images) {
                imgStore.put({
                  id: asset.id,
                  bookId: old.bookId,
                  kind: 'epub_image',
                  blob: asset.blob,
                  mimeType: asset.mimeType,
                  createdAt: Date.now()
                } satisfies ImageRecord);
              }

              const status: ChapterTranslationStatus =
                old.translationStatus === 'translated' || old.status === 'translated'
                  ? 'translated'
                  : old.translationStatus === 'faulty' || old.status === 'faulty'
                  ? 'faulty'
                  : 'pending';

              metaStore.put({
                id: chId,
                bookId: old.bookId,
                index: old.index,
                title: old.title || `Bölüm ${old.index + 1}`,
                status,
                translationStatus: status,
                wordCount: countWordsFromHtml(extracted.html),
                isTranslated: status === 'translated',
                hasOriginal: false,
                translatedAt: old.translatedAt,
                translationRepairAttempts:
                  typeof old.translationRepairAttempts === 'number'
                    ? old.translationRepairAttempts
                    : 0,
                translationIssueReason: old.translationIssueReason,
                originalWordCount: old.originalWordCount
              } satisfies ChapterMeta);

              bodyStore.put({
                id: chId,
                bookId: old.bookId,
                content: extracted.html
              } satisfies ChapterBodyRecord);

              cursor.continue();
            } else {
              db.deleteObjectStore('chapters');
            }
          };
        }
      } else if (tx && event.oldVersion >= 2 && event.oldVersion < 5) {
        runProgressMigrationToV5();
      }
    };

    request.onsuccess = (event) => {
      clearBlockedTimer();
      const openedDb = (event.target as IDBOpenDBRequest).result;
      if (settled) {
        try {
          openedDb.close();
        } catch {
          // Ignore close errors after timeout
        }
        return;
      }
      settled = true;
      dbInstance = openedDb;
      dbInstance.onversionchange = () => {
        dbInstance?.close();
        dbInstance = null;
      };
      dbInstance.onclose = () => {
        dbInstance = null;
      };
      dbOpenPromise = null;
      resolve(dbInstance);
    };

    request.onerror = (event) => {
      clearBlockedTimer();
      if (settled) return;
      settled = true;
      dbOpenPromise = null;
      reject((event.target as IDBOpenDBRequest).error);
    };
  });

  return dbOpenPromise;
}

function isRetryableDbConnectionError(err: unknown): boolean {
  if (!err) return false;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    name === 'InvalidStateError' ||
    name === 'TransactionInactiveError' ||
    name === 'AbortError' ||
    name === 'UnknownError' ||
    name === 'TimeoutError' ||
    name === 'ReadOnlyError' ||
    /closing|closed|database connection|backing store|busy|locked|timeout|abort|internal error/i.test(
      msg
    )
  );
}

function isConnectionResetNeeded(err: unknown): boolean {
  if (!err) return false;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    name === 'InvalidStateError' ||
    name === 'UnknownError' ||
    /closing|closed|database connection|backing store/i.test(msg)
  );
}

function waitDbRetryMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined') {
      window.setTimeout(resolve, ms);
    } else {
      setTimeout(resolve, ms);
    }
  });
}

async function runWithDbRetry<T>(
  operation: (db: IDBDatabase) => Promise<T>,
  options?: { maxRetries?: number; baseDelayMs?: number }
): Promise<T> {
  const maxRetries = Math.max(3, options?.maxRetries ?? 3);
  const baseDelayMs = Math.max(40, options?.baseDelayMs ?? 85);
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const db = await openDB();
      return await operation(db);
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !isRetryableDbConnectionError(err)) {
        throw err;
      }
      if (isConnectionResetNeeded(err)) {
        if (dbInstance) {
          try {
            dbInstance.close();
          } catch {
            // Ignore close errors
          }
          dbInstance = null;
        }
        dbOpenPromise = null;
      }
      await waitDbRetryMs(baseDelayMs * (attempt + 1));
    }
  }

  throw lastError;
}

export function __resetDbConnectionForTests(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
  dbOpenPromise = null;
}

async function prepareCoverForStorage(
  book: Book & { coverBase64?: string | null },
  explicitCoverBlob?: Blob | null
): Promise<{
  coverUrl: string | null;
  coverImageId: string | null;
  coverRecord: ImageRecord | null;
}> {
  const now = Date.now();
  if (explicitCoverBlob) {
    const bytes = await blobToArrayBufferSafe(explicitCoverBlob);
    if (bytes) {
      const coverId = `cover_${book.id}`;
      return {
        coverUrl: null,
        coverImageId: coverId,
        coverRecord: {
          id: coverId,
          bookId: book.id,
          kind: 'cover',
          bytes,
          mimeType: explicitCoverBlob.type || 'image/jpeg',
          createdAt: now
        }
      };
    }
  }

  const rawCover = book.coverBase64 ?? book.coverImage ?? book.cover ?? null;
  if (typeof rawCover === 'string' && rawCover.startsWith('data:')) {
    const converted = dataUrlToBlob(rawCover);
    if (converted) {
      const coverId = `cover_${book.id}`;
      return {
        coverUrl: null,
        coverImageId: coverId,
        coverRecord: {
          id: coverId,
          bookId: book.id,
          kind: 'cover',
          bytes: converted.bytes,
          mimeType: converted.mimeType,
          createdAt: now
        }
      };
    }
  }

  if (
    typeof rawCover === 'string' &&
    (rawCover.startsWith('http://') || rawCover.startsWith('https://'))
  ) {
    return {
      coverUrl: rawCover,
      coverImageId: null,
      coverRecord: null
    };
  }

  return {
    coverUrl: null,
    coverImageId: book.coverImageId || null,
    coverRecord: null
  };
}

async function prepareEmbeddedImagesWithBytes(
  assets?: EmbeddedImageAsset[]
): Promise<Array<{ id: string; bytes: ArrayBuffer; mimeType: string }>> {
  if (!Array.isArray(assets) || assets.length === 0) return [];
  const prepared: Array<{ id: string; bytes: ArrayBuffer; mimeType: string }> = [];
  for (const asset of assets) {
    if (!asset?.id) continue;
    const bytes =
      asset.bytes && asset.bytes.byteLength > 0
        ? asset.bytes
        : await blobToArrayBufferSafe(asset.blob);
    if (bytes && bytes.byteLength > 0) {
      prepared.push({
        id: asset.id,
        bytes,
        mimeType: asset.mimeType || asset.blob?.type || 'image/jpeg'
      });
    }
  }
  return prepared;
}

export async function saveBook(
  book: Book,
  chapters: Array<{ index: number; title: string; content: string }>,
  options?: {
    coverBlob?: Blob | null;
    embeddedImages?: EmbeddedImageAsset[];
  }
): Promise<string> {
  if (!book || !book.id) {
    throw new Error('Geçersiz kitap verisi.');
  }
  if (!Array.isArray(chapters) || chapters.length === 0) {
    throw new Error('Kaydedilecek bölüm bulunamadı.');
  }

  const [coverResolved, preparedEmbedded] = await Promise.all([
    prepareCoverForStorage(book, options?.coverBlob),
    prepareEmbeddedImagesWithBytes(options?.embeddedImages)
  ]);

  const now = Date.now();
  const normalizedBook = normalizeBook({
    ...book,
    addedAt: typeof book.addedAt === 'number' ? book.addedAt : book.createdAt || now,
    lastActivityAt:
      typeof book.lastActivityAt === 'number' ? book.lastActivityAt : now,
    cover: coverResolved.coverUrl,
    coverImage: undefined,
    coverImageId: coverResolved.coverImageId
  });

  const savedId = await runWithDbRetry(
    (db) =>
      new Promise<string>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'images'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const imgStore = tx.objectStore('images');

        bookStore.put(normalizedBook);

        if (coverResolved.coverRecord) {
          imgStore.put(coverResolved.coverRecord);
        }

        for (const asset of preparedEmbedded) {
          imgStore.put({
            id: asset.id,
            bookId: normalizedBook.id,
            kind: 'epub_image',
            bytes: asset.bytes,
            mimeType: asset.mimeType,
            createdAt: now
          } satisfies ImageRecord);
        }

        let inlineImgSeq = 0;
        chapters.forEach((ch) => {
          const chId = `${normalizedBook.id}_${ch.index}`;
          const extracted = extractEmbeddedImagesFromHtml(
            normalizedBook.id,
            ch.content || '',
            inlineImgSeq
          );
          inlineImgSeq += extracted.images.length;

          for (const asset of extracted.images) {
            imgStore.put({
              id: asset.id,
              bookId: normalizedBook.id,
              kind: 'epub_image',
              bytes: asset.bytes,
              blob: asset.bytes ? undefined : asset.blob,
              mimeType: asset.mimeType,
              createdAt: now
            } satisfies ImageRecord);
          }

          metaStore.put({
            id: chId,
            bookId: normalizedBook.id,
            index: ch.index,
            title: ch.title || `Bölüm ${ch.index + 1}`,
            status: 'pending',
            translationStatus: 'pending',
            wordCount: countWordsFromHtml(extracted.html),
            isTranslated: false,
            hasOriginal: false,
            translationRepairAttempts: 0
          } satisfies ChapterMeta);

          bodyStore.put({
            id: chId,
            bookId: normalizedBook.id,
            content: extracted.html
          } satisfies ChapterBodyRecord);
        });

        tx.oncomplete = () => resolve(normalizedBook.id);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Veritabanı işlemi iptal edildi.'));
      })
  );

  notifyBookCoverChanged(normalizedBook.id);
  return savedId;
}

function healReadingProgressInIdb(records: ReadingProgressRecord[]): void {
  if (records.length === 0) return;
  void runWithDbRetry(
    (db) =>
      new Promise<void>((resolve) => {
        const tx = db.transaction('readingProgress', 'readwrite');
        const store = tx.objectStore('readingProgress');
        for (const rec of records) {
          store.put(normalizeReadingProgressRecord(rec));
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      })
  ).catch(() => {});
}

export async function getReadingProgress(bookId: string): Promise<ReadingProgressRecord | null> {
  if (!bookId) return null;
  const mirror = readReadingProgressMirror(bookId);

  const idbData = await runWithDbRetry(
    (db) =>
      new Promise<{
        progress: ReadingProgressRecord | null;
        legacyBook: Book | null;
      }>((resolve, reject) => {
        const tx = db.transaction(['readingProgress', 'books'], 'readonly');
        const progReq = tx.objectStore('readingProgress').get(bookId);
        const bookReq = tx.objectStore('books').get(bookId);
        let progRow: ReadingProgressRecord | undefined;
        let bookRow: Book | undefined;

        progReq.onsuccess = () => {
          progRow = progReq.result as ReadingProgressRecord | undefined;
        };
        bookReq.onsuccess = () => {
          bookRow = bookReq.result as Book | undefined;
        };

        tx.oncomplete = () => {
          resolve({
            progress: progRow ? normalizeReadingProgressRecord({ ...progRow, bookId }) : null,
            legacyBook: bookRow || null
          });
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Okuma ilerlemesi okunamadı.'));
      })
  );

  const legacyFallback =
    !idbData.progress &&
    !mirror &&
    idbData.legacyBook &&
    ((idbData.legacyBook.currentChapterIndex || 0) > 0 ||
      (idbData.legacyBook.scrollProgress || 0) > 0 ||
      (idbData.legacyBook.lastParagraphIndex || 0) > 0)
      ? normalizeReadingProgressRecord({
          bookId,
          chapterIndex: idbData.legacyBook.currentChapterIndex || 0,
          chapterId: `${bookId}_${Math.max(0, idbData.legacyBook.currentChapterIndex || 0)}`,
          paragraphIndex: idbData.legacyBook.lastParagraphIndex || 0,
          scrollPercent: idbData.legacyBook.scrollProgress || 0,
          chapterTitle: `Bölüm ${(idbData.legacyBook.currentChapterIndex || 0) + 1}`,
          updatedAt:
            idbData.legacyBook.lastReadAt ||
            idbData.legacyBook.lastReadTime ||
            idbData.legacyBook.createdAt ||
            Date.now()
        })
      : null;

  const picked = pickAuthoritativeProgress(idbData.progress || legacyFallback, mirror);
  if (picked.progress) {
    inMemoryProgressCache.set(bookId, picked.progress);
    if (picked.needsMirrorSync || (!mirror && legacyFallback)) {
      writeReadingProgressMirror(picked.progress);
    }
    if (picked.needsIdbHeal || (!idbData.progress && legacyFallback)) {
      healReadingProgressInIdb([picked.progress]);
    }
  }
  return picked.progress;
}

export async function getAllBooks(): Promise<Book[]> {
  const { rawBooks, progressMap } = await runWithDbRetry(
    (db) =>
      new Promise<{
        rawBooks: Book[];
        progressMap: Map<string, ReadingProgressRecord>;
      }>((resolve, reject) => {
        const tx = db.transaction(['books', 'readingProgress'], 'readonly');
        const booksReq = tx.objectStore('books').getAll();
        const progReq = tx.objectStore('readingProgress').getAll();

        let rawBooksList: Book[] = [];
        let progRows: ReadingProgressRecord[] = [];

        booksReq.onsuccess = () => {
          rawBooksList = (booksReq.result || []) as Book[];
        };
        progReq.onsuccess = () => {
          progRows = (progReq.result || []) as ReadingProgressRecord[];
        };

        tx.oncomplete = () => {
          const map = new Map<string, ReadingProgressRecord>();
          for (const row of progRows) {
            if (row && row.bookId) {
              map.set(row.bookId, normalizeReadingProgressRecord(row));
            }
          }
          resolve({ rawBooks: rawBooksList, progressMap: map });
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Kitap listesi okunamadı.'));
      })
  );

  const toHeal: ReadingProgressRecord[] = [];
  const books = rawBooks.map((raw) => {
    const idbProg = progressMap.get(raw.id) || null;
    const mirror = readReadingProgressMirror(raw.id);
    const legacyFallback =
      !idbProg &&
      !mirror &&
      ((raw.currentChapterIndex || 0) > 0 ||
        (raw.scrollProgress || 0) > 0 ||
        (raw.lastParagraphIndex || 0) > 0)
        ? normalizeReadingProgressRecord({
            bookId: raw.id,
            chapterIndex: raw.currentChapterIndex || 0,
            chapterId: `${raw.id}_${Math.max(0, raw.currentChapterIndex || 0)}`,
            paragraphIndex: raw.lastParagraphIndex || 0,
            scrollPercent: raw.scrollProgress || 0,
            chapterTitle: `Bölüm ${(raw.currentChapterIndex || 0) + 1}`,
            updatedAt: raw.lastReadAt || raw.lastReadTime || raw.createdAt || Date.now()
          })
        : null;

    const picked = pickAuthoritativeProgress(idbProg || legacyFallback, mirror);
    if (picked.progress) {
      inMemoryProgressCache.set(raw.id, picked.progress);
      if (picked.needsMirrorSync || (!mirror && legacyFallback)) {
        writeReadingProgressMirror(picked.progress);
      }
      if (picked.needsIdbHeal || (!idbProg && legacyFallback)) {
        toHeal.push(picked.progress);
      }
    }

    return hydrateBookWithProgress(raw, picked.progress);
  });

  if (toHeal.length > 0) {
    healReadingProgressInIdb(toHeal);
  }

  books.sort(
    (a, b) =>
      (b.lastActivityAt || b.lastReadAt || b.addedAt || 0) -
      (a.lastActivityAt || a.lastReadAt || a.addedAt || 0)
  );
  return books;
}

export async function getBook(bookId: string): Promise<Book | undefined> {
  const { book, progress } = await runWithDbRetry(
    (db) =>
      new Promise<{
        book: Book | undefined;
        progress: ReadingProgressRecord | null;
      }>((resolve, reject) => {
        const tx = db.transaction(['books', 'readingProgress'], 'readonly');
        const bookReq = tx.objectStore('books').get(bookId);
        const progReq = tx.objectStore('readingProgress').get(bookId);

        let bookRow: Book | undefined;
        let progRow: ReadingProgressRecord | undefined;

        bookReq.onsuccess = () => {
          bookRow = bookReq.result as Book | undefined;
        };
        progReq.onsuccess = () => {
          progRow = progReq.result as ReadingProgressRecord | undefined;
        };

        tx.oncomplete = () => {
          resolve({
            book: bookRow,
            progress: progRow ? normalizeReadingProgressRecord({ ...progRow, bookId }) : null
          });
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Kitap bilgisi okunamadı.'));
      })
  );

  if (!book) return undefined;

  const mirror = readReadingProgressMirror(bookId);
  const legacyFallback =
    !progress &&
    !mirror &&
    ((book.currentChapterIndex || 0) > 0 ||
      (book.scrollProgress || 0) > 0 ||
      (book.lastParagraphIndex || 0) > 0)
      ? normalizeReadingProgressRecord({
          bookId,
          chapterIndex: book.currentChapterIndex || 0,
          chapterId: `${bookId}_${Math.max(0, book.currentChapterIndex || 0)}`,
          paragraphIndex: book.lastParagraphIndex || 0,
          scrollPercent: book.scrollProgress || 0,
          chapterTitle: `Bölüm ${(book.currentChapterIndex || 0) + 1}`,
          updatedAt: book.lastReadAt || book.lastReadTime || book.createdAt || Date.now()
        })
      : null;

  const picked = pickAuthoritativeProgress(progress || legacyFallback, mirror);
  if (picked.progress) {
    inMemoryProgressCache.set(bookId, picked.progress);
    if (picked.needsMirrorSync || (!mirror && legacyFallback)) {
      writeReadingProgressMirror(picked.progress);
    }
    if (picked.needsIdbHeal || (!progress && legacyFallback)) {
      healReadingProgressInIdb([picked.progress]);
    }
  }

  return hydrateBookWithProgress(book, picked.progress);
}

export async function getBookChaptersList(bookId: string): Promise<ChapterMeta[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterMeta[]>((resolve, reject) => {
        const tx = db.transaction('chapterMeta', 'readonly');
        const store = tx.objectStore('chapterMeta');
        const index = store.index('bookId');
        const request = index.getAll(IDBKeyRange.only(bookId));

        request.onsuccess = () => {
          const rows = (request.result || []) as ChapterMeta[];
          const chapters = rows.map((row) => normalizeChapterMetaRecord(row));
          chapters.sort((a, b) => a.index - b.index);
          resolve(chapters);
        };
        request.onerror = () => reject(request.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm listesi okunamadı.'));
      })
  );
}

export async function getChapterMeta(
  bookId: string,
  index: number
): Promise<ChapterMeta | undefined> {
  const id = `${bookId}_${index}`;
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterMeta | undefined>((resolve, reject) => {
        const tx = db.transaction('chapterMeta', 'readonly');
        const req = tx.objectStore('chapterMeta').get(id);
        req.onsuccess = () => {
          const row = req.result as ChapterMeta | undefined;
          resolve(row ? normalizeChapterMetaRecord({ ...row, id, bookId }) : undefined);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm üst verisi okunamadı.'));
      })
  );
}

export async function getChapterBody(
  bookId: string,
  index: number
): Promise<ChapterBodyRecord | undefined> {
  const id = `${bookId}_${index}`;
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterBodyRecord | undefined>((resolve, reject) => {
        const tx = db.transaction('chapterBodies', 'readonly');
        const req = tx.objectStore('chapterBodies').get(id);
        req.onsuccess = () => {
          resolve(req.result as ChapterBodyRecord | undefined);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm metni okunamadı.'));
      })
  );
}

export async function getChapterOriginal(
  bookId: string,
  index: number
): Promise<ChapterOriginalRecord | undefined> {
  const id = `${bookId}_${index}`;
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterOriginalRecord | undefined>((resolve, reject) => {
        const tx = db.transaction('chapterOriginals', 'readonly');
        const req = tx.objectStore('chapterOriginals').get(id);
        req.onsuccess = () => {
          resolve(req.result as ChapterOriginalRecord | undefined);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Orijinal bölüm metni okunamadı.'));
      })
  );
}

export async function getChapter(bookId: string, index: number): Promise<ChapterContent | undefined> {
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterContent | undefined>((resolve, reject) => {
        const tx = db.transaction(['chapterMeta', 'chapterBodies', 'chapterOriginals'], 'readonly');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const id = `${bookId}_${index}`;

        const metaReq = metaStore.get(id);
        const bodyReq = bodyStore.get(id);
        const origKeyReq = origStore.getKey(id);

        let metaRow: ChapterMeta | undefined;
        let bodyRow: ChapterBodyRecord | undefined;
        let hasOrig = false;

        metaReq.onsuccess = () => {
          metaRow = metaReq.result as ChapterMeta | undefined;
        };
        bodyReq.onsuccess = () => {
          bodyRow = bodyReq.result as ChapterBodyRecord | undefined;
        };
        origKeyReq.onsuccess = () => {
          hasOrig = origKeyReq.result !== undefined;
        };

        tx.oncomplete = () => {
          if (!metaRow && !bodyRow) {
            resolve(undefined);
            return;
          }
          const normMeta = normalizeChapterMetaRecord({
            ...(metaRow || { index, title: `Bölüm ${index + 1}` }),
            id,
            bookId
          });
          const content = bodyRow?.content ?? '';
          resolve({
            id,
            bookId,
            index: normMeta.index,
            title: normMeta.title,
            content,
            status: normMeta.status,
            translationStatus: normMeta.translationStatus,
            wordCount: normMeta.wordCount || countWordsFromHtml(content),
            isTranslated: normMeta.isTranslated,
            hasOriginalContent: Boolean(hasOrig || normMeta.hasOriginal),
            translatedAt: normMeta.translatedAt,
            translationRepairAttempts: normMeta.translationRepairAttempts,
            translationIssueReason: normMeta.translationIssueReason,
            originalWordCount: normMeta.originalWordCount
          });
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm okunamadı.'));
      })
  );
}

async function healLegacyImageRecords(records: ImageRecord[]): Promise<void> {
  if (records.length === 0) return;
  try {
    await runWithDbRetry(
      (db) =>
        new Promise<void>((resolve) => {
          const tx = db.transaction('images', 'readwrite');
          const store = tx.objectStore('images');
          for (const rec of records) {
            store.put({
              id: rec.id,
              bookId: rec.bookId,
              kind: rec.kind,
              bytes: rec.bytes,
              mimeType: rec.mimeType,
              createdAt: rec.createdAt || Date.now()
            } satisfies ImageRecord);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        })
    );
  } catch {
    // Best-effort inline byte migration
  }
}

async function materializeImageRecord(
  rec: ImageRecord | undefined
): Promise<{ blob: Blob | null; healedRecord: ImageRecord | null }> {
  if (!rec) {
    return { blob: null, healedRecord: null };
  }

  const mimeType = rec.mimeType || 'image/jpeg';

  if (rec.bytes instanceof ArrayBuffer && rec.bytes.byteLength > 0) {
    return {
      blob: new Blob([rec.bytes], { type: mimeType }),
      healedRecord: null
    };
  }

  if (rec.bytes && ArrayBuffer.isView(rec.bytes) && rec.bytes.byteLength > 0) {
    const view = rec.bytes as ArrayBufferView;
    const copy = new Uint8Array(view.byteLength);
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return {
      blob: new Blob([copy.buffer], { type: mimeType }),
      healedRecord: null
    };
  }

  if (rec.blob) {
    const buf = await blobToArrayBufferSafe(rec.blob);
    if (buf && buf.byteLength > 0) {
      const resolvedMime = rec.mimeType || rec.blob.type || 'image/jpeg';
      return {
        blob: new Blob([buf], { type: resolvedMime }),
        healedRecord: {
          id: rec.id,
          bookId: rec.bookId,
          kind: rec.kind,
          bytes: buf,
          mimeType: resolvedMime,
          createdAt: rec.createdAt || Date.now()
        }
      };
    }
  }

  return { blob: null, healedRecord: null };
}

export async function getImageBlob(imageId: string): Promise<Blob | null> {
  if (!imageId) return null;
  const rec = await runWithDbRetry(
    (db) =>
      new Promise<ImageRecord | undefined>((resolve, reject) => {
        const tx = db.transaction('images', 'readonly');
        const store = tx.objectStore('images');
        const req = store.get(imageId);

        req.onsuccess = () => resolve(req.result as ImageRecord | undefined);
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Görsel okunamadı.'));
      })
  );

  const materialized = await materializeImageRecord(rec);
  if (materialized.healedRecord) {
    void healLegacyImageRecords([materialized.healedRecord]);
  }
  return materialized.blob;
}

export async function getImagesByIds(ids: string[]): Promise<Map<string, Blob>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const map = new Map<string, Blob>();
  if (unique.length === 0) return map;

  const rawRecords = await runWithDbRetry(
    (db) =>
      new Promise<ImageRecord[]>((resolve, reject) => {
        const tx = db.transaction('images', 'readonly');
        const store = tx.objectStore('images');
        const found: ImageRecord[] = [];

        for (const id of unique) {
          const req = store.get(id);
          req.onsuccess = () => {
            const rec = req.result as ImageRecord | undefined;
            if (rec) found.push(rec);
          };
        }

        tx.oncomplete = () => resolve(found);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Görseller okunamadı.'));
      })
  );

  const toHeal: ImageRecord[] = [];
  for (const rec of rawRecords) {
    const materialized = await materializeImageRecord(rec);
    if (materialized.blob) {
      map.set(rec.id, materialized.blob);
    }
    if (materialized.healedRecord) {
      toHeal.push(materialized.healedRecord);
    }
  }

  if (toHeal.length > 0) {
    void healLegacyImageRecords(toHeal);
  }
  return map;
}

export async function resolveBookCoverDataUrl(book: Book | null | undefined): Promise<string | null> {
  if (!book) return null;
  const candidateIds = Array.from(
    new Set([book.coverImageId, book.id ? `cover_${book.id}` : null].filter((id): id is string => Boolean(id)))
  );
  for (const imageId of candidateIds) {
    try {
      const blob = await getImageBlob(imageId);
      if (blob && blob.size > 0) {
        return await blobToDataUrl(blob);
      }
    } catch {
      // Fall through to next cover candidate
    }
  }
  const fallback = book.coverImage || book.cover || null;
  return fallback;
}

export async function inlineBookImagesAsDataUrls(html: string): Promise<string> {
  if (!html || !html.includes('oblivion-img://')) return html;
  const ids: string[] = [];
  html.replace(/oblivion-img:\/\/([a-zA-Z0-9_-]+)/g, (_m, id: string) => {
    ids.push(id);
    return '';
  });
  if (ids.length === 0) return html;

  const blobs = await getImagesByIds(ids);
  if (blobs.size === 0) return html;

  const dataUrlMap = new Map<string, string>();
  for (const [id, blob] of blobs.entries()) {
    try {
      dataUrlMap.set(id, await blobToDataUrl(blob));
    } catch {
      // Ignore unreadable blob
    }
  }

  return html.replace(/oblivion-img:\/\/([a-zA-Z0-9_-]+)/g, (full, id: string) => {
    return dataUrlMap.get(id) || full;
  });
}

export async function saveReadingProgress(
  input: {
    bookId: string;
    chapterIndex: number;
    chapterId?: string;
    paragraphIndex?: number | null;
    scrollPercent?: number;
    chapterTitle?: string;
    totalChapters?: number;
  },
  options?: {
    explicitReset?: boolean;
    recordHistory?: boolean;
  }
): Promise<{ saved: boolean; progress: ReadingProgressRecord | null }> {
  if (!input.bookId) return { saved: false, progress: null };

  const bookId = input.bookId;
  const chapterIndex = normalizeNonNegInt(input.chapterIndex);
  const scrollPercent = clampScrollPercent(input.scrollPercent);
  const paragraphIndex = normalizeNonNegInt(input.paragraphIndex);
  const explicitReset = Boolean(options?.explicitReset);
  const shouldRecordHistory = options?.recordHistory !== false && !explicitReset;

  const existingMirror = readReadingProgressMirror(bookId);
  const existingCached = inMemoryProgressCache.get(bookId) || null;
  const knownExisting = pickAuthoritativeProgress(existingCached, existingMirror).progress;

  if (!explicitReset && isZeroOverwriteAttempt(knownExisting, chapterIndex, scrollPercent)) {
    return { saved: false, progress: knownExisting };
  }

  const nowTs = Date.now();
  const nextRecord = normalizeReadingProgressRecord({
    bookId,
    chapterIndex,
    chapterId: input.chapterId || `${bookId}_${chapterIndex}`,
    paragraphIndex,
    scrollPercent,
    chapterTitle:
      typeof input.chapterTitle === 'string' && input.chapterTitle.trim()
        ? input.chapterTitle.trim()
        : `Bölüm ${chapterIndex + 1}`,
    updatedAt: nowTs
  });

  // Synchronously mirror immediately so mobile close/pagehide/visibilitychange never loses progress
  writeReadingProgressMirror(nextRecord);
  if (shouldRecordHistory) {
    const mirrorHist = readProgressHistoryMirror(bookId);
    const updatedMirrorHist = mergeProgressIntoHistory(
      mirrorHist,
      nextRecord,
      input.totalChapters || 1
    );
    writeProgressHistoryMirror(bookId, updatedMirrorHist);
  }

  const outcome = await runWithDbRetry(
    (db) =>
      new Promise<{ saved: boolean; progress: ReadingProgressRecord | null }>((resolve, reject) => {
        const tx = db.transaction(['readingProgress', 'progressHistory', 'books'], 'readwrite');
        const progStore = tx.objectStore('readingProgress');
        const histStore = tx.objectStore('progressHistory');
        const bookStore = tx.objectStore('books');

        let existingIdb: ReadingProgressRecord | undefined;
        let existingHistRow: BookProgressHistoryRecord | undefined;
        let bookRow: Book | undefined;
        let readsDone = 0;
        let resultInfo: { saved: boolean; progress: ReadingProgressRecord | null } = {
          saved: false,
          progress: nextRecord
        };

        const tryCommit = () => {
          readsDone++;
          if (readsDone < 3) return;

          const normExisting = existingIdb
            ? normalizeReadingProgressRecord({ ...existingIdb, bookId })
            : null;

          if (!explicitReset && isZeroOverwriteAttempt(normExisting, chapterIndex, scrollPercent)) {
            if (normExisting) {
              writeReadingProgressMirror(normExisting);
            }
            resultInfo = { saved: false, progress: normExisting };
            return;
          }

          progStore.put(nextRecord);

          if (shouldRecordHistory) {
            const totalChapters = Math.max(
              1,
              input.totalChapters || bookRow?.totalChapters || 1
            );
            const mergedInput = [
              ...(existingHistRow?.entries || []),
              ...readProgressHistoryMirror(bookId)
            ].sort((a, b) => b.updatedAt - a.updatedAt);
            const baseEntries = normalizeProgressHistoryEntries(mergedInput, bookId);
            const nextEntries = mergeProgressIntoHistory(baseEntries, nextRecord, totalChapters);

            histStore.put({
              bookId,
              entries: nextEntries,
              updatedAt: nowTs
            } satisfies BookProgressHistoryRecord);
            writeProgressHistoryMirror(bookId, nextEntries);
          }

          resultInfo = { saved: true, progress: nextRecord };
        };

        const progReq = progStore.get(bookId);
        const histReq = histStore.get(bookId);
        const bookReq = bookStore.get(bookId);

        progReq.onsuccess = () => {
          existingIdb = progReq.result as ReadingProgressRecord | undefined;
          tryCommit();
        };
        histReq.onsuccess = () => {
          existingHistRow = histReq.result as BookProgressHistoryRecord | undefined;
          tryCommit();
        };
        bookReq.onsuccess = () => {
          bookRow = bookReq.result as Book | undefined;
          tryCommit();
        };

        progReq.onerror = () => reject(progReq.error);
        histReq.onerror = () => reject(histReq.error);
        bookReq.onerror = () => reject(bookReq.error);

        tx.oncomplete = () => resolve(resultInfo);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('İlerleme kaydedilemedi.'));
      })
  );

  if (outcome.saved) {
    notifyReadingProgressChanged(bookId, outcome.progress);
  }
  return outcome;
}

export async function updateBookProgress(
  bookId: string,
  chapterIndex: number,
  scrollProgress: number,
  lastParagraphIndex: number | null = null,
  options?: {
    explicitReset?: boolean;
    chapterTitle?: string;
    chapterId?: string;
    totalChapters?: number;
    recordHistory?: boolean;
  }
): Promise<boolean> {
  const res = await saveReadingProgress(
    {
      bookId,
      chapterIndex,
      chapterId: options?.chapterId,
      paragraphIndex: lastParagraphIndex,
      scrollPercent: scrollProgress,
      chapterTitle: options?.chapterTitle,
      totalChapters: options?.totalChapters
    },
    {
      explicitReset: options?.explicitReset,
      recordHistory: options?.recordHistory
    }
  );
  return res.saved;
}

export async function getProgressHistory(bookId: string): Promise<ProgressHistoryEntry[]> {
  if (!bookId) return [];
  const mirrorEntries = readProgressHistoryMirror(bookId);

  const idbEntries = await runWithDbRetry(
    (db) =>
      new Promise<ProgressHistoryEntry[]>((resolve, reject) => {
        const tx = db.transaction('progressHistory', 'readonly');
        const req = tx.objectStore('progressHistory').get(bookId);
        req.onsuccess = () => {
          const row = req.result as BookProgressHistoryRecord | undefined;
          resolve(row ? normalizeProgressHistoryEntries(row.entries, bookId) : []);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('İlerleme geçmişi okunamadı.'));
      })
  );

  const combined = [...idbEntries, ...mirrorEntries].sort((a, b) => b.updatedAt - a.updatedAt);
  const merged = normalizeProgressHistoryEntries(combined, bookId);

  if (merged.length > 0) {
    writeProgressHistoryMirror(bookId, merged);
    if (merged.length > idbEntries.length) {
      void runWithDbRetry(
        (db) =>
          new Promise<void>((resolve) => {
            const tx = db.transaction('progressHistory', 'readwrite');
            tx.objectStore('progressHistory').put({
              bookId,
              entries: merged,
              updatedAt: merged[0].updatedAt
            } satisfies BookProgressHistoryRecord);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          })
      ).catch(() => {});
    }
  }

  return merged;
}

export async function restoreProgressFromHistoryEntry(
  bookId: string,
  entryId: string
): Promise<ReadingProgressRecord | null> {
  const entries = await getProgressHistory(bookId);
  const target = entries.find((e) => e.id === entryId);
  if (!target) return null;

  const res = await saveReadingProgress(
    {
      bookId,
      chapterIndex: target.chapterIndex,
      chapterId: target.chapterId,
      paragraphIndex: target.paragraphIndex,
      scrollPercent: target.scrollPercent,
      chapterTitle: target.chapterTitle
    },
    {
      explicitReset: true,
      recordHistory: false
    }
  );
  return res.progress;
}

export async function resetReadingProgress(
  bookId: string,
  chapterTitle = 'Bölüm 1'
): Promise<ReadingProgressRecord | null> {
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(`oblivion_tts_progress_${bookId}`);
    } catch {
      // Ignore storage errors
    }
  }
  const res = await saveReadingProgress(
    {
      bookId,
      chapterIndex: 0,
      chapterId: `${bookId}_0`,
      paragraphIndex: 0,
      scrollPercent: 0,
      chapterTitle
    },
    {
      explicitReset: true,
      recordHistory: false
    }
  );
  return res.progress;
}

export async function exportAllProgressData(): Promise<{
  readingProgress: ReadingProgressRecord[];
  progressHistory: BookProgressHistoryRecord[];
}> {
  const idbData = await runWithDbRetry(
    (db) =>
      new Promise<{
        progRows: ReadingProgressRecord[];
        histRows: BookProgressHistoryRecord[];
        bookIds: string[];
      }>((resolve, reject) => {
        const tx = db.transaction(['readingProgress', 'progressHistory', 'books'], 'readonly');
        const progReq = tx.objectStore('readingProgress').getAll();
        const histReq = tx.objectStore('progressHistory').getAll();
        const bookKeysReq = tx.objectStore('books').getAllKeys();

        let progRows: ReadingProgressRecord[] = [];
        let histRows: BookProgressHistoryRecord[] = [];
        let bookIds: string[] = [];

        progReq.onsuccess = () => {
          progRows = (progReq.result || []) as ReadingProgressRecord[];
        };
        histReq.onsuccess = () => {
          histRows = (histReq.result || []) as BookProgressHistoryRecord[];
        };
        bookKeysReq.onsuccess = () => {
          bookIds = ((bookKeysReq.result || []) as IDBValidKey[]).map((k) => String(k));
        };

        tx.oncomplete = () => resolve({ progRows, histRows, bookIds });
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('İlerleme verileri dışa aktarılamadı.'));
      })
  );

  const progByBook = new Map<string, ReadingProgressRecord>();
  for (const row of idbData.progRows) {
    if (row?.bookId) {
      progByBook.set(row.bookId, normalizeReadingProgressRecord(row));
    }
  }

  const histByBook = new Map<string, ProgressHistoryEntry[]>();
  for (const row of idbData.histRows) {
    if (row?.bookId) {
      histByBook.set(row.bookId, normalizeProgressHistoryEntries(row.entries, row.bookId));
    }
  }

  for (const bookId of idbData.bookIds) {
    const mirrorProg = readReadingProgressMirror(bookId);
    const picked = pickAuthoritativeProgress(progByBook.get(bookId), mirrorProg);
    if (picked.progress) {
      progByBook.set(bookId, picked.progress);
    }
    const mirrorHist = readProgressHistoryMirror(bookId);
    if (mirrorHist.length > 0) {
      const merged = normalizeProgressHistoryEntries(
        [...(histByBook.get(bookId) || []), ...mirrorHist],
        bookId
      );
      if (merged.length > 0) {
        histByBook.set(bookId, merged);
      }
    }
  }

  return {
    readingProgress: Array.from(progByBook.values()),
    progressHistory: Array.from(histByBook.entries()).map(([bookId, entries]) => ({
      bookId,
      entries,
      updatedAt: entries[0]?.updatedAt || Date.now()
    }))
  };
}

export async function restoreProgressFromBackupForBook(params: {
  targetBookId: string;
  isExistingBook: boolean;
  backupProgress?: ReadingProgressRecord | null;
  backupHistory?: ProgressHistoryEntry[];
  legacyBook?: Pick<
    Book,
    'currentChapterIndex' | 'scrollProgress' | 'lastParagraphIndex' | 'lastReadAt' | 'lastReadTime' | 'totalChapters'
  >;
}): Promise<void> {
  const { targetBookId, isExistingBook, backupProgress, backupHistory, legacyBook } = params;

  const existingLocalProgress = await getReadingProgress(targetBookId);

  // Never overwrite existing readingProgress when updating an existing book from backup
  if (!isExistingBook || !existingLocalProgress) {
    const fallbackFromLegacy =
      !backupProgress &&
      legacyBook &&
      ((legacyBook.currentChapterIndex || 0) > 0 ||
        (legacyBook.scrollProgress || 0) > 0 ||
        (legacyBook.lastParagraphIndex || 0) > 0)
        ? normalizeReadingProgressRecord({
            bookId: targetBookId,
            chapterIndex: legacyBook.currentChapterIndex || 0,
            chapterId: `${targetBookId}_${Math.max(0, legacyBook.currentChapterIndex || 0)}`,
            paragraphIndex: legacyBook.lastParagraphIndex || 0,
            scrollPercent: legacyBook.scrollProgress || 0,
            chapterTitle: `Bölüm ${(legacyBook.currentChapterIndex || 0) + 1}`,
            updatedAt: legacyBook.lastReadAt || legacyBook.lastReadTime || Date.now()
          })
        : null;

    const candidateProgress = backupProgress
      ? normalizeReadingProgressRecord({
          ...backupProgress,
          bookId: targetBookId,
          chapterId: `${targetBookId}_${normalizeNonNegInt(backupProgress.chapterIndex)}`
        })
      : fallbackFromLegacy;

    if (candidateProgress) {
      await saveReadingProgress(
        {
          bookId: targetBookId,
          chapterIndex: candidateProgress.chapterIndex,
          chapterId: candidateProgress.chapterId,
          paragraphIndex: candidateProgress.paragraphIndex,
          scrollPercent: candidateProgress.scrollPercent,
          chapterTitle: candidateProgress.chapterTitle,
          totalChapters: legacyBook?.totalChapters
        },
        { explicitReset: true, recordHistory: false }
      );
    }
  }

  if (Array.isArray(backupHistory) && backupHistory.length > 0) {
    const existingHist = await getProgressHistory(targetBookId);
    const remapped = backupHistory.map((entry) => ({
      ...entry,
      bookId: targetBookId,
      chapterId: `${targetBookId}_${normalizeNonNegInt(entry.chapterIndex)}`
    }));
    const merged = normalizeProgressHistoryEntries([...existingHist, ...remapped], targetBookId);
    if (merged.length > 0) {
      writeProgressHistoryMirror(targetBookId, merged);
      await runWithDbRetry(
        (db) =>
          new Promise<void>((resolve, reject) => {
            const tx = db.transaction('progressHistory', 'readwrite');
            tx.objectStore('progressHistory').put({
              bookId: targetBookId,
              entries: merged,
              updatedAt: merged[0].updatedAt
            } satisfies BookProgressHistoryRecord);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error || new Error('İlerleme geçmişi geri yüklenemedi.'));
          })
      );
    }
  }
}

export async function markChapterRead(
  bookId: string,
  chapterIndex: number,
  isRead = true
): Promise<number[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<number[]>((resolve, reject) => {
        const tx = db.transaction('books', 'readwrite');
        const store = tx.objectStore('books');
        const getReq = store.get(bookId);
        let nextReadChapters: number[] = [];

        getReq.onsuccess = () => {
          const book = getReq.result as Book | undefined;
          if (!book) return;

          const currentSet = new Set(normalizeReadChapters(book.readChapters, book.totalChapters));
          if (isRead) {
            currentSet.add(chapterIndex);
          } else {
            currentSet.delete(chapterIndex);
          }

          nextReadChapters = Array.from(currentSet).sort((a, b) => a - b);
          const merged: Book = normalizeBook({
            ...book,
            readChapters: nextReadChapters
          });
          store.put(merged);
        };
        getReq.onerror = () => reject(getReq.error);

        tx.oncomplete = () => resolve(nextReadChapters);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm durumu güncellenemedi.'));
      })
  );
}

export async function markChaptersReadUpTo(
  bookId: string,
  upToIndex: number
): Promise<number[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<number[]>((resolve, reject) => {
        const tx = db.transaction('books', 'readwrite');
        const store = tx.objectStore('books');
        const getReq = store.get(bookId);
        let nextReadChapters: number[] = [];

        getReq.onsuccess = () => {
          const book = getReq.result as Book | undefined;
          if (!book) return;

          const currentSet = new Set(normalizeReadChapters(book.readChapters, book.totalChapters));
          const limit = Math.min(upToIndex, Math.max(0, (book.totalChapters || 1) - 1));
          for (let i = 0; i <= limit; i++) {
            currentSet.add(i);
          }

          nextReadChapters = Array.from(currentSet).sort((a, b) => a - b);
          const merged: Book = normalizeBook({
            ...book,
            readChapters: nextReadChapters
          });
          store.put(merged);
        };
        getReq.onerror = () => reject(getReq.error);

        tx.oncomplete = () => resolve(nextReadChapters);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm durumları güncellenemedi.'));
      })
  );
}

function deleteByBookIdIndex(store: IDBObjectStore, bookId: string): void {
  const index = store.index('bookId');
  const req = index.openCursor(IDBKeyRange.only(bookId));
  req.onsuccess = (event) => {
    const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
    if (cursor) {
      cursor.delete();
      cursor.continue();
    }
  };
}

export async function deleteBook(bookId: string): Promise<boolean> {
  const deleted = await runWithDbRetry(
    (db) =>
      new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(
          [
            'books',
            'chapterMeta',
            'chapterBodies',
            'chapterOriginals',
            'images',
            'jobs',
            'readingProgress',
            'progressHistory'
          ],
          'readwrite'
        );

        tx.objectStore('books').delete(bookId);
        deleteByBookIdIndex(tx.objectStore('chapterMeta'), bookId);
        deleteByBookIdIndex(tx.objectStore('chapterBodies'), bookId);
        deleteByBookIdIndex(tx.objectStore('chapterOriginals'), bookId);
        deleteByBookIdIndex(tx.objectStore('images'), bookId);
        deleteByBookIdIndex(tx.objectStore('jobs'), bookId);
        tx.objectStore('readingProgress').delete(bookId);
        tx.objectStore('progressHistory').delete(bookId);

        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Kitap silme işlemi iptal edildi.'));
      })
  );
  clearReadingProgressMirrors(bookId);
  notifyBookCoverChanged(bookId);
  return deleted;
}

export type BookPartialPatch = Partial<Book> & {
  coverBlob?: Blob | null;
  coverImage?: string | null;
};

export async function updateBookPartial(
  bookId: string,
  patch: BookPartialPatch = {}
): Promise<Book | null> {
  if (!bookId) return null;

  let preparedCoverBytes: ArrayBuffer | null = null;
  let preparedCoverMime = 'image/jpeg';
  let hasValidCoverBlobUpdate = false;

  if (patch.coverBlob) {
    preparedCoverBytes = await blobToArrayBufferSafe(patch.coverBlob);
    preparedCoverMime = patch.coverBlob.type || 'image/jpeg';
    hasValidCoverBlobUpdate = Boolean(preparedCoverBytes);
  }

  const coverExplicitlyModified =
    patch.coverBlob !== undefined || patch.coverImage !== undefined;

  const result = await runWithDbRetry(
    (db) =>
      new Promise<Book | null>((resolve, reject) => {
        const tx = db.transaction(['books', 'images', 'readingProgress'], 'readwrite');
        const store = tx.objectStore('books');
        const imgStore = tx.objectStore('images');
        const progStore = tx.objectStore('readingProgress');

        let existingBook: Book | undefined;
        let idbProgRow: ReadingProgressRecord | undefined;
        let readsDone = 0;
        let updatedBook: Book | null = null;

        const tryApplyPatch = () => {
          readsDone++;
          if (readsDone < 2 || !existingBook) return;

          // Clone fresh stored record and apply ONLY explicitly provided fields
          const nextBook: Book = { ...existingBook };

          if (typeof patch.title === 'string' && patch.title.trim()) {
            nextBook.title = patch.title.trim();
          }
          if (typeof patch.author === 'string' && patch.author.trim()) {
            nextBook.author = patch.author.trim();
          }
          if (patch.format === 'epub' || patch.format === 'txt') {
            nextBook.format = patch.format;
          }

          // Protect chapter counts & existing arrays from accidental zeroing/shrinking
          if (typeof patch.totalChapters === 'number' && Number.isFinite(patch.totalChapters) && patch.totalChapters > 0) {
            nextBook.totalChapters = Math.max(existingBook.totalChapters || 0, Math.floor(patch.totalChapters));
          }
          if (Array.isArray(patch.readChapters)) {
            nextBook.readChapters = normalizeReadChapters(patch.readChapters, nextBook.totalChapters);
          }

          if (patch.coverBlob !== undefined) {
            const coverId = `cover_${bookId}`;
            if (hasValidCoverBlobUpdate && preparedCoverBytes) {
              imgStore.put({
                id: coverId,
                bookId,
                kind: 'cover',
                bytes: preparedCoverBytes,
                mimeType: preparedCoverMime,
                createdAt: Date.now()
              } satisfies ImageRecord);
              nextBook.coverImageId = coverId;
              nextBook.cover = null;
            } else if (patch.coverBlob === null) {
              imgStore.delete(coverId);
              nextBook.coverImageId = null;
              nextBook.cover = null;
            }
          } else if (patch.coverImage !== undefined) {
            const coverId = `cover_${bookId}`;
            if (!patch.coverImage) {
              imgStore.delete(coverId);
              nextBook.coverImageId = null;
              nextBook.cover = null;
            } else if (patch.coverImage.startsWith('data:')) {
              const converted = dataUrlToBlob(patch.coverImage);
              if (converted) {
                imgStore.put({
                  id: coverId,
                  bookId,
                  kind: 'cover',
                  bytes: converted.bytes,
                  mimeType: converted.mimeType,
                  createdAt: Date.now()
                } satisfies ImageRecord);
                nextBook.coverImageId = coverId;
                nextBook.cover = null;
              }
            } else {
              imgStore.delete(coverId);
              nextBook.coverImageId = null;
              nextBook.cover = patch.coverImage;
            }
          }

          if (patch.rating !== undefined) {
            nextBook.rating = normalizeRating(patch.rating);
          }
          if (patch.notes !== undefined) {
            nextBook.notes = typeof patch.notes === 'string' ? patch.notes : '';
          }
          if (patch.sourceUrl !== undefined) {
            nextBook.sourceUrl =
              typeof patch.sourceUrl === 'string' && patch.sourceUrl.trim()
                ? patch.sourceUrl.trim()
                : null;
          }
          if (patch.lastScrapedChapterUrl !== undefined) {
            nextBook.lastScrapedChapterUrl =
              typeof patch.lastScrapedChapterUrl === 'string' && patch.lastScrapedChapterUrl.trim()
                ? patch.lastScrapedChapterUrl.trim()
                : null;
          }
          if (typeof patch.pendingNewCount === 'number' && !Number.isNaN(patch.pendingNewCount)) {
            nextBook.pendingNewCount = Math.max(0, Math.floor(patch.pendingNewCount));
          }
          if (typeof patch.lastUpdateCheckAt === 'number' && !Number.isNaN(patch.lastUpdateCheckAt)) {
            nextBook.lastUpdateCheckAt = patch.lastUpdateCheckAt;
          }
          if (patch.autoTranslateNewChapters !== undefined) {
            nextBook.autoTranslateNewChapters = Boolean(patch.autoTranslateNewChapters);
          }
          if (patch.autoDownloadTranslatedEpub !== undefined) {
            nextBook.autoDownloadTranslatedEpub = Boolean(patch.autoDownloadTranslatedEpub);
          }
          if (patch.termDictionary !== undefined) {
            nextBook.termDictionary = normalizeTermDictionary(patch.termDictionary);
          }
          if (patch.highlights !== undefined) {
            nextBook.highlights = normalizeHighlights(patch.highlights, nextBook.totalChapters);
          }
          if (patch.shelfStatus !== undefined && VALID_SHELF_STATUSES.has(patch.shelfStatus)) {
            nextBook.shelfStatus = patch.shelfStatus;
          }
          if (typeof patch.lastReadAt === 'number' && !Number.isNaN(patch.lastReadAt)) {
            nextBook.lastReadAt = Math.max(existingBook.lastReadAt || 0, patch.lastReadAt);
            nextBook.lastReadTime = Math.max(existingBook.lastReadTime || 0, patch.lastReadAt);
          }
          if (typeof patch.addedAt === 'number' && Number.isFinite(patch.addedAt)) {
            nextBook.addedAt = existingBook.addedAt || patch.addedAt;
          }
          if (typeof patch.lastActivityAt === 'number' && Number.isFinite(patch.lastActivityAt)) {
            nextBook.lastActivityAt = Math.max(
              existingBook.lastActivityAt || 0,
              patch.lastActivityAt
            );
          }
          if (patch.metadataTranslated !== undefined) {
            nextBook.metadataTranslated = Boolean(patch.metadataTranslated);
          }
          if (patch.translationStyle !== undefined && isValidTranslationStyle(patch.translationStyle)) {
            nextBook.translationStyle = patch.translationStyle;
          }
          if (patch.translationState !== undefined) {
            nextBook.translationState = normalizeTranslationState(patch.translationState);
          }
          if (patch.isHidden !== undefined) {
            nextBook.isHidden = Boolean(patch.isHidden);
          }

          const storedBook = normalizeBook(nextBook);
          store.put(storedBook);

          const mirror = readReadingProgressMirror(bookId);
          const idbProg = idbProgRow
            ? normalizeReadingProgressRecord({ ...idbProgRow, bookId })
            : null;
          const authoritativeProg = pickAuthoritativeProgress(idbProg, mirror).progress;
          updatedBook = hydrateBookWithProgress(storedBook, authoritativeProg);
        };

        const getReq = store.get(bookId);
        const progReq = progStore.get(bookId);

        getReq.onsuccess = () => {
          existingBook = getReq.result as Book | undefined;
          tryApplyPatch();
        };
        progReq.onsuccess = () => {
          idbProgRow = progReq.result as ReadingProgressRecord | undefined;
          tryApplyPatch();
        };

        getReq.onerror = () => reject(getReq.error);
        progReq.onerror = () => reject(progReq.error);

        tx.oncomplete = () => resolve(updatedBook);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Kitap bilgileri güncellenemedi.'));
      })
  );

  if (coverExplicitlyModified && result) {
    notifyBookCoverChanged(bookId);
  }
  if (
    typeof patch.lastActivityAt === 'number' &&
    Number.isFinite(patch.lastActivityAt) &&
    result &&
    typeof result.lastActivityAt === 'number'
  ) {
    notifyBookActivityChanged(bookId, result.lastActivityAt);
  }
  return result;
}

export async function updateBookDetails(
  bookId: string,
  updates: BookPartialPatch = {}
): Promise<Book | null> {
  return updateBookPartial(bookId, updates);
}

export async function getBookTranslationProgress(bookId: string): Promise<{
  total: number;
  translatedCount: number;
  faultyCount: number;
  pendingIndices: number[];
  faultyIndices: number[];
}> {
  const metas = await getBookChaptersList(bookId);
  const pendingIndices: number[] = [];
  const faultyIndices: number[] = [];
  let translatedCount = 0;
  let faultyCount = 0;

  for (const ch of metas) {
    const status = ch.status || ch.translationStatus;
    if (status === 'translated' || ch.isTranslated) {
      translatedCount++;
    } else if (status === 'faulty') {
      faultyCount++;
      if ((ch.translationRepairAttempts || 0) < 2) {
        faultyIndices.push(ch.index);
        pendingIndices.push(ch.index);
      }
    } else {
      pendingIndices.push(ch.index);
    }
  }

  return {
    total: metas.length,
    translatedCount,
    faultyCount,
    pendingIndices,
    faultyIndices
  };
}

export async function saveTranslatedBookMetadata(
  bookId: string,
  updates: {
    title?: string;
    notes?: string;
    chapterTitles?: Array<{ index: number; title: string }>;
    metadataTranslated?: boolean;
  }
): Promise<Book | null> {
  return runWithDbRetry(
    (db) =>
      new Promise<Book | null>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'chapterOriginals'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        let updatedBook: Book | null = null;

        const bookReq = bookStore.get(bookId);
        bookReq.onsuccess = () => {
          const book = bookReq.result as Book | undefined;
          if (!book) return;

          if (typeof updates.title === 'string' && updates.title.trim()) {
            book.title = updates.title.trim();
          }
          if (typeof updates.notes === 'string') {
            book.notes = updates.notes;
          }
          if (updates.metadataTranslated !== undefined) {
            book.metadataTranslated = Boolean(updates.metadataTranslated);
          }
          updatedBook = normalizeBook(book);
          bookStore.put(updatedBook);

          if (Array.isArray(updates.chapterTitles)) {
            updates.chapterTitles.forEach((entry) => {
              const trimmedTitle = entry.title ? entry.title.trim() : '';
              if (!trimmedTitle) return;

              const chId = `${bookId}_${entry.index}`;
              const metaReq = metaStore.get(chId);
              const origKeyReq = origStore.getKey(chId);

              let metaRow: ChapterMeta | undefined;
              let hasOriginal = false;
              let initialReadsDone = 0;

              const applyTitleUpdate = (bodyRow?: ChapterBodyRecord) => {
                if (!metaRow) return;
                if (!hasOriginal && bodyRow) {
                  origStore.put({
                    id: chId,
                    bookId,
                    originalContent: bodyRow.content,
                    originalTitle: metaRow.title,
                    savedAt: Date.now()
                  } satisfies ChapterOriginalRecord);
                  metaRow.hasOriginal = true;
                }
                metaRow.title = trimmedTitle;
                metaStore.put(normalizeChapterMetaRecord({ ...metaRow, id: chId, bookId }));
              };

              const onInitialReadsDone = () => {
                initialReadsDone++;
                if (initialReadsDone < 2 || !metaRow) return;
                if (hasOriginal) {
                  applyTitleUpdate();
                  return;
                }
                const bodyReq = bodyStore.get(chId);
                bodyReq.onsuccess = () => {
                  applyTitleUpdate(bodyReq.result as ChapterBodyRecord | undefined);
                };
              };

              metaReq.onsuccess = () => {
                metaRow = metaReq.result as ChapterMeta | undefined;
                onInitialReadsDone();
              };
              origKeyReq.onsuccess = () => {
                hasOriginal = origKeyReq.result !== undefined;
                onInitialReadsDone();
              };
            });
          }
        };
        bookReq.onerror = () => reject(bookReq.error);

        tx.oncomplete = () => resolve(updatedBook);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Çevrilmiş başlıklar kaydedilemedi.'));
      })
  );
}

export async function saveTranslatedChapter(
  bookId: string,
  chapterIndex: number,
  translatedTitle: string,
  translatedContent: string,
  options?: {
    originalWordCount?: number;
  }
): Promise<boolean> {
  return runWithDbRetry(
    (db) =>
      new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(
          ['chapterMeta', 'chapterBodies', 'chapterOriginals'],
          'readwrite'
        );
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const id = `${bookId}_${chapterIndex}`;

        let metaRow: ChapterMeta | undefined;
        let bodyRow: ChapterBodyRecord | undefined;
        let origRow: ChapterOriginalRecord | undefined;
        let readsDone = 0;
        let saved = false;

        const tryApply = () => {
          readsDone++;
          if (readsDone < 3) return;
          if (!metaRow && !bodyRow) return;

          const existingMeta = normalizeChapterMetaRecord({
            ...(metaRow || { index: chapterIndex, title: `Bölüm ${chapterIndex + 1}` }),
            id,
            bookId
          });

          // Preserve the clean pre-translation original content in chapterOriginals
          if (!origRow && bodyRow) {
            origStore.put({
              id,
              bookId,
              originalContent: bodyRow.content,
              originalTitle: existingMeta.title,
              savedAt: Date.now()
            } satisfies ChapterOriginalRecord);
          }

          const nextTitle = translatedTitle.trim() ? translatedTitle.trim() : existingMeta.title;
          const nextWordCount = countWordsFromHtml(translatedContent);
          const originalWordCount =
            typeof options?.originalWordCount === 'number' &&
            options.originalWordCount > 0 &&
            !existingMeta.originalWordCount
              ? options.originalWordCount
              : existingMeta.originalWordCount;

          metaStore.put({
            ...existingMeta,
            id,
            bookId,
            index: existingMeta.index,
            title: nextTitle,
            status: 'translated',
            translationStatus: 'translated',
            isTranslated: true,
            hasOriginal: Boolean(origRow || bodyRow),
            wordCount: nextWordCount,
            translatedAt: Date.now(),
            translationIssueReason: undefined,
            originalWordCount
          } satisfies ChapterMeta);

          bodyStore.put({
            id,
            bookId,
            content: translatedContent
          } satisfies ChapterBodyRecord);

          saved = true;
        };

        const metaReq = metaStore.get(id);
        const bodyReq = bodyStore.get(id);
        const origReq = origStore.get(id);

        metaReq.onsuccess = () => {
          metaRow = metaReq.result as ChapterMeta | undefined;
          tryApply();
        };
        bodyReq.onsuccess = () => {
          bodyRow = bodyReq.result as ChapterBodyRecord | undefined;
          tryApply();
        };
        origReq.onsuccess = () => {
          origRow = origReq.result as ChapterOriginalRecord | undefined;
          tryApply();
        };

        tx.oncomplete = () => resolve(saved);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Çevrilen bölüm kaydedilemedi.'));
      })
  );
}

export async function revertChapterToOriginal(
  bookId: string,
  chapterIndex: number
): Promise<{ reverted: boolean; title?: string; content?: string }> {
  return runWithDbRetry(
    (db) =>
      new Promise<{ reverted: boolean; title?: string; content?: string }>((resolve, reject) => {
        const tx = db.transaction(
          ['chapterMeta', 'chapterBodies', 'chapterOriginals'],
          'readwrite'
        );
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const id = `${bookId}_${chapterIndex}`;

        let metaRow: ChapterMeta | undefined;
        let origRow: ChapterOriginalRecord | undefined;
        let readsDone = 0;
        let result: { reverted: boolean; title?: string; content?: string } = { reverted: false };

        const tryRevert = () => {
          readsDone++;
          if (readsDone < 2 || !origRow) return;

          const existingMeta = normalizeChapterMetaRecord({
            ...(metaRow || { index: chapterIndex, title: `Bölüm ${chapterIndex + 1}` }),
            id,
            bookId
          });
          const restoredTitle = origRow.originalTitle?.trim() || existingMeta.title;
          const restoredContent = origRow.originalContent;

          bodyStore.put({
            id,
            bookId,
            content: restoredContent
          } satisfies ChapterBodyRecord);

          metaStore.put({
            ...existingMeta,
            id,
            bookId,
            title: restoredTitle,
            status: 'pending',
            translationStatus: 'pending',
            isTranslated: false,
            hasOriginal: false,
            wordCount: countWordsFromHtml(restoredContent),
            translatedAt: undefined,
            translationRepairAttempts: 0,
            translationIssueReason: undefined
          } satisfies ChapterMeta);

          origStore.delete(id);
          result = { reverted: true, title: restoredTitle, content: restoredContent };
        };

        const metaReq = metaStore.get(id);
        const origReq = origStore.get(id);

        metaReq.onsuccess = () => {
          metaRow = metaReq.result as ChapterMeta | undefined;
          tryRevert();
        };
        origReq.onsuccess = () => {
          origRow = origReq.result as ChapterOriginalRecord | undefined;
          tryRevert();
        };

        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Orijinal metne dönülemedi.'));
      })
  );
}

export async function markChaptersTranslationFaulty(
  bookId: string,
  entries: Array<{
    index: number;
    reason: string;
    repairAttempts?: number;
    originalWordCount?: number;
    contentOverride?: string;
    titleOverride?: string;
  }>
): Promise<number> {
  if (!entries.length) return 0;
  return runWithDbRetry(
    (db) =>
      new Promise<number>((resolve, reject) => {
        const tx = db.transaction(
          ['chapterMeta', 'chapterBodies', 'chapterOriginals'],
          'readwrite'
        );
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        let updatedCount = 0;

        entries.forEach((entry) => {
          const id = `${bookId}_${entry.index}`;
          let metaRow: ChapterMeta | undefined;
          let bodyRow: ChapterBodyRecord | undefined;
          let origRow: ChapterOriginalRecord | undefined;
          let readsDone = 0;

          const applyEntry = () => {
            readsDone++;
            if (readsDone < 3 || !metaRow) return;
            const normMeta = normalizeChapterMetaRecord({ ...metaRow, id, bookId });

            const hasContentOverride =
              typeof entry.contentOverride === 'string' && entry.contentOverride.trim().length > 0;
            const hasTitleOverride =
              typeof entry.titleOverride === 'string' && entry.titleOverride.trim().length > 0;

            if ((hasContentOverride || hasTitleOverride) && !origRow && bodyRow) {
              origStore.put({
                id,
                bookId,
                originalContent: bodyRow.content,
                originalTitle: normMeta.title,
                savedAt: Date.now()
              } satisfies ChapterOriginalRecord);
              normMeta.hasOriginal = true;
            }

            if (hasContentOverride && entry.contentOverride) {
              bodyStore.put({
                id,
                bookId,
                content: entry.contentOverride
              } satisfies ChapterBodyRecord);
              normMeta.wordCount = countWordsFromHtml(entry.contentOverride);
            }

            if (hasTitleOverride && entry.titleOverride) {
              normMeta.title = entry.titleOverride.trim();
            }

            normMeta.status = 'faulty';
            normMeta.translationStatus = 'faulty';
            normMeta.isTranslated = false;
            normMeta.translationIssueReason = entry.reason;
            if (typeof entry.repairAttempts === 'number') {
              normMeta.translationRepairAttempts = Math.max(0, Math.floor(entry.repairAttempts));
            }
            if (
              typeof entry.originalWordCount === 'number' &&
              entry.originalWordCount > 0 &&
              !normMeta.originalWordCount
            ) {
              normMeta.originalWordCount = entry.originalWordCount;
            }

            metaStore.put(normMeta);
            updatedCount++;
          };

          const metaReq = metaStore.get(id);
          const bodyReq = bodyStore.get(id);
          const origReq = origStore.get(id);

          metaReq.onsuccess = () => {
            metaRow = metaReq.result as ChapterMeta | undefined;
            applyEntry();
          };
          bodyReq.onsuccess = () => {
            bodyRow = bodyReq.result as ChapterBodyRecord | undefined;
            applyEntry();
          };
          origReq.onsuccess = () => {
            origRow = origReq.result as ChapterOriginalRecord | undefined;
            applyEntry();
          };
        });

        tx.oncomplete = () => resolve(updatedCount);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Sorunlu bölümler etiketlenemedi.'));
      })
  );
}

export async function upsertBookHighlight(
  bookId: string,
  highlight: Omit<BookHighlight, 'id' | 'createdAt'> & { id?: string; createdAt?: number }
): Promise<BookHighlight[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<BookHighlight[]>((resolve, reject) => {
        const tx = db.transaction('books', 'readwrite');
        const store = tx.objectStore('books');
        const getReq = store.get(bookId);
        let nextHighlights: BookHighlight[] = [];

        getReq.onsuccess = () => {
          const book = getReq.result as Book | undefined;
          if (!book) return;

          const existing = normalizeHighlights(book.highlights, book.totalChapters);
          const filtered = existing.filter(
            (item) =>
              !(
                item.chapterIndex === highlight.chapterIndex &&
                item.paragraphIndex === highlight.paragraphIndex
              )
          );

          const candidate: BookHighlight = {
            id:
              highlight.id ||
              `hl_${highlight.chapterIndex}_${highlight.paragraphIndex}_${Date.now()}`,
            chapterIndex: highlight.chapterIndex,
            chapterTitle: highlight.chapterTitle,
            paragraphIndex: highlight.paragraphIndex,
            excerpt: highlight.excerpt,
            color: highlight.color,
            note: highlight.note,
            createdAt: highlight.createdAt || Date.now()
          };

          nextHighlights = normalizeHighlights([...filtered, candidate], book.totalChapters);
          store.put(normalizeBook({ ...book, highlights: nextHighlights }));
        };
        getReq.onerror = () => reject(getReq.error);

        tx.oncomplete = () => resolve(nextHighlights);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Yer imi kaydedilemedi.'));
      })
  );
}

export async function removeBookHighlight(
  bookId: string,
  chapterIndex: number,
  paragraphIndex: number
): Promise<BookHighlight[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<BookHighlight[]>((resolve, reject) => {
        const tx = db.transaction('books', 'readwrite');
        const store = tx.objectStore('books');
        const getReq = store.get(bookId);
        let nextHighlights: BookHighlight[] = [];

        getReq.onsuccess = () => {
          const book = getReq.result as Book | undefined;
          if (!book) return;

          const existing = normalizeHighlights(book.highlights, book.totalChapters);
          nextHighlights = existing.filter(
            (item) =>
              !(item.chapterIndex === chapterIndex && item.paragraphIndex === paragraphIndex)
          );
          store.put(normalizeBook({ ...book, highlights: nextHighlights }));
        };
        getReq.onerror = () => reject(getReq.error);

        tx.oncomplete = () => resolve(nextHighlights);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Yer imi kaldırılamadı.'));
      })
  );
}

export async function appendChaptersToBook(
  bookId: string,
  newChapters: Array<{ title: string; content: string }>,
  options?: {
    lastScrapedChapterUrl?: string | null;
    embeddedImages?: EmbeddedImageAsset[];
  }
): Promise<{
  bookId: string;
  addedCount: number;
  totalChapters: number;
  addedMetas: ChapterMeta[];
} | null> {
  if (!Array.isArray(newChapters) || newChapters.length === 0) {
    throw new Error('Eklenecek yeni bölüm bulunamadı.');
  }

  const preparedEmbedded = await prepareEmbeddedImagesWithBytes(options?.embeddedImages);
  const now = Date.now();
  return runWithDbRetry(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'images'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const imgStore = tx.objectStore('images');
        const compoundIndex = metaStore.index('book_index');

        let resultInfo: {
          bookId: string;
          addedCount: number;
          totalChapters: number;
          addedMetas: ChapterMeta[];
        } | null = null;
        const bookReq = bookStore.get(bookId);

        bookReq.onsuccess = () => {
          const book = bookReq.result as Book | undefined;
          if (!book) return;

          const range = IDBKeyRange.bound(
            [bookId, -1],
            [bookId, Number.MAX_SAFE_INTEGER]
          );
          const lastReq = compoundIndex.openCursor(range, 'prev');

          lastReq.onsuccess = (event) => {
            const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
            const maxIndex =
              cursor && typeof cursor.value.index === 'number' ? cursor.value.index : -1;
            const startIndex = maxIndex + 1;
            const existingTotal = Math.max(book.totalChapters || 0, maxIndex + 1);
            const addedMetas: ChapterMeta[] = [];

            for (const asset of preparedEmbedded) {
              imgStore.put({
                id: asset.id,
                bookId,
                kind: 'epub_image',
                bytes: asset.bytes,
                mimeType: asset.mimeType,
                createdAt: now
              } satisfies ImageRecord);
            }

            let inlineImgSeq = 0;
            newChapters.forEach((ch, offset) => {
              const idx = startIndex + offset;
              const chId = `${bookId}_${idx}`;
              const extracted = extractEmbeddedImagesFromHtml(
                bookId,
                ch.content || '',
                inlineImgSeq
              );
              inlineImgSeq += extracted.images.length;

              for (const asset of extracted.images) {
                imgStore.put({
                  id: asset.id,
                  bookId,
                  kind: 'epub_image',
                  bytes: asset.bytes,
                  blob: asset.bytes ? undefined : asset.blob,
                  mimeType: asset.mimeType,
                  createdAt: now
                } satisfies ImageRecord);
              }

          const metaRow: ChapterMeta = {
            id: chId,
            bookId,
            index: idx,
            title: ch.title || `Bölüm ${idx + 1}`,
            status: 'pending',
            translationStatus: 'pending',
            wordCount: countWordsFromHtml(extracted.html),
            isTranslated: false,
            hasOriginal: false,
            translationRepairAttempts: 0
          };
          metaStore.put(metaRow);
          bodyStore.put({
            id: chId,
            bookId,
            content: extracted.html
          } satisfies ChapterBodyRecord);
          addedMetas.push(metaRow);
        });

        book.totalChapters = existingTotal + newChapters.length;
        if (options?.lastScrapedChapterUrl) {
          book.lastScrapedChapterUrl = options.lastScrapedChapterUrl;
        }
        bookStore.put(normalizeBook(book));
        resultInfo = {
          bookId,
          addedCount: newChapters.length,
          totalChapters: book.totalChapters,
          addedMetas
        };
      };
      lastReq.onerror = () => reject(lastReq.error);
    };
    bookReq.onerror = () => reject(bookReq.error);

        tx.oncomplete = () => resolve(resultInfo);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm ekleme işlemi iptal edildi.'));
      })
  );
}

export async function getAllBookChapters(bookId: string): Promise<ChapterContent[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterContent[]>((resolve, reject) => {
        const tx = db.transaction(['chapterMeta', 'chapterBodies'], 'readonly');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');

        const metaReq = metaStore.index('bookId').getAll(IDBKeyRange.only(bookId));
        const bodyReq = bodyStore.index('bookId').getAll(IDBKeyRange.only(bookId));

        let metas: ChapterMeta[] = [];
        let bodies: ChapterBodyRecord[] = [];

        metaReq.onsuccess = () => {
          metas = (metaReq.result || []) as ChapterMeta[];
        };
        bodyReq.onsuccess = () => {
          bodies = (bodyReq.result || []) as ChapterBodyRecord[];
        };

        tx.oncomplete = () => {
          const bodyMap = new Map<string, string>();
          for (const b of bodies) {
            bodyMap.set(b.id, b.content);
          }

          const chapters: ChapterContent[] = metas.map((rawMeta) => {
            const meta = normalizeChapterMetaRecord(rawMeta);
            const chId = meta.id || `${bookId}_${meta.index}`;
            const content = bodyMap.get(chId) ?? '';
            return {
              id: chId,
              bookId,
              index: meta.index,
              title: meta.title,
              content,
              status: meta.status,
              translationStatus: meta.translationStatus,
              wordCount: meta.wordCount || countWordsFromHtml(content),
              isTranslated: meta.isTranslated,
              hasOriginalContent: Boolean(meta.hasOriginal),
              translatedAt: meta.translatedAt,
              translationRepairAttempts: meta.translationRepairAttempts,
              translationIssueReason: meta.translationIssueReason,
              originalWordCount: meta.originalWordCount
            };
          });

          chapters.sort((a, b) => a.index - b.index);
          resolve(chapters);
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölümler okunamadı.'));
      })
  );
}

export async function replaceBookChapters(
  bookId: string,
  chapters: Array<{ title: string; content: string; previousIndex?: number }>,
  options?: {
    embeddedImages?: EmbeddedImageAsset[];
  }
): Promise<Book | null> {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    throw new Error('Kitapta en az bir bölüm kalmalıdır.');
  }

  const preparedEmbedded = await prepareEmbeddedImagesWithBytes(options?.embeddedImages);
  const now = Date.now();
  let mirrorProgressToWrite: ReadingProgressRecord | null = null;

  const result = await runWithDbRetry(
    (db) =>
      new Promise<Book | null>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'chapterOriginals', 'readingProgress', 'images'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const progStore = tx.objectStore('readingProgress');
        const imgStore = tx.objectStore('images');

        let updatedBook: Book | null = null;
        let nextProgressRecord: ReadingProgressRecord | null = null;
        const bookReq = bookStore.get(bookId);

        bookReq.onsuccess = () => {
          const book = bookReq.result as Book | undefined;
          if (!book) return;

          const oldMetaReq = metaStore.index('bookId').getAll(IDBKeyRange.only(bookId));
          const oldOrigReq = origStore.index('bookId').getAll(IDBKeyRange.only(bookId));
          const oldMetaKeysReq = metaStore.index('bookId').getAllKeys(IDBKeyRange.only(bookId));
          const oldBodyKeysReq = bodyStore.index('bookId').getAllKeys(IDBKeyRange.only(bookId));
          const oldOrigKeysReq = origStore.index('bookId').getAllKeys(IDBKeyRange.only(bookId));
          const progReq = progStore.get(bookId);

          let oldMetas: ChapterMeta[] = [];
          let oldOrigs: ChapterOriginalRecord[] = [];
          let oldMetaKeys: IDBValidKey[] = [];
          let oldBodyKeys: IDBValidKey[] = [];
          let oldOrigKeys: IDBValidKey[] = [];
          let idbProgress: ReadingProgressRecord | undefined;
          let readsDone = 0;

          const finishReplace = () => {
            readsDone++;
            if (readsDone < 6) return;

            for (const asset of preparedEmbedded) {
              imgStore.put({
                id: asset.id,
                bookId,
                kind: 'epub_image',
                bytes: asset.bytes,
                mimeType: asset.mimeType,
                createdAt: now
              } satisfies ImageRecord);
            }

            const oldMetaByIndex = new Map<number, ChapterMeta>();
            for (const m of oldMetas) {
              oldMetaByIndex.set(m.index, normalizeChapterMetaRecord(m));
            }

            const oldOrigByChId = new Map<string, ChapterOriginalRecord>();
            for (const o of oldOrigs) {
              oldOrigByChId.set(o.id, o);
            }

            // Synchronously delete all previous keys before writing new records
            for (const key of oldMetaKeys) {
              metaStore.delete(key);
            }
            for (const key of oldBodyKeys) {
              bodyStore.delete(key);
            }
            for (const key of oldOrigKeys) {
              origStore.delete(key);
            }

            const prevReadSet = new Set(normalizeReadChapters(book.readChapters, book.totalChapters));
            const nextReadChapters: number[] = [];
            const oldToNewIndex = new Map<number, number>();
            let nextCurrentChapterIndex = Math.min(
              Math.max(0, book.currentChapterIndex || 0),
              chapters.length - 1
            );
            let remappedCurrent = false;

            chapters.forEach((ch, idx) => {
              const chId = `${bookId}_${idx}`;
              const prevMeta =
                typeof ch.previousIndex === 'number'
                  ? oldMetaByIndex.get(ch.previousIndex)
                  : undefined;
              const prevOrig =
                typeof ch.previousIndex === 'number'
                  ? oldOrigByChId.get(`${bookId}_${ch.previousIndex}`)
                  : undefined;

              if (prevOrig) {
                origStore.put({
                  ...prevOrig,
                  id: chId,
                  bookId
                } satisfies ChapterOriginalRecord);
              }

              metaStore.put({
                id: chId,
                bookId,
                index: idx,
                title: ch.title || `Bölüm ${idx + 1}`,
                sourceUrl: prevMeta?.sourceUrl,
                sourceOrder: prevMeta?.sourceOrder,
                status: prevMeta?.status || 'pending',
                translationStatus: prevMeta?.translationStatus || 'pending',
                wordCount: countWordsFromHtml(ch.content || ''),
                isTranslated: Boolean(prevMeta?.isTranslated),
                hasOriginal: Boolean(prevOrig),
                translatedAt: prevMeta?.translatedAt,
                translationRepairAttempts: prevMeta?.translationRepairAttempts || 0,
                translationIssueReason: prevMeta?.translationIssueReason,
                originalWordCount: prevMeta?.originalWordCount
              } satisfies ChapterMeta);

              bodyStore.put({
                id: chId,
                bookId,
                content: ch.content || '<p></p>'
              } satisfies ChapterBodyRecord);

              if (typeof ch.previousIndex === 'number') {
                oldToNewIndex.set(ch.previousIndex, idx);
                if (prevReadSet.has(ch.previousIndex)) {
                  nextReadChapters.push(idx);
                }
                if (!remappedCurrent && ch.previousIndex === book.currentChapterIndex) {
                  nextCurrentChapterIndex = idx;
                  remappedCurrent = true;
                }
              }
            });

            const existingHighlights = normalizeHighlights(book.highlights, book.totalChapters);
            const remappedHighlights: BookHighlight[] = [];
            for (const hl of existingHighlights) {
              const newIdx = oldToNewIndex.get(hl.chapterIndex);
              if (newIdx === undefined) continue;
              remappedHighlights.push({
                ...hl,
                chapterIndex: newIdx,
                chapterTitle: chapters[newIdx]?.title || hl.chapterTitle
              });
            }

            const mirrorOrMem =
              readReadingProgressMirror(bookId) || inMemoryProgressCache.get(bookId) || null;
            const authoritativeExisting = pickAuthoritativeProgress(
              idbProgress ? normalizeReadingProgressRecord({ ...idbProgress, bookId }) : null,
              mirrorOrMem
            ).progress;

            let nextScrollProgress = book.scrollProgress;
            let nextLastParagraphIndex = book.lastParagraphIndex;

            if (authoritativeExisting) {
              const mappedProgIdx = oldToNewIndex.get(authoritativeExisting.chapterIndex);
              const nowTs = Date.now();
              if (mappedProgIdx !== undefined) {
                nextProgressRecord = normalizeReadingProgressRecord({
                  bookId,
                  chapterIndex: mappedProgIdx,
                  chapterId: `${bookId}_${mappedProgIdx}`,
                  paragraphIndex: authoritativeExisting.paragraphIndex,
                  scrollPercent: authoritativeExisting.scrollPercent,
                  chapterTitle:
                    chapters[mappedProgIdx]?.title || authoritativeExisting.chapterTitle,
                  updatedAt: nowTs
                });
              } else {
                const fallbackIdx = Math.min(
                  Math.max(0, authoritativeExisting.chapterIndex),
                  chapters.length - 1
                );
                nextProgressRecord = normalizeReadingProgressRecord({
                  bookId,
                  chapterIndex: fallbackIdx,
                  chapterId: `${bookId}_${fallbackIdx}`,
                  paragraphIndex: 0,
                  scrollPercent: 0,
                  chapterTitle: chapters[fallbackIdx]?.title || `Bölüm ${fallbackIdx + 1}`,
                  updatedAt: nowTs
                });
              }
              progStore.put(nextProgressRecord);
              nextCurrentChapterIndex = nextProgressRecord.chapterIndex;
              nextScrollProgress = nextProgressRecord.scrollPercent;
              nextLastParagraphIndex = nextProgressRecord.paragraphIndex;
            }

            const prevTotalChapters = book.totalChapters || oldMetas.length || 0;
            const lastEditedChapter = chapters[chapters.length - 1];
            const trailingDeletedOrReordered =
              chapters.length < prevTotalChapters ||
              (prevTotalChapters > 0 &&
                lastEditedChapter?.previousIndex !== prevTotalChapters - 1);

            updatedBook = normalizeBook({
              ...book,
              totalChapters: chapters.length,
              currentChapterIndex: nextCurrentChapterIndex,
              scrollProgress: nextScrollProgress,
              lastParagraphIndex: nextLastParagraphIndex,
              readChapters: nextReadChapters,
              highlights: remappedHighlights,
              lastScrapedChapterUrl: trailingDeletedOrReordered
                ? null
                : book.lastScrapedChapterUrl ?? null
            });
            bookStore.put(updatedBook);
          };

          oldMetaReq.onsuccess = () => {
            oldMetas = (oldMetaReq.result || []) as ChapterMeta[];
            finishReplace();
          };
          oldOrigReq.onsuccess = () => {
            oldOrigs = (oldOrigReq.result || []) as ChapterOriginalRecord[];
            finishReplace();
          };
          oldMetaKeysReq.onsuccess = () => {
            oldMetaKeys = oldMetaKeysReq.result || [];
            finishReplace();
          };
          oldBodyKeysReq.onsuccess = () => {
            oldBodyKeys = oldBodyKeysReq.result || [];
            finishReplace();
          };
          oldOrigKeysReq.onsuccess = () => {
            oldOrigKeys = oldOrigKeysReq.result || [];
            finishReplace();
          };
          progReq.onsuccess = () => {
            idbProgress = progReq.result as ReadingProgressRecord | undefined;
            finishReplace();
          };
        };
        bookReq.onerror = () => reject(bookReq.error);

        tx.oncomplete = () => {
          mirrorProgressToWrite = nextProgressRecord;
          resolve(updatedBook);
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm değişiklikleri kaydedilemedi.'));
      })
  );

  if (mirrorProgressToWrite) {
    writeReadingProgressMirror(mirrorProgressToWrite);
  }
  return result;
}

export async function restoreBookEntry(
  book: Book & { coverBase64?: string | null },
  chapters: Array<{ index: number; title: string; content: string }>,
  targetBookIdOverride?: string,
  options?: {
    coverBase64?: string | null;
  }
): Promise<'added' | 'updated'> {
  if (!book || !book.id) {
    throw new Error('Yedekte geçersiz kitap kaydı var.');
  }
  if (!Array.isArray(chapters) || chapters.length === 0) {
    throw new Error(`"${book.title}" için bölüm verisi bulunamadı.`);
  }

  const effectiveId = targetBookIdOverride || book.id;
  const sortedChapters = [...chapters].sort((a, b) => a.index - b.index);
  const explicitCoverBase64 = options?.coverBase64 ?? book.coverBase64 ?? null;

  const coverResolved = await prepareCoverForStorage({
    ...book,
    id: effectiveId,
    coverBase64: explicitCoverBase64
  });
  const backupHasCover = Boolean(coverResolved.coverRecord || coverResolved.coverUrl);

  let generatedFallbackCoverRecord: ImageRecord | null = null;
  if (!backupHasCover) {
    const autoDataUrl = generateAutoCoverDataUrl(
      book.title,
      book.author || 'Bilinmeyen Yazar'
    );
    if (autoDataUrl) {
      const convertedAuto = dataUrlToBlob(autoDataUrl);
      if (convertedAuto) {
        generatedFallbackCoverRecord = {
          id: `cover_${effectiveId}`,
          bookId: effectiveId,
          kind: 'cover',
          bytes: convertedAuto.bytes,
          mimeType: convertedAuto.mimeType,
          createdAt: Date.now()
        };
      }
    }
  }

  const now = Date.now();
  const outcome = await runWithDbRetry(
    (db) =>
      new Promise<'added' | 'updated'>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'chapterOriginals', 'images'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const imgStore = tx.objectStore('images');

        let resultOutcome: 'added' | 'updated' = 'added';
        const existingReq = bookStore.get(effectiveId);

        existingReq.onsuccess = () => {
          const existingBook = existingReq.result as Book | undefined;
          const exists = Boolean(existingBook);
          resultOutcome = exists ? 'updated' : 'added';

          const preserveExistingCover =
            exists &&
            !backupHasCover &&
            Boolean(existingBook?.coverImageId || existingBook?.cover);
          const preserveCoverId = preserveExistingCover
            ? existingBook?.coverImageId || `cover_${effectiveId}`
            : null;

          const writeRestoredBookAndChapters = () => {
            let finalCoverUrl: string | null = null;
            let finalCoverImageId: string | null = null;

            if (coverResolved.coverRecord) {
              imgStore.put(coverResolved.coverRecord);
              finalCoverUrl = null;
              finalCoverImageId = coverResolved.coverImageId;
            } else if (backupHasCover) {
              finalCoverUrl = coverResolved.coverUrl;
              finalCoverImageId = null;
            } else if (preserveExistingCover) {
              finalCoverUrl = existingBook?.cover ?? null;
              finalCoverImageId = existingBook?.coverImageId ?? null;
            } else if (generatedFallbackCoverRecord) {
              imgStore.put(generatedFallbackCoverRecord);
              finalCoverUrl = null;
              finalCoverImageId = generatedFallbackCoverRecord.id;
            }

            const normalizedBook = normalizeBook({
              ...book,
              id: effectiveId,
              addedAt: exists
                ? existingBook?.addedAt ?? book.addedAt ?? book.createdAt ?? now
                : book.addedAt ?? book.createdAt ?? now,
              lastActivityAt: exists
                ? Math.max(existingBook?.lastActivityAt || 0, book.lastActivityAt || 0) ||
                  undefined
                : book.lastActivityAt ??
                  (typeof book.lastReadAt === 'number' ? book.lastReadAt : undefined) ??
                  now,
              cover: finalCoverUrl,
              coverImage: undefined,
              coverImageId: finalCoverImageId,
              totalChapters: sortedChapters.length
            });
            delete (normalizedBook as Book & { coverBase64?: unknown }).coverBase64;

            let inlineImgSeq = 0;
            sortedChapters.forEach((ch, idx) => {
              const chRec = ch as {
                index: number;
                title: string;
                content: string;
                translationStatus?: 'pending' | 'translated' | 'faulty';
                translatedAt?: number;
                translationRepairAttempts?: number;
                translationIssueReason?: string;
                originalWordCount?: number;
              };
              const chId = `${effectiveId}_${idx}`;
              const extracted = extractEmbeddedImagesFromHtml(
                effectiveId,
                chRec.content || '<p></p>',
                inlineImgSeq
              );
              inlineImgSeq += extracted.images.length;

              for (const asset of extracted.images) {
                imgStore.put({
                  id: asset.id,
                  bookId: effectiveId,
                  kind: 'epub_image',
                  bytes: asset.bytes,
                  blob: asset.bytes ? undefined : asset.blob,
                  mimeType: asset.mimeType,
                  createdAt: now
                } satisfies ImageRecord);
              }

              const status: ChapterTranslationStatus =
                chRec.translationStatus === 'translated'
                  ? 'translated'
                  : chRec.translationStatus === 'faulty'
                  ? 'faulty'
                  : 'pending';

              metaStore.put({
                id: chId,
                bookId: effectiveId,
                index: idx,
                title: chRec.title || `Bölüm ${idx + 1}`,
                status,
                translationStatus: status,
                wordCount: countWordsFromHtml(extracted.html),
                isTranslated: status === 'translated',
                hasOriginal: false,
                translatedAt: chRec.translatedAt,
                translationRepairAttempts: chRec.translationRepairAttempts || 0,
                translationIssueReason: chRec.translationIssueReason,
                originalWordCount: chRec.originalWordCount
              } satisfies ChapterMeta);

              bodyStore.put({
                id: chId,
                bookId: effectiveId,
                content: extracted.html
              } satisfies ChapterBodyRecord);
            });

            bookStore.put(normalizedBook);
          };

          if (!exists) {
            writeRestoredBookAndChapters();
            return;
          }

          const oldMetaKeysReq = metaStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));
          const oldBodyKeysReq = bodyStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));
          const oldOrigKeysReq = origStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));
          const oldImgKeysReq = imgStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));

          let oldMetaKeys: IDBValidKey[] = [];
          let oldBodyKeys: IDBValidKey[] = [];
          let oldOrigKeys: IDBValidKey[] = [];
          let oldImgKeys: IDBValidKey[] = [];
          let keyReadsDone = 0;

          const finishKeyReads = () => {
            keyReadsDone++;
            if (keyReadsDone < 4) return;

            for (const key of oldMetaKeys) {
              metaStore.delete(key);
            }
            for (const key of oldBodyKeys) {
              bodyStore.delete(key);
            }
            for (const key of oldOrigKeys) {
              origStore.delete(key);
            }
            for (const key of oldImgKeys) {
              const keyStr = String(key);
              if (
                preserveCoverId &&
                (keyStr === preserveCoverId || keyStr === `cover_${effectiveId}`)
              ) {
                continue;
              }
              imgStore.delete(key);
            }

            writeRestoredBookAndChapters();
          };

          oldMetaKeysReq.onsuccess = () => {
            oldMetaKeys = oldMetaKeysReq.result || [];
            finishKeyReads();
          };
          oldBodyKeysReq.onsuccess = () => {
            oldBodyKeys = oldBodyKeysReq.result || [];
            finishKeyReads();
          };
          oldOrigKeysReq.onsuccess = () => {
            oldOrigKeys = oldOrigKeysReq.result || [];
            finishKeyReads();
          };
          oldImgKeysReq.onsuccess = () => {
            oldImgKeys = oldImgKeysReq.result || [];
            finishKeyReads();
          };
        };
        existingReq.onerror = () => reject(existingReq.error);

        tx.oncomplete = () => resolve(resultOutcome);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Yedek geri yükleme işlemi iptal edildi.'));
      })
  );

  notifyBookCoverChanged(effectiveId);
  return outcome;
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return false;
  }
  try {
    if (typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore unsupported environments
  }
  return false;
}

export async function getStorageOverview(): Promise<StorageOverview> {
  let persisted: boolean | null = null;
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  const supported = typeof navigator !== 'undefined' && Boolean(navigator.storage);

  if (supported) {
    try {
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
    } catch {
      persisted = null;
    }

    try {
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        usageBytes = typeof est.usage === 'number' ? est.usage : null;
        quotaBytes = typeof est.quota === 'number' ? est.quota : null;
      }
    } catch {
      // Ignore estimate errors
    }
  }

  const bookMap = new Map<string, BookStorageBreakdown>();
  const ensureEntry = (bookId: string): BookStorageBreakdown => {
    let existing = bookMap.get(bookId);
    if (!existing) {
      existing = {
        bookId,
        title: 'Bilinmeyen Kitap',
        chapterCount: 0,
        totalBytes: 0,
        metaBytes: 0,
        bodyBytes: 0,
        originalBytes: 0,
        imageBytes: 0
      };
      bookMap.set(bookId, existing);
    }
    return existing;
  };

  const hiddenBookIds = new Set<string>();
  // Scan the 5 object stores sequentially (one cursor/store active at a time) to keep peak RAM low
  const bookStats = await runWithDbRetry(
    (db) =>
      new Promise<Map<string, { title: string; metaBytes: number; isHidden: boolean }>>(
        (resolve, reject) => {
          const local = new Map<string, { title: string; metaBytes: number; isHidden: boolean }>();
          const tx = db.transaction('books', 'readonly');
          const req = tx.objectStore('books').openCursor();
          req.onsuccess = (ev) => {
            const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
            if (!cursor) return;
            const b = cursor.value as Book | null | undefined;
            if (b && typeof b === 'object' && b.id) {
              const isHidden = Boolean(b.isHidden);
              let metaBytes = 0;
              try {
                metaBytes = getUtf8ByteLength(JSON.stringify(b));
              } catch {
                // Ignore non-serializable legacy fields
              }
              const prev = local.get(b.id);
              local.set(b.id, {
                title: b.title || prev?.title || 'Adsız Kitap',
                metaBytes: (prev?.metaBytes || 0) + metaBytes,
                isHidden: isHidden || Boolean(prev?.isHidden)
              });
            }
            cursor.continue();
          };
          req.onerror = () => reject(req.error);
          tx.oncomplete = () => resolve(local);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('Depolama bilgisi okunamadı.'));
        }
      )
  );
  for (const [bookId, info] of bookStats) {
    if (info.isHidden) {
      hiddenBookIds.add(bookId);
      continue;
    }
    const entry = ensureEntry(bookId);
    entry.title = info.title;
    entry.metaBytes += info.metaBytes;
  }

  const metaStats = await runWithDbRetry(
    (db) =>
      new Promise<Map<string, { chapterCount: number; metaBytes: number }>>((resolve, reject) => {
        const local = new Map<string, { chapterCount: number; metaBytes: number }>();
        const tx = db.transaction('chapterMeta', 'readonly');
        const req = tx.objectStore('chapterMeta').openCursor();
        req.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const m = cursor.value as ChapterMeta | null | undefined;
          if (m && typeof m === 'object' && m.bookId) {
            let metaBytes = 0;
            try {
              metaBytes = getUtf8ByteLength(JSON.stringify(m));
            } catch {
              // Ignore non-serializable legacy fields
            }
            const prev = local.get(m.bookId);
            if (prev) {
              prev.chapterCount += 1;
              prev.metaBytes += metaBytes;
            } else {
              local.set(m.bookId, { chapterCount: 1, metaBytes });
            }
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => resolve(local);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Depolama bilgisi okunamadı.'));
      })
  );
  for (const [bookId, info] of metaStats) {
    const entry = ensureEntry(bookId);
    entry.chapterCount += info.chapterCount;
    entry.metaBytes += info.metaBytes;
  }

  const bodyStats = await runWithDbRetry(
    (db) =>
      new Promise<Map<string, number>>((resolve, reject) => {
        const local = new Map<string, number>();
        const tx = db.transaction('chapterBodies', 'readonly');
        const req = tx.objectStore('chapterBodies').openCursor();
        req.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const b = cursor.value as ChapterBodyRecord | null | undefined;
          if (b && typeof b === 'object' && b.bookId) {
            const bytes = getUtf8ByteLength(typeof b.content === 'string' ? b.content : '');
            local.set(b.bookId, (local.get(b.bookId) || 0) + bytes);
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => resolve(local);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Depolama bilgisi okunamadı.'));
      })
  );
  for (const [bookId, bytes] of bodyStats) {
    ensureEntry(bookId).bodyBytes += bytes;
  }

  const origStats = await runWithDbRetry(
    (db) =>
      new Promise<Map<string, number>>((resolve, reject) => {
        const local = new Map<string, number>();
        const tx = db.transaction('chapterOriginals', 'readonly');
        const req = tx.objectStore('chapterOriginals').openCursor();
        req.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const o = cursor.value as ChapterOriginalRecord | null | undefined;
          if (o && typeof o === 'object' && o.bookId) {
            const bytes =
              getUtf8ByteLength(typeof o.originalContent === 'string' ? o.originalContent : '') +
              getUtf8ByteLength(typeof o.originalTitle === 'string' ? o.originalTitle : '');
            local.set(o.bookId, (local.get(o.bookId) || 0) + bytes);
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => resolve(local);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Depolama bilgisi okunamadı.'));
      })
  );
  for (const [bookId, bytes] of origStats) {
    ensureEntry(bookId).originalBytes += bytes;
  }

  const imgStats = await runWithDbRetry(
    (db) =>
      new Promise<Map<string, number>>((resolve, reject) => {
        const local = new Map<string, number>();
        const tx = db.transaction('images', 'readonly');
        const req = tx.objectStore('images').openCursor();
        req.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const img = cursor.value as ImageRecord | null | undefined;
          if (img && typeof img === 'object' && img.bookId) {
            const bytes = img.bytes?.byteLength || img.blob?.size || 0;
            local.set(img.bookId, (local.get(img.bookId) || 0) + bytes);
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => resolve(local);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Depolama bilgisi okunamadı.'));
      })
  );
  for (const [bookId, bytes] of imgStats) {
    ensureEntry(bookId).imageBytes += bytes;
  }

  let appCalculatedBytes = 0;
  const perBook: BookStorageBreakdown[] = [];
  for (const entry of bookMap.values()) {
    if (hiddenBookIds.has(entry.bookId)) continue;
    entry.totalBytes =
      entry.metaBytes + entry.bodyBytes + entry.originalBytes + entry.imageBytes;
    appCalculatedBytes += entry.totalBytes;
    perBook.push(entry);
  }
  perBook.sort((a, b) => b.totalBytes - a.totalBytes);
  return {
    supported,
    persisted,
    usageBytes,
    quotaBytes,
    appCalculatedBytes,
    perBook
  };
}

export interface SavedBackupDirectoryRecord {
  id: 'primary_backup_dir';
  handle: FileSystemDirectoryHandleLike;
  folderName: string;
  updatedAt: number;
}

export async function saveBackupDirectoryHandle(
  handle: FileSystemDirectoryHandleLike,
  folderName: string
): Promise<void> {
  return runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction('backupTargets', 'readwrite');
        tx.objectStore('backupTargets').put({
          id: 'primary_backup_dir',
          handle,
          folderName: folderName || handle.name || 'Yedek Klasörü',
          updatedAt: Date.now()
        } satisfies SavedBackupDirectoryRecord);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Klasör bağlantısı kaydedilemedi.'));
      })
  );
}

export async function getBackupDirectoryHandle(): Promise<SavedBackupDirectoryRecord | null> {
  return runWithDbRetry(
    (db) =>
      new Promise<SavedBackupDirectoryRecord | null>((resolve, reject) => {
        const tx = db.transaction('backupTargets', 'readonly');
        const req = tx.objectStore('backupTargets').get('primary_backup_dir');
        req.onsuccess = () => {
          resolve((req.result as SavedBackupDirectoryRecord | undefined) || null);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Klasör bağlantısı okunamadı.'));
      })
  );
}

export async function clearBackupDirectoryHandle(): Promise<void> {
  return runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction('backupTargets', 'readwrite');
        tx.objectStore('backupTargets').delete('primary_backup_dir');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Klasör bağlantısı silinemedi.'));
      })
  );
}

export async function saveDownloadJob(job: DownloadJobRecord): Promise<void> {
  return runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction('jobs', 'readwrite');
        tx.objectStore('jobs').put(job);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('İndirme görevi kaydedilemedi.'));
      })
  );
}

export async function getDownloadJob(jobId: string): Promise<DownloadJobRecord | undefined> {
  return runWithDbRetry(
    (db) =>
      new Promise<DownloadJobRecord | undefined>((resolve, reject) => {
        const tx = db.transaction('jobs', 'readonly');
        const req = tx.objectStore('jobs').get(jobId);
        req.onsuccess = () => resolve(req.result as DownloadJobRecord | undefined);
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('İndirme görevi okunamadı.'));
      })
  );
}

export async function getAllDownloadJobs(): Promise<DownloadJobRecord[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<DownloadJobRecord[]>((resolve, reject) => {
        const tx = db.transaction('jobs', 'readonly');
        const req = tx.objectStore('jobs').getAll();
        req.onsuccess = () => {
          const list = (req.result || []) as DownloadJobRecord[];
          list.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
          resolve(list);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('İndirme görevleri okunamadı.'));
      })
  );
}

export async function getDownloadJobsByBookId(bookId: string): Promise<DownloadJobRecord[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<DownloadJobRecord[]>((resolve, reject) => {
        const tx = db.transaction('jobs', 'readonly');
        const req = tx.objectStore('jobs').index('bookId').getAll(IDBKeyRange.only(bookId));
        req.onsuccess = () => {
          const list = (req.result || []) as DownloadJobRecord[];
          list.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
          resolve(list);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Kitap indirme görevleri okunamadı.'));
      })
  );
}

export async function deleteDownloadJob(jobId: string): Promise<void> {
  return runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction('jobs', 'readwrite');
        tx.objectStore('jobs').delete(jobId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('İndirme görevi silinemedi.'));
      })
  );
}

export async function upsertScrapedChapterAtIndex(params: {
  bookId: string;
  chapterIndex: number;
  title: string;
  content: string;
  sourceUrl?: string | null;
  sourceOrder?: number;
  ensureBook?: Book;
}): Promise<{
  bookId: string;
  created: boolean;
  totalChapters: number;
  addedMeta: ChapterMeta;
} | null> {
  const coverResolved = params.ensureBook
    ? await prepareCoverForStorage(params.ensureBook)
    : null;
  const now = Date.now();
  const chId = `${params.bookId}_${params.chapterIndex}`;

  const result = await runWithDbRetry(
    (db) =>
      new Promise<{
        bookId: string;
        created: boolean;
        totalChapters: number;
        addedMeta: ChapterMeta;
      } | null>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'chapterOriginals', 'images'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const imgStore = tx.objectStore('images');

        let resultInfo: {
          bookId: string;
          created: boolean;
          totalChapters: number;
          addedMeta: ChapterMeta;
        } | null = null;

        const bookReq = bookStore.get(params.bookId);
        bookReq.onsuccess = () => {
          const existingBook = bookReq.result as Book | undefined;
          let targetBook: Book | undefined = existingBook;
          let created = false;

          if (!targetBook) {
            if (!params.ensureBook || !coverResolved) {
              return;
            }
            created = true;
            if (coverResolved.coverRecord) {
              imgStore.put(coverResolved.coverRecord);
            }
            targetBook = normalizeBook({
              ...params.ensureBook,
              addedAt: params.ensureBook.addedAt ?? now,
              lastActivityAt: params.ensureBook.lastActivityAt ?? now,
              cover: coverResolved.coverUrl,
              coverImage: undefined,
              coverImageId: coverResolved.coverImageId
            });
          }

          const extracted = extractEmbeddedImagesFromHtml(
            params.bookId,
            params.content || '',
            params.chapterIndex * 10
          );
          for (const asset of extracted.images) {
            imgStore.put({
              id: asset.id,
              bookId: params.bookId,
              kind: 'epub_image',
              bytes: asset.bytes,
              blob: asset.bytes ? undefined : asset.blob,
              mimeType: asset.mimeType,
              createdAt: now
            } satisfies ImageRecord);
          }

          const metaRow: ChapterMeta = {
            id: chId,
            bookId: params.bookId,
            index: params.chapterIndex,
            title: params.title || `Bölüm ${params.chapterIndex + 1}`,
            sourceUrl: params.sourceUrl || undefined,
            sourceOrder:
              typeof params.sourceOrder === 'number'
                ? params.sourceOrder
                : params.chapterIndex,
            status: 'pending',
            translationStatus: 'pending',
            wordCount: countWordsFromHtml(extracted.html),
            isTranslated: false,
            hasOriginal: false,
            translationRepairAttempts: 0
          };

          metaStore.put(metaRow);
          bodyStore.put({
            id: chId,
            bookId: params.bookId,
            content: extracted.html
          } satisfies ChapterBodyRecord);
          origStore.delete(chId);

          const countReq = metaStore.index('bookId').count(IDBKeyRange.only(params.bookId));
          countReq.onsuccess = () => {
            if (!targetBook) return;
            const actualCount = Math.max(
              existingBook?.totalChapters || 0,
              1,
              Number(countReq.result) || 1
            );
            const updatedTarget = normalizeBook({
              ...targetBook,
              totalChapters: actualCount,
              lastScrapedChapterUrl: params.sourceUrl
                ? params.sourceUrl
                : targetBook.lastScrapedChapterUrl
            });
            bookStore.put(updatedTarget);
            resultInfo = {
              bookId: params.bookId,
              created,
              totalChapters: actualCount,
              addedMeta: metaRow
            };
          };
          countReq.onerror = () => reject(countReq.error);
        };
        bookReq.onerror = () => reject(bookReq.error);

        tx.oncomplete = () => resolve(resultInfo);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm kaydedilemedi.'));
      })
  );

  if (result?.created) {
    notifyBookCoverChanged(params.bookId);
  }
  return result;
}

export async function upsertScrapedChaptersBatch(params: {
  bookId: string;
  chapters: Array<{
    chapterIndex: number;
    title: string;
    content: string;
    sourceUrl?: string | null;
    sourceOrder?: number;
  }>;
  ensureBook?: Book;
}): Promise<{
  bookId: string;
  created: boolean;
  totalChapters: number;
  addedMetas: ChapterMeta[];
} | null> {
  if (!params.chapters || params.chapters.length === 0) return null;

  const coverResolved = params.ensureBook
    ? await prepareCoverForStorage(params.ensureBook)
    : null;
  const now = Date.now();

  const result = await runWithDbRetry(
    (db) =>
      new Promise<{
        bookId: string;
        created: boolean;
        totalChapters: number;
        addedMetas: ChapterMeta[];
      } | null>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'chapterOriginals', 'images'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const imgStore = tx.objectStore('images');

        let resultInfo: {
          bookId: string;
          created: boolean;
          totalChapters: number;
          addedMetas: ChapterMeta[];
        } | null = null;

        const bookReq = bookStore.get(params.bookId);
        bookReq.onsuccess = () => {
          const existingBook = bookReq.result as Book | undefined;
          let targetBook: Book | undefined = existingBook;
          let created = false;

          if (!targetBook) {
            if (!params.ensureBook || !coverResolved) {
              return;
            }
            created = true;
            if (coverResolved.coverRecord) {
              imgStore.put(coverResolved.coverRecord);
            }
            targetBook = normalizeBook({
              ...params.ensureBook,
              addedAt: params.ensureBook.addedAt ?? now,
              lastActivityAt: params.ensureBook.lastActivityAt ?? now,
              cover: coverResolved.coverUrl,
              coverImage: undefined,
              coverImageId: coverResolved.coverImageId
            });
          }

          const addedMetas: ChapterMeta[] = [];
          let latestSourceUrl = targetBook.lastScrapedChapterUrl || null;

          for (const ch of params.chapters) {
            const chId = `${params.bookId}_${ch.chapterIndex}`;
            const extracted = extractEmbeddedImagesFromHtml(
              params.bookId,
              ch.content || '',
              ch.chapterIndex * 10
            );
            for (const asset of extracted.images) {
              imgStore.put({
                id: asset.id,
                bookId: params.bookId,
                kind: 'epub_image',
                bytes: asset.bytes,
                blob: asset.bytes ? undefined : asset.blob,
                mimeType: asset.mimeType,
                createdAt: now
              } satisfies ImageRecord);
            }

            const metaRow: ChapterMeta = {
              id: chId,
              bookId: params.bookId,
              index: ch.chapterIndex,
              title: ch.title || `Bölüm ${ch.chapterIndex + 1}`,
              sourceUrl: ch.sourceUrl || undefined,
              sourceOrder:
                typeof ch.sourceOrder === 'number' ? ch.sourceOrder : ch.chapterIndex,
              status: 'pending',
              translationStatus: 'pending',
              wordCount: countWordsFromHtml(extracted.html),
              isTranslated: false,
              hasOriginal: false,
              translationRepairAttempts: 0
            };

            metaStore.put(metaRow);
            bodyStore.put({
              id: chId,
              bookId: params.bookId,
              content: extracted.html
            } satisfies ChapterBodyRecord);
            origStore.delete(chId);
            addedMetas.push(metaRow);
            if (ch.sourceUrl) latestSourceUrl = ch.sourceUrl;
          }

          const countReq = metaStore.index('bookId').count(IDBKeyRange.only(params.bookId));
          countReq.onsuccess = () => {
            if (!targetBook) return;
            const actualCount = Math.max(
              existingBook?.totalChapters || 0,
              addedMetas.length,
              Number(countReq.result) || addedMetas.length
            );
            const updatedTarget = normalizeBook({
              ...targetBook,
              totalChapters: actualCount,
              lastScrapedChapterUrl: latestSourceUrl
            });
            bookStore.put(updatedTarget);
            resultInfo = {
              bookId: params.bookId,
              created,
              totalChapters: actualCount,
              addedMetas
            };
          };
          countReq.onerror = () => reject(countReq.error);
        };
        bookReq.onerror = () => reject(bookReq.error);

        tx.oncomplete = () => resolve(resultInfo);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölümler toplu kaydedilemedi.'));
      })
  );

  if (result?.created) {
    notifyBookCoverChanged(params.bookId);
  }
  return result;
}

function normalizeUrlForDbCompare(url: string): string {
  const cleaned = url.trim().replace(/\s+/g, '');
  if (!cleaned) return '';
  try {
    const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    const u = new URL(withScheme);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
    const search = u.search ? u.search.toLowerCase() : '';
    return `${host}${pathname}${search}`;
  } catch {
    return cleaned
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

export function isChapterBodyEmptyOrCorrupt(contentHtml: string | undefined | null): boolean {
  if (!contentHtml || typeof contentHtml !== 'string') return true;
  if (/<img\b/i.test(contentHtml)) return false;
  const plain = contentHtml
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length < 5) return true;
  if (
    plain.length < 240 &&
    /(\[bölüm alınamadı\]|\[içerik alınamadı\]|bölüm içeriği alınamadı|bu bölümün içeriği alınamadı|scrape-error)/i.test(
      plain
    )
  ) {
    return true;
  }
  return false;
}

export async function getBookChapterAuditList(bookId: string): Promise<{
  chapters: ChapterMeta[];
  emptyIndices: Set<number>;
}> {
  return runWithDbRetry(
    (db) =>
      new Promise<{ chapters: ChapterMeta[]; emptyIndices: Set<number> }>((resolve, reject) => {
        const tx = db.transaction(['chapterMeta', 'chapterBodies'], 'readonly');
        const metaReq = tx
          .objectStore('chapterMeta')
          .index('bookId')
          .getAll(IDBKeyRange.only(bookId));
        const bodyReq = tx
          .objectStore('chapterBodies')
          .index('bookId')
          .getAll(IDBKeyRange.only(bookId));

        let metas: ChapterMeta[] = [];
        let bodies: ChapterBodyRecord[] = [];
        let done = 0;

        const finish = () => {
          done++;
          if (done < 2) return;
          const bodyById = new Map<string, ChapterBodyRecord>();
          for (const b of bodies) {
            bodyById.set(b.id, b);
          }
          const chapters = metas
            .map((row) => normalizeChapterMetaRecord(row))
            .sort((a, b) => a.index - b.index);
          const emptyIndices = new Set<number>();
          for (const ch of chapters) {
            const chId = ch.id || `${bookId}_${ch.index}`;
            const body = bodyById.get(chId);
            if (!body || isChapterBodyEmptyOrCorrupt(body.content)) {
              emptyIndices.add(ch.index);
            }
          }
          resolve({ chapters, emptyIndices });
        };

        metaReq.onsuccess = () => {
          metas = (metaReq.result || []) as ChapterMeta[];
          finish();
        };
        bodyReq.onsuccess = () => {
          bodies = (bodyReq.result || []) as ChapterBodyRecord[];
          finish();
        };
        metaReq.onerror = () => reject(metaReq.error);
        bodyReq.onerror = () => reject(bodyReq.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm denetimi yapılamadı.'));
      })
  );
}

export async function upsertOrderedMissingChaptersBatch(params: {
  bookId: string;
  chapters: Array<{
    title: string;
    content: string;
    sourceUrl?: string | null;
    sourceOrder?: number;
  }>;
  tocOrderByUrl?: Record<string, number>;
  tocOrderByNumber?: Record<number, number>;
}): Promise<{
  bookId: string;
  created: boolean;
  totalChapters: number;
  addedMetas: ChapterMeta[];
  reordered: boolean;
  remappedCurrentChapterIndex?: number;
} | null> {
  if (!params.chapters || params.chapters.length === 0) return null;

  const now = Date.now();
  let mirrorProgressToWrite: ReadingProgressRecord | null = null;

  const result = await runWithDbRetry(
    (db) =>
      new Promise<{
        bookId: string;
        created: boolean;
        totalChapters: number;
        addedMetas: ChapterMeta[];
        reordered: boolean;
        remappedCurrentChapterIndex?: number;
      } | null>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'chapterOriginals', 'images', 'readingProgress'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const imgStore = tx.objectStore('images');
        const progStore = tx.objectStore('readingProgress');

        let resultInfo: {
          bookId: string;
          created: boolean;
          totalChapters: number;
          addedMetas: ChapterMeta[];
          reordered: boolean;
          remappedCurrentChapterIndex?: number;
        } | null = null;
        let nextProgressRecord: ReadingProgressRecord | null = null;

        const bookReq = bookStore.get(params.bookId);
        bookReq.onsuccess = () => {
          const book = bookReq.result as Book | undefined;
          if (!book) return;

          // Only load lightweight chapterMeta + readingProgress up front; NEVER getAll chapterBodies/chapterOriginals!
          const oldMetaReq = metaStore.index('bookId').getAll(IDBKeyRange.only(params.bookId));
          const progReq = progStore.get(params.bookId);

          let oldMetas: ChapterMeta[] = [];
          let idbProgress: ReadingProgressRecord | undefined;
          let initialReadsDone = 0;

          const startPlanMerge = () => {
            initialReadsDone++;
            if (initialReadsDone < 2) return;

            const sortedOldMetas = oldMetas
              .map((m) => normalizeChapterMetaRecord(m))
              .sort((a, b) => a.index - b.index);

            const tocOrderByUrl = params.tocOrderByUrl || {};
            const tocOrderByNumber = params.tocOrderByNumber || {};

            type ExistingSlot = {
              kind: 'existing';
              oldIndex: number;
              oldId: string;
              meta: ChapterMeta;
              knownOrder: number | undefined;
              effectiveOrder: number;
              repaired?: boolean;
              repairedBodyContent?: string;
              backfilled?: boolean;
            };

            type NewSlot = {
              kind: 'new';
              incomingIdx: number;
              title: string;
              bodyContent: string;
              sourceUrl?: string;
              sourceOrder?: number;
              effectiveOrder: number;
            };

            type SlotEntry = ExistingSlot | NewSlot;

            const existingSlots: ExistingSlot[] = sortedOldMetas.map((meta) => {
              const oldId = meta.id || `${params.bookId}_${meta.index}`;
              let knownOrder: number | undefined;
              const normUrl = meta.sourceUrl ? normalizeUrlForDbCompare(meta.sourceUrl) : '';
              if (normUrl && typeof tocOrderByUrl[normUrl] === 'number') {
                knownOrder = tocOrderByUrl[normUrl];
              } else if (typeof meta.sourceOrder === 'number' && Number.isFinite(meta.sourceOrder)) {
                knownOrder = meta.sourceOrder;
              } else {
                const num = extractChapterNumberFromTitle(meta.title || '');
                if (num !== null && typeof tocOrderByNumber[num] === 'number') {
                  knownOrder = tocOrderByNumber[num];
                }
              }

              const backfilled = knownOrder !== undefined && meta.sourceOrder !== knownOrder;

              return {
                kind: 'existing',
                oldIndex: meta.index,
                oldId,
                meta: backfilled ? { ...meta, sourceOrder: knownOrder } : meta,
                knownOrder,
                effectiveOrder: knownOrder ?? meta.index,
                backfilled
              };
            });

            // O(N) monotonic anchoring for legacy slots lacking knownOrder
            const nExisting = existingSlots.length;
            const prevKnown = new Int32Array(nExisting);
            const nextKnown = new Int32Array(nExisting);
            let lastKnown = -1;
            for (let i = 0; i < nExisting; i++) {
              if (existingSlots[i].knownOrder !== undefined) lastKnown = i;
              prevKnown[i] = lastKnown;
            }
            let upcomingKnown = -1;
            for (let i = nExisting - 1; i >= 0; i--) {
              if (existingSlots[i].knownOrder !== undefined) upcomingKnown = i;
              nextKnown[i] = upcomingKnown;
            }
            for (let i = 0; i < nExisting; i++) {
              if (existingSlots[i].knownOrder !== undefined) continue;
              const prevIdx = prevKnown[i];
              const nextIdx = nextKnown[i];
              if (prevIdx >= 0 && nextIdx >= 0) {
                const prevOrder = existingSlots[prevIdx].knownOrder!;
                const nextOrder = existingSlots[nextIdx].knownOrder!;
                existingSlots[i].effectiveOrder =
                  prevOrder + ((nextOrder - prevOrder) * (i - prevIdx)) / (nextIdx - prevIdx);
              } else if (prevIdx >= 0) {
                existingSlots[i].effectiveOrder =
                  existingSlots[prevIdx].knownOrder! + (i - prevIdx);
              } else if (nextIdx >= 0) {
                existingSlots[i].effectiveOrder =
                  existingSlots[nextIdx].knownOrder! - (nextIdx - i);
              } else {
                existingSlots[i].effectiveOrder = i;
              }
            }

            // Pre-build O(1) lookup maps once before looping incoming chapters
            const urlMap = new Map<string, ExistingSlot>();
            const orderMap = new Map<number, ExistingSlot>();
            const numberMap = new Map<number, ExistingSlot>();

            for (const slot of existingSlots) {
              const sNormUrl = slot.meta.sourceUrl
                ? normalizeUrlForDbCompare(slot.meta.sourceUrl)
                : '';
              if (sNormUrl && !urlMap.has(sNormUrl)) {
                urlMap.set(sNormUrl, slot);
              }
              if (slot.knownOrder !== undefined && !orderMap.has(slot.knownOrder)) {
                orderMap.set(slot.knownOrder, slot);
              }
              const sNum = extractChapterNumberFromTitle(slot.meta.title || '');
              if (sNum !== null && !numberMap.has(sNum)) {
                numberMap.set(sNum, slot);
              }
            }

            type PreparedIncoming = {
              inc: (typeof params.chapters)[number];
              incIdx: number;
              incNormUrl: string;
              incOrder: number | undefined;
              matchedSlot: ExistingSlot | undefined;
            };

            const preparedIncoming: PreparedIncoming[] = params.chapters.map((inc, incIdx) => {
              const incNormUrl = inc.sourceUrl ? normalizeUrlForDbCompare(inc.sourceUrl) : '';
              const incOrder =
                typeof inc.sourceOrder === 'number' && Number.isFinite(inc.sourceOrder)
                  ? inc.sourceOrder
                  : incNormUrl && typeof tocOrderByUrl[incNormUrl] === 'number'
                  ? tocOrderByUrl[incNormUrl]
                  : undefined;
              const incNum = extractChapterNumberFromTitle(inc.title || '');

              let matchedSlot: ExistingSlot | undefined;
              if (incNormUrl) {
                matchedSlot = urlMap.get(incNormUrl);
              }
              if (!matchedSlot && incOrder !== undefined) {
                matchedSlot = orderMap.get(incOrder);
              }
              if (!matchedSlot && incNum !== null && typeof tocOrderByNumber[incNum] === 'number') {
                matchedSlot = numberMap.get(incNum);
              }

              return { inc, incIdx, incNormUrl, incOrder, matchedSlot };
            });

            // Only inspect chapterBodies for the specific matched existing slots (at most batch size)
            const matchedIdsToCheck = Array.from(
              new Set(
                preparedIncoming
                  .map((p) => p.matchedSlot?.oldId)
                  .filter((id): id is string => Boolean(id))
              )
            );
            const matchedBodyById = new Map<string, string>();

            const finishMergeAfterMatchChecks = () => {
              const slots: SlotEntry[] = [...existingSlots];
              let maxOrderSoFar = existingSlots.reduce(
                (acc, s) => Math.max(acc, s.effectiveOrder),
                -1
              );

              const seenNewUrls = new Set<string>();
              const seenNewOrders = new Set<number>();

              const extractAndStoreImages = (html: string, seedOffset: number): string => {
                const extracted = extractEmbeddedImagesFromHtml(params.bookId, html, seedOffset);
                for (const asset of extracted.images) {
                  imgStore.put({
                    id: asset.id,
                    bookId: params.bookId,
                    kind: 'epub_image',
                    bytes: asset.bytes,
                    blob: asset.bytes ? undefined : asset.blob,
                    mimeType: asset.mimeType,
                    createdAt: now
                  } satisfies ImageRecord);
                }
                return extracted.html;
              };

              for (const item of preparedIncoming) {
                const { inc, incIdx, incNormUrl, incOrder, matchedSlot } = item;

                if (matchedSlot) {
                  const currentBody = matchedSlot.repaired
                    ? matchedSlot.repairedBodyContent || ''
                    : matchedBodyById.get(matchedSlot.oldId) || '';
                  const isEmpty = isChapterBodyEmptyOrCorrupt(currentBody);

                  if (!isEmpty) {
                    // NEVER overwrite an existing healthy chapter's content, original, translation, or write orphan images!
                    if (inc.sourceUrl && !matchedSlot.meta.sourceUrl) {
                      matchedSlot.meta = { ...matchedSlot.meta, sourceUrl: inc.sourceUrl };
                      matchedSlot.backfilled = true;
                    }
                    if (incOrder !== undefined && matchedSlot.meta.sourceOrder !== incOrder) {
                      matchedSlot.meta = { ...matchedSlot.meta, sourceOrder: incOrder };
                      matchedSlot.knownOrder = incOrder;
                      matchedSlot.effectiveOrder = incOrder;
                      matchedSlot.backfilled = true;
                    }
                    continue;
                  }

                  // Confirmed repair: extract & store embedded images only now
                  const cleanedHtml = extractAndStoreImages(
                    inc.content || '',
                    (incOrder ?? existingSlots.length + incIdx) * 10
                  );
                  matchedSlot.repairedBodyContent = cleanedHtml;
                  matchedSlot.repaired = true;
                  matchedSlot.meta = {
                    ...matchedSlot.meta,
                    title: inc.title || matchedSlot.meta.title,
                    sourceUrl: inc.sourceUrl || matchedSlot.meta.sourceUrl,
                    sourceOrder: incOrder ?? matchedSlot.meta.sourceOrder,
                    status: 'pending',
                    translationStatus: 'pending',
                    wordCount: countWordsFromHtml(cleanedHtml),
                    isTranslated: false,
                    hasOriginal: false,
                    translatedAt: undefined,
                    translationRepairAttempts: 0,
                    translationIssueReason: undefined
                  };
                  if (incOrder !== undefined) {
                    matchedSlot.knownOrder = incOrder;
                    matchedSlot.effectiveOrder = incOrder;
                  }
                  continue;
                }

                // O(1) deduplication inside the same incoming batch BEFORE extracting images
                if (
                  (incNormUrl && seenNewUrls.has(incNormUrl)) ||
                  (incOrder !== undefined && seenNewOrders.has(incOrder))
                ) {
                  continue;
                }

                // Confirmed insertion: extract & store embedded images only now
                const cleanedHtml = extractAndStoreImages(
                  inc.content || '',
                  (incOrder ?? existingSlots.length + incIdx) * 10
                );
                if (incNormUrl) seenNewUrls.add(incNormUrl);
                if (incOrder !== undefined) seenNewOrders.add(incOrder);

                const assignedOrder = incOrder ?? ++maxOrderSoFar;
                if (assignedOrder > maxOrderSoFar) maxOrderSoFar = assignedOrder;

                slots.push({
                  kind: 'new',
                  incomingIdx: incIdx,
                  title: inc.title || `Bölüm ${assignedOrder + 1}`,
                  bodyContent: cleanedHtml,
                  sourceUrl: inc.sourceUrl || undefined,
                  sourceOrder: incOrder,
                  effectiveOrder: assignedOrder
                });
              }

              // Stable sort by effective TOC order
              slots.sort((a, b) => {
                if (a.effectiveOrder !== b.effectiveOrder) {
                  return a.effectiveOrder - b.effectiveOrder;
                }
                if (a.kind !== b.kind) {
                  return a.kind === 'existing' ? -1 : 1;
                }
                if (a.kind === 'existing' && b.kind === 'existing') {
                  return a.oldIndex - b.oldIndex;
                }
                if (a.kind === 'new' && b.kind === 'new') {
                  return a.incomingIdx - b.incomingIdx;
                }
                return 0;
              });

              const reordered = slots.some(
                (s, newIdx) =>
                  s.kind === 'existing' &&
                  (s.oldIndex !== newIdx || s.oldId !== `${params.bookId}_${newIdx}`)
              );

              const addedMetas: ChapterMeta[] = [];

              if (!reordered) {
                // Fast path: existing chapters stayed at identical indices — only touch new/repaired/backfilled rows
                slots.forEach((slot, idx) => {
                  const chId = `${params.bookId}_${idx}`;
                  if (slot.kind === 'new') {
                    const metaRow: ChapterMeta = {
                      id: chId,
                      bookId: params.bookId,
                      index: idx,
                      title: slot.title || `Bölüm ${idx + 1}`,
                      sourceUrl: slot.sourceUrl,
                      sourceOrder: slot.sourceOrder,
                      status: 'pending',
                      translationStatus: 'pending',
                      wordCount: countWordsFromHtml(slot.bodyContent),
                      isTranslated: false,
                      hasOriginal: false,
                      translationRepairAttempts: 0
                    };
                    metaStore.put(metaRow);
                    bodyStore.put({
                      id: chId,
                      bookId: params.bookId,
                      content: slot.bodyContent
                    } satisfies ChapterBodyRecord);
                    origStore.delete(chId);
                    addedMetas.push(metaRow);
                  } else if (slot.repaired) {
                    const metaRow: ChapterMeta = {
                      ...slot.meta,
                      id: chId,
                      bookId: params.bookId,
                      index: idx
                    };
                    metaStore.put(metaRow);
                    bodyStore.put({
                      id: chId,
                      bookId: params.bookId,
                      content: slot.repairedBodyContent || '<p></p>'
                    } satisfies ChapterBodyRecord);
                    origStore.delete(chId);
                    addedMetas.push(metaRow);
                  } else if (slot.backfilled) {
                    metaStore.put({
                      ...slot.meta,
                      id: chId,
                      bookId: params.bookId,
                      index: idx
                    } satisfies ChapterMeta);
                  }
                });

                const lastSlot = slots[slots.length - 1];
                const lastUrl =
                  (lastSlot?.kind === 'new' ? lastSlot.sourceUrl : lastSlot?.meta.sourceUrl) ||
                  book.lastScrapedChapterUrl ||
                  null;

                const updatedBook = normalizeBook({
                  ...book,
                  totalChapters: slots.length,
                  lastScrapedChapterUrl: lastUrl
                });
                bookStore.put(updatedBook);

                resultInfo = {
                  bookId: params.bookId,
                  created: false,
                  totalChapters: slots.length,
                  addedMetas,
                  reordered: false,
                  remappedCurrentChapterIndex: updatedBook.currentChapterIndex
                };
                return;
              }

              // Selective ordered insertion path: read & move ONLY existing slots whose index actually changed
              const movedSlotsToRead: Array<{ slot: ExistingSlot; newIdx: number }> = [];
              slots.forEach((slot, newIdx) => {
                const targetChId = `${params.bookId}_${newIdx}`;
                if (
                  slot.kind === 'existing' &&
                  !slot.repaired &&
                  (slot.oldIndex !== newIdx || slot.oldId !== targetChId)
                ) {
                  movedSlotsToRead.push({ slot, newIdx });
                }
              });

              const movedBodiesByOldId = new Map<string, string>();
              const movedOrigsByOldId = new Map<string, ChapterOriginalRecord | undefined>();

              const commitSelectiveReorder = () => {
                const prevReadSet = new Set(
                  normalizeReadChapters(book.readChapters, book.totalChapters)
                );
                const nextReadChapters: number[] = [];
                const oldToNewIndex = new Map<number, number>();
                let nextCurrentChapterIndex = Math.min(
                  Math.max(0, book.currentChapterIndex || 0),
                  Math.max(0, slots.length - 1)
                );
                let remappedCurrent = false;

                const newIdSet = new Set<string>();
                for (let idx = 0; idx < slots.length; idx++) {
                  newIdSet.add(`${params.bookId}_${idx}`);
                }

                // Remove any legacy/out-of-range old keys not present in the final contiguous 0..N-1 range
                for (const oldMeta of oldMetas) {
                  const oldKey = oldMeta.id || `${params.bookId}_${oldMeta.index}`;
                  if (!newIdSet.has(oldKey)) {
                    metaStore.delete(oldKey);
                    bodyStore.delete(oldKey);
                    origStore.delete(oldKey);
                  }
                }

                slots.forEach((slot, idx) => {
                  const chId = `${params.bookId}_${idx}`;
                  if (slot.kind === 'existing') {
                    oldToNewIndex.set(slot.oldIndex, idx);
                    if (prevReadSet.has(slot.oldIndex)) {
                      nextReadChapters.push(idx);
                    }
                    if (!remappedCurrent && slot.oldIndex === book.currentChapterIndex) {
                      nextCurrentChapterIndex = idx;
                      remappedCurrent = true;
                    }

                    const indexChanged = slot.oldIndex !== idx || slot.oldId !== chId;

                    if (slot.repaired) {
                      const metaRow: ChapterMeta = {
                        ...slot.meta,
                        id: chId,
                        bookId: params.bookId,
                        index: idx,
                        hasOriginal: false
                      };
                      metaStore.put(metaRow);
                      bodyStore.put({
                        id: chId,
                        bookId: params.bookId,
                        content: slot.repairedBodyContent || '<p></p>'
                      } satisfies ChapterBodyRecord);
                      origStore.delete(chId);
                      addedMetas.push(metaRow);
                    } else if (indexChanged) {
                      const movedOrig = movedOrigsByOldId.get(slot.oldId);
                      if (movedOrig) {
                        origStore.put({
                          ...movedOrig,
                          id: chId,
                          bookId: params.bookId
                        } satisfies ChapterOriginalRecord);
                      } else {
                        origStore.delete(chId);
                      }

                      const metaRow: ChapterMeta = {
                        ...slot.meta,
                        id: chId,
                        bookId: params.bookId,
                        index: idx,
                        hasOriginal: Boolean(movedOrig)
                      };
                      metaStore.put(metaRow);
                      bodyStore.put({
                        id: chId,
                        bookId: params.bookId,
                        content: movedBodiesByOldId.get(slot.oldId) || '<p></p>'
                      } satisfies ChapterBodyRecord);
                    } else if (slot.backfilled) {
                      metaStore.put({
                        ...slot.meta,
                        id: chId,
                        bookId: params.bookId,
                        index: idx
                      } satisfies ChapterMeta);
                    }
                  } else {
                    const metaRow: ChapterMeta = {
                      id: chId,
                      bookId: params.bookId,
                      index: idx,
                      title: slot.title || `Bölüm ${idx + 1}`,
                      sourceUrl: slot.sourceUrl,
                      sourceOrder: slot.sourceOrder,
                      status: 'pending',
                      translationStatus: 'pending',
                      wordCount: countWordsFromHtml(slot.bodyContent),
                      isTranslated: false,
                      hasOriginal: false,
                      translationRepairAttempts: 0
                    };
                    metaStore.put(metaRow);
                    bodyStore.put({
                      id: chId,
                      bookId: params.bookId,
                      content: slot.bodyContent
                    } satisfies ChapterBodyRecord);
                    origStore.delete(chId);
                    addedMetas.push(metaRow);
                  }
                });

                const existingHighlights = normalizeHighlights(
                  book.highlights,
                  book.totalChapters
                );
                const remappedHighlights: BookHighlight[] = [];
                for (const hl of existingHighlights) {
                  const newIdx = oldToNewIndex.get(hl.chapterIndex);
                  if (newIdx === undefined) continue;
                  const targetSlot = slots[newIdx];
                  const targetTitle =
                    targetSlot?.kind === 'existing'
                      ? targetSlot.meta.title
                      : targetSlot?.title;
                  remappedHighlights.push({
                    ...hl,
                    chapterIndex: newIdx,
                    chapterTitle: targetTitle || hl.chapterTitle
                  });
                }

                const mirrorOrMem =
                  readReadingProgressMirror(params.bookId) ||
                  inMemoryProgressCache.get(params.bookId) ||
                  null;
                const authoritativeExisting = pickAuthoritativeProgress(
                  idbProgress
                    ? normalizeReadingProgressRecord({ ...idbProgress, bookId: params.bookId })
                    : null,
                  mirrorOrMem
                ).progress;

                let nextScrollProgress = book.scrollProgress;
                let nextLastParagraphIndex = book.lastParagraphIndex;

                if (authoritativeExisting) {
                  const mappedProgIdx = oldToNewIndex.get(authoritativeExisting.chapterIndex);
                  if (mappedProgIdx !== undefined) {
                    const targetSlot = slots[mappedProgIdx];
                    const targetTitle =
                      targetSlot?.kind === 'existing'
                        ? targetSlot.meta.title
                        : targetSlot?.title;
                    nextProgressRecord = normalizeReadingProgressRecord({
                      bookId: params.bookId,
                      chapterIndex: mappedProgIdx,
                      chapterId: `${params.bookId}_${mappedProgIdx}`,
                      paragraphIndex: authoritativeExisting.paragraphIndex,
                      scrollPercent: authoritativeExisting.scrollPercent,
                      chapterTitle: targetTitle || authoritativeExisting.chapterTitle,
                      updatedAt: Date.now()
                    });
                    progStore.put(nextProgressRecord);
                    nextCurrentChapterIndex = nextProgressRecord.chapterIndex;
                    nextScrollProgress = nextProgressRecord.scrollPercent;
                    nextLastParagraphIndex = nextProgressRecord.paragraphIndex;
                  }
                }

                const lastSlot = slots[slots.length - 1];
                const lastUrl =
                  (lastSlot?.kind === 'new' ? lastSlot.sourceUrl : lastSlot?.meta.sourceUrl) ||
                  book.lastScrapedChapterUrl ||
                  null;

                const updatedBook = normalizeBook({
                  ...book,
                  totalChapters: slots.length,
                  currentChapterIndex: nextCurrentChapterIndex,
                  scrollProgress: nextScrollProgress,
                  lastParagraphIndex: nextLastParagraphIndex,
                  readChapters: nextReadChapters,
                  highlights: remappedHighlights,
                  lastScrapedChapterUrl: lastUrl
                });
                bookStore.put(updatedBook);

                resultInfo = {
                  bookId: params.bookId,
                  created: false,
                  totalChapters: slots.length,
                  addedMetas,
                  reordered: true,
                  remappedCurrentChapterIndex: updatedBook.currentChapterIndex
                };
              };

              if (movedSlotsToRead.length === 0) {
                commitSelectiveReorder();
                return;
              }

              let pendingMoveReads = movedSlotsToRead.length * 2;
              const onMoveReadDone = () => {
                pendingMoveReads--;
                if (pendingMoveReads === 0) {
                  commitSelectiveReorder();
                }
              };

              for (const { slot } of movedSlotsToRead) {
                const oldId = slot.oldId;
                const bReq = bodyStore.get(oldId);
                bReq.onsuccess = () => {
                  const rec = bReq.result as ChapterBodyRecord | undefined;
                  movedBodiesByOldId.set(oldId, typeof rec?.content === 'string' ? rec.content : '');
                  onMoveReadDone();
                };
                bReq.onerror = () => reject(bReq.error);

                const oReq = origStore.get(oldId);
                oReq.onsuccess = () => {
                  movedOrigsByOldId.set(oldId, oReq.result as ChapterOriginalRecord | undefined);
                  onMoveReadDone();
                };
                oReq.onerror = () => reject(oReq.error);
              }
            };

            if (matchedIdsToCheck.length === 0) {
              finishMergeAfterMatchChecks();
              return;
            }

            let pendingMatchReads = matchedIdsToCheck.length;
            for (const chId of matchedIdsToCheck) {
              const bReq = bodyStore.get(chId);
              bReq.onsuccess = () => {
                const rec = bReq.result as ChapterBodyRecord | undefined;
                matchedBodyById.set(chId, typeof rec?.content === 'string' ? rec.content : '');
                pendingMatchReads--;
                if (pendingMatchReads === 0) {
                  finishMergeAfterMatchChecks();
                }
              };
              bReq.onerror = () => reject(bReq.error);
            }
          };

          oldMetaReq.onsuccess = () => {
            oldMetas = (oldMetaReq.result || []) as ChapterMeta[];
            startPlanMerge();
          };
          progReq.onsuccess = () => {
            idbProgress = progReq.result as ReadingProgressRecord | undefined;
            startPlanMerge();
          };
          oldMetaReq.onerror = () => reject(oldMetaReq.error);
          progReq.onerror = () => reject(progReq.error);
        };
        bookReq.onerror = () => reject(bookReq.error);

        tx.oncomplete = () => {
          mirrorProgressToWrite = nextProgressRecord;
          resolve(resultInfo);
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () =>
          reject(tx.error || new Error('Eksik bölümler sıralı kaydedilemedi.'));
      })
  );

  if (mirrorProgressToWrite) {
    writeReadingProgressMirror(mirrorProgressToWrite);
  }
  return result;
}

export async function getBookMissingDownloadSummary(
  bookId: string
): Promise<BookMissingDownloadSummary> {
  const jobs = await getDownloadJobsByBookId(bookId);
  const byChapterIndex = new Map<
    number,
    {
      jobId: string;
      itemIndex: number;
      bookChapterIndex: number;
      sourceOrder?: number;
      url: string;
      title: string;
      isGeneratedPlaceholder?: boolean;
      status: 'failed' | 'pending';
    }
  >();

  let hasActiveJob = false;
  // Traverse oldest -> newest so latest status per bookChapterIndex wins
  const chronological = [...jobs].sort((a, b) => a.createdAt - b.createdAt);
  for (const job of chronological) {
    if (job.status === 'running' || job.status === 'queued') {
      hasActiveJob = true;
    }
    for (const item of job.chapters) {
      if (item.status === 'saved') {
        byChapterIndex.delete(item.bookChapterIndex);
      } else if (item.status === 'failed') {
        byChapterIndex.set(item.bookChapterIndex, {
          jobId: job.id,
          itemIndex: item.index,
          bookChapterIndex: item.bookChapterIndex,
          sourceOrder: item.sourceOrder,
          url: item.url,
          title: item.title,
          isGeneratedPlaceholder: item.isGeneratedPlaceholder,
          status: 'failed'
        });
      } else if (
        (item.status === 'pending' || item.status === 'fetching') &&
        job.status !== 'running' &&
        job.status !== 'queued'
      ) {
        byChapterIndex.set(item.bookChapterIndex, {
          jobId: job.id,
          itemIndex: item.index,
          bookChapterIndex: item.bookChapterIndex,
          sourceOrder: item.sourceOrder,
          url: item.url,
          title: item.title,
          isGeneratedPlaceholder: item.isGeneratedPlaceholder,
          status: 'pending'
        });
      }
    }
  }

  const allMissing = Array.from(byChapterIndex.values()).sort(
    (a, b) => a.bookChapterIndex - b.bookChapterIndex
  );
  const failedCount = allMissing.filter((m) => m.status === 'failed').length;
  const pendingCount = allMissing.filter((m) => m.status === 'pending').length;

  return {
    bookId,
    failedCount,
    pendingCount,
    hasActiveJob,
    retryableChapters: allMissing.map(({ status: _s, ...rest }) => rest)
  };
}

// ============================================================================
// Low-RAM Cursor Readers & Streaming Batch Restore Helpers (IndexedDB v5 safe)
// ============================================================================

export async function getBooksMetadata(): Promise<Book[]> {
  const { rawBooks, progressMap } = await runWithDbRetry(
    (db) =>
      new Promise<{
        rawBooks: Book[];
        progressMap: Map<string, ReadingProgressRecord>;
      }>((resolve, reject) => {
        const tx = db.transaction(['books', 'readingProgress'], 'readonly');
        const rawBooksList: Book[] = [];
        const map = new Map<string, ReadingProgressRecord>();

        const bookCursorReq = tx.objectStore('books').openCursor();
        bookCursorReq.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const row = cursor.value as (Book & { chapters?: unknown; coverBase64?: unknown }) | null;
          if (row && typeof row === 'object' && row.id) {
            // Strip any accidental legacy heavy blobs/arrays while keeping lightweight metadata
            const light: Book & { chapters?: unknown; coverBase64?: unknown } = { ...row };
            delete light.chapters;
            delete light.coverBase64;
            delete light.coverImage;
            rawBooksList.push(light);
          }
          cursor.continue();
        };

        const progCursorReq = tx.objectStore('readingProgress').openCursor();
        progCursorReq.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const row = cursor.value as ReadingProgressRecord | null;
          if (row && row.bookId) {
            map.set(row.bookId, normalizeReadingProgressRecord(row));
          }
          cursor.continue();
        };

        tx.oncomplete = () => resolve({ rawBooks: rawBooksList, progressMap: map });
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Kitap üst verileri okunamadı.'));
      })
  );

  const toHeal: ReadingProgressRecord[] = [];
  const books = rawBooks.map((raw) => {
    const idbProg = progressMap.get(raw.id) || null;
    const mirror = readReadingProgressMirror(raw.id);
    const legacyFallback =
      !idbProg &&
      !mirror &&
      ((raw.currentChapterIndex || 0) > 0 ||
        (raw.scrollProgress || 0) > 0 ||
        (raw.lastParagraphIndex || 0) > 0)
        ? normalizeReadingProgressRecord({
            bookId: raw.id,
            chapterIndex: raw.currentChapterIndex || 0,
            chapterId: `${raw.id}_${Math.max(0, raw.currentChapterIndex || 0)}`,
            paragraphIndex: raw.lastParagraphIndex || 0,
            scrollPercent: raw.scrollProgress || 0,
            chapterTitle: `Bölüm ${(raw.currentChapterIndex || 0) + 1}`,
            updatedAt: raw.lastReadAt || raw.lastReadTime || raw.createdAt || Date.now()
          })
        : null;

    const picked = pickAuthoritativeProgress(idbProg || legacyFallback, mirror);
    if (picked.progress) {
      inMemoryProgressCache.set(raw.id, picked.progress);
      if (picked.needsMirrorSync || (!mirror && legacyFallback)) {
        writeReadingProgressMirror(picked.progress);
      }
      if (picked.needsIdbHeal || (!idbProg && legacyFallback)) {
        toHeal.push(picked.progress);
      }
    }

    return hydrateBookWithProgress(raw, picked.progress);
  });

  if (toHeal.length > 0) {
    healReadingProgressInIdb(toHeal);
  }

  books.sort(
    (a, b) =>
      (b.lastActivityAt || b.lastReadAt || b.addedAt || 0) -
      (a.lastActivityAt || a.lastReadAt || a.addedAt || 0)
  );
  return books;
}

export async function getBookChapterSummaries(bookId: string): Promise<ChapterMeta[]> {
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterMeta[]>((resolve, reject) => {
        const tx = db.transaction('chapterMeta', 'readonly');
        const store = tx.objectStore('chapterMeta');
        const index = store.index('bookId');
        const summaries: ChapterMeta[] = [];

        const req = index.openCursor(IDBKeyRange.only(bookId));
        req.onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor) return;
          const raw = cursor.value as Partial<ChapterMeta> & {
            id?: string;
            bookId?: string;
          };
          // Explicitly project only lightweight metadata fields (never content/translatedContent)
          summaries.push(
            normalizeChapterMetaRecord({
              id: raw.id,
              bookId: raw.bookId || bookId,
              index: raw.index,
              title: raw.title,
              sourceUrl: raw.sourceUrl,
              sourceOrder: raw.sourceOrder,
              status: raw.status,
              translationStatus: raw.translationStatus,
              wordCount: raw.wordCount,
              isTranslated: raw.isTranslated,
              hasOriginal: raw.hasOriginal,
              translatedAt: raw.translatedAt,
              translationRepairAttempts: raw.translationRepairAttempts,
              translationIssueReason: raw.translationIssueReason,
              originalWordCount: raw.originalWordCount
            })
          );
          cursor.continue();
        };

        tx.oncomplete = () => {
          summaries.sort((a, b) => a.index - b.index);
          resolve(summaries);
        };
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm özetleri okunamadı.'));
      })
  );
}

export async function getTotalChapterCount(): Promise<number> {
  return runWithDbRetry(
    (db) =>
      new Promise<number>((resolve, reject) => {
        const tx = db.transaction('chapterMeta', 'readonly');
        const req = tx.objectStore('chapterMeta').count();
        req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result : 0);
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Toplam bölüm sayısı okunamadı.'));
      })
  );
}

export async function getChapterBodiesBatch(
  bookId: string,
  metas: ChapterMeta[]
): Promise<Array<{ meta: ChapterMeta; content: string }>> {
  if (!metas || metas.length === 0) return [];
  return runWithDbRetry(
    (db) =>
      new Promise<Array<{ meta: ChapterMeta; content: string }>>((resolve, reject) => {
        const tx = db.transaction('chapterBodies', 'readonly');
        const bodyStore = tx.objectStore('chapterBodies');
        const results: Array<{ meta: ChapterMeta; content: string }> = new Array(metas.length);

        metas.forEach((meta, i) => {
          const chId = meta.id || `${bookId}_${meta.index}`;
          const req = bodyStore.get(chId);
          req.onsuccess = () => {
            const rec = req.result as ChapterBodyRecord | undefined;
            results[i] = {
              meta,
              content: typeof rec?.content === 'string' ? rec.content : ''
            };
          };
        });

        tx.oncomplete = () => resolve(results);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm metinleri okunamadı.'));
      })
  );
}

export interface StreamingBookRestoreHandle {
  effectiveId: string;
  outcome: 'added' | 'updated';
}

export interface StreamingChapterRestoreInput {
  index: number;
  title: string;
  content: string;
  sourceUrl?: string | null;
  sourceOrder?: number;
  translationStatus?: ChapterTranslationStatus;
  translatedAt?: number;
  translationRepairAttempts?: number;
  translationIssueReason?: string;
  originalWordCount?: number;
}

export async function beginStreamingBookRestore(
  book: Book & { coverBase64?: string | null },
  targetBookIdOverride?: string,
  options?: {
    coverBase64?: string | null;
    coverBlob?: Blob | null;
  }
): Promise<StreamingBookRestoreHandle> {
  if (!book || !book.id) {
    throw new Error('Yedekte geçersiz kitap kaydı var.');
  }

  const effectiveId = targetBookIdOverride || book.id;
  const explicitCoverBase64 = options?.coverBase64 ?? book.coverBase64 ?? null;

  const coverResolved = await prepareCoverForStorage(
    {
      ...book,
      id: effectiveId,
      coverBase64: explicitCoverBase64
    },
    options?.coverBlob ?? null
  );
  const backupHasCover = Boolean(coverResolved.coverRecord || coverResolved.coverUrl);

  let generatedFallbackCoverRecord: ImageRecord | null = null;
  if (!backupHasCover) {
    const autoDataUrl = generateAutoCoverDataUrl(
      book.title,
      book.author || 'Bilinmeyen Yazar'
    );
    if (autoDataUrl) {
      const convertedAuto = dataUrlToBlob(autoDataUrl);
      if (convertedAuto) {
        generatedFallbackCoverRecord = {
          id: `cover_${effectiveId}`,
          bookId: effectiveId,
          kind: 'cover',
          bytes: convertedAuto.bytes,
          mimeType: convertedAuto.mimeType,
          createdAt: Date.now()
        };
      }
    }
  }

  const now = Date.now();
  const outcome = await runWithDbRetry(
    (db) =>
      new Promise<'added' | 'updated'>((resolve, reject) => {
        const tx = db.transaction(
          ['books', 'chapterMeta', 'chapterBodies', 'chapterOriginals', 'images'],
          'readwrite'
        );
        const bookStore = tx.objectStore('books');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const origStore = tx.objectStore('chapterOriginals');
        const imgStore = tx.objectStore('images');

        let resultOutcome: 'added' | 'updated' = 'added';
        const existingReq = bookStore.get(effectiveId);

        existingReq.onsuccess = () => {
          const existingBook = existingReq.result as Book | undefined;
          const exists = Boolean(existingBook);
          resultOutcome = exists ? 'updated' : 'added';

          const preserveExistingCover =
            exists &&
            !backupHasCover &&
            Boolean(existingBook?.coverImageId || existingBook?.cover);
          const preserveCoverId = preserveExistingCover
            ? existingBook?.coverImageId || `cover_${effectiveId}`
            : null;

          const writeBookHeader = () => {
            let finalCoverUrl: string | null = null;
            let finalCoverImageId: string | null = null;

            if (coverResolved.coverRecord) {
              imgStore.put(coverResolved.coverRecord);
              finalCoverUrl = null;
              finalCoverImageId = coverResolved.coverImageId;
            } else if (backupHasCover) {
              finalCoverUrl = coverResolved.coverUrl;
              finalCoverImageId = null;
            } else if (preserveExistingCover) {
              finalCoverUrl = existingBook?.cover ?? null;
              finalCoverImageId = existingBook?.coverImageId ?? null;
            } else if (generatedFallbackCoverRecord) {
              imgStore.put(generatedFallbackCoverRecord);
              finalCoverUrl = null;
              finalCoverImageId = generatedFallbackCoverRecord.id;
            }

            const normalizedBook = normalizeBook({
              ...book,
              id: effectiveId,
              addedAt: exists
                ? existingBook?.addedAt ?? book.addedAt ?? book.createdAt ?? now
                : book.addedAt ?? book.createdAt ?? now,
              lastActivityAt: exists
                ? Math.max(existingBook?.lastActivityAt || 0, book.lastActivityAt || 0) ||
                  undefined
                : book.lastActivityAt ??
                  (typeof book.lastReadAt === 'number' ? book.lastReadAt : undefined) ??
                  now,
              cover: finalCoverUrl,
              coverImage: undefined,
              coverImageId: finalCoverImageId,
              totalChapters: Math.max(0, book.totalChapters || 0)
            });
            delete (normalizedBook as Book & { coverBase64?: unknown }).coverBase64;
            bookStore.put(normalizedBook);
          };

          if (!exists) {
            writeBookHeader();
            return;
          }

          const oldMetaKeysReq = metaStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));
          const oldBodyKeysReq = bodyStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));
          const oldOrigKeysReq = origStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));
          const oldImgKeysReq = imgStore.index('bookId').getAllKeys(IDBKeyRange.only(effectiveId));

          let oldMetaKeys: IDBValidKey[] = [];
          let oldBodyKeys: IDBValidKey[] = [];
          let oldOrigKeys: IDBValidKey[] = [];
          let oldImgKeys: IDBValidKey[] = [];
          let keyReadsDone = 0;

          const finishKeyReads = () => {
            keyReadsDone++;
            if (keyReadsDone < 4) return;
            for (const key of oldMetaKeys) metaStore.delete(key);
            for (const key of oldBodyKeys) bodyStore.delete(key);
            for (const key of oldOrigKeys) origStore.delete(key);
            for (const key of oldImgKeys) {
              const keyStr = String(key);
              if (
                preserveCoverId &&
                (keyStr === preserveCoverId || keyStr === `cover_${effectiveId}`)
              ) {
                continue;
              }
              imgStore.delete(key);
            }
            writeBookHeader();
          };

          oldMetaKeysReq.onsuccess = () => {
            oldMetaKeys = oldMetaKeysReq.result || [];
            finishKeyReads();
          };
          oldBodyKeysReq.onsuccess = () => {
            oldBodyKeys = oldBodyKeysReq.result || [];
            finishKeyReads();
          };
          oldOrigKeysReq.onsuccess = () => {
            oldOrigKeys = oldOrigKeysReq.result || [];
            finishKeyReads();
          };
          oldImgKeysReq.onsuccess = () => {
            oldImgKeys = oldImgKeysReq.result || [];
            finishKeyReads();
          };
        };
        existingReq.onerror = () => reject(existingReq.error);

        tx.oncomplete = () => resolve(resultOutcome);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Akışlı kitap kaydı başlatılamadı.'));
      })
  );

  return { effectiveId, outcome };
}

export async function writeStreamingChaptersBatch(
  bookId: string,
  chaptersBatch: StreamingChapterRestoreInput[],
  startImgSeq = 0
): Promise<number> {
  if (!bookId || chaptersBatch.length === 0) return startImgSeq;

  const now = Date.now();
  let inlineImgSeq = startImgSeq;

  await runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['chapterMeta', 'chapterBodies', 'images'], 'readwrite');
        const metaStore = tx.objectStore('chapterMeta');
        const bodyStore = tx.objectStore('chapterBodies');
        const imgStore = tx.objectStore('images');

        for (const chRec of chaptersBatch) {
          const idx = Math.max(0, Math.floor(chRec.index));
          const chId = `${bookId}_${idx}`;
          const extracted = extractEmbeddedImagesFromHtml(
            bookId,
            chRec.content || '<p></p>',
            inlineImgSeq
          );
          inlineImgSeq += extracted.images.length;

          for (const asset of extracted.images) {
            imgStore.put({
              id: asset.id,
              bookId,
              kind: 'epub_image',
              bytes: asset.bytes,
              blob: asset.bytes ? undefined : asset.blob,
              mimeType: asset.mimeType,
              createdAt: now
            } satisfies ImageRecord);
          }

          const status: ChapterTranslationStatus =
            chRec.translationStatus === 'translated'
              ? 'translated'
              : chRec.translationStatus === 'faulty'
              ? 'faulty'
              : 'pending';

          metaStore.put({
            id: chId,
            bookId,
            index: idx,
            title: chRec.title || `Bölüm ${idx + 1}`,
            sourceUrl:
              typeof chRec.sourceUrl === 'string' && chRec.sourceUrl.trim()
                ? chRec.sourceUrl.trim()
                : undefined,
            sourceOrder:
              typeof chRec.sourceOrder === 'number' && Number.isFinite(chRec.sourceOrder)
                ? chRec.sourceOrder
                : undefined,
            status,
            translationStatus: status,
            wordCount: countWordsFromHtml(extracted.html),
            isTranslated: status === 'translated',
            hasOriginal: false,
            translatedAt: chRec.translatedAt,
            translationRepairAttempts: chRec.translationRepairAttempts || 0,
            translationIssueReason: chRec.translationIssueReason,
            originalWordCount: chRec.originalWordCount
          } satisfies ChapterMeta);

          bodyStore.put({
            id: chId,
            bookId,
            content: extracted.html
          } satisfies ChapterBodyRecord);
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Bölüm grubu diske yazılamadı.'));
      })
  );

  return inlineImgSeq;
}

export async function finalizeStreamingBookRestore(
  bookId: string,
  actualChapterCount: number
): Promise<void> {
  if (!bookId) return;
  await runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction('books', 'readwrite');
        const store = tx.objectStore('books');
        const req = store.get(bookId);
        req.onsuccess = () => {
          const existing = req.result as Book | undefined;
          if (!existing) return;
          if (actualChapterCount > 0 && existing.totalChapters !== actualChapterCount) {
            store.put(
              normalizeBook({
                ...existing,
                totalChapters: actualChapterCount
              })
            );
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Kitap kaydı tamamlanamadı.'));
      })
  );
  notifyBookCoverChanged(bookId);
}

export async function getBookChapterOriginals(
  bookId: string
): Promise<ChapterOriginalRecord[]> {
  if (!bookId) return [];
  return runWithDbRetry(
    (db) =>
      new Promise<ChapterOriginalRecord[]>((resolve, reject) => {
        const tx = db.transaction('chapterOriginals', 'readonly');
        const store = tx.objectStore('chapterOriginals');
        const req = store.index('bookId').getAll(IDBKeyRange.only(bookId));
        req.onsuccess = () => {
          resolve((req.result as ChapterOriginalRecord[] | undefined) || []);
        };
        req.onerror = () => reject(req.error);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Orijinal bölümler okunamadı.'));
      })
  );
}

export async function putBookImagesBatch(
  bookId: string,
  images: Array<{
    id: string;
    bytes: ArrayBuffer;
    mimeType: string;
    kind?: 'cover' | 'epub_image';
  }>
): Promise<void> {
  if (!bookId || images.length === 0) return;
  const now = Date.now();
  await runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction('images', 'readwrite');
        const imgStore = tx.objectStore('images');
        for (const img of images) {
          if (!img.id || !img.bytes || img.bytes.byteLength === 0) continue;
          imgStore.put({
            id: img.id,
            bookId,
            kind: img.kind || 'epub_image',
            bytes: img.bytes,
            mimeType: img.mimeType || 'image/jpeg',
            createdAt: now
          } satisfies ImageRecord);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Görseller diske yazılamadı.'));
      })
  );
}

export async function writeChapterOriginalsBatch(
  bookId: string,
  originals: Array<{
    index: number;
    originalContent: string;
    originalTitle?: string;
    savedAt?: number;
  }>
): Promise<void> {
  if (!bookId || originals.length === 0) return;
  const now = Date.now();
  await runWithDbRetry(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['chapterOriginals', 'chapterMeta'], 'readwrite');
        const origStore = tx.objectStore('chapterOriginals');
        const metaStore = tx.objectStore('chapterMeta');

        for (const item of originals) {
          const idx = Math.max(0, Math.floor(item.index));
          const chId = `${bookId}_${idx}`;
          origStore.put({
            id: chId,
            bookId,
            originalContent: item.originalContent || '',
            originalTitle: item.originalTitle,
            savedAt: typeof item.savedAt === 'number' && Number.isFinite(item.savedAt) ? item.savedAt : now
          } satisfies ChapterOriginalRecord);

          const metaReq = metaStore.get(chId);
          metaReq.onsuccess = () => {
            const existingMeta = metaReq.result as ChapterMeta | undefined;
            if (existingMeta && !existingMeta.hasOriginal) {
              metaStore.put({
                ...existingMeta,
                hasOriginal: true
              });
            }
          };
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Orijinal bölümler diske yazılamadı.'));
      })
  );
}

function mergeTermDictionaries(
  existing: BookTermRule[] | undefined,
  incoming: BookTermRule[] | undefined
): BookTermRule[] {
  const base = normalizeTermDictionary(existing);
  const extra = normalizeTermDictionary(incoming);
  if (extra.length === 0) return base;

  const seenIds = new Set(base.map((t) => t.id));
  const seenFinds = new Set(base.map((t) => `${t.find.toLowerCase()}::${t.caseSensitive ? 1 : 0}`));
  const merged = [...base];

  for (const rule of extra) {
    const findKey = `${rule.find.toLowerCase()}::${rule.caseSensitive ? 1 : 0}`;
    if (seenIds.has(rule.id) || seenFinds.has(findKey)) continue;
    seenIds.add(rule.id);
    seenFinds.add(findKey);
    merged.push(rule);
  }
  return merged;
}

export async function applyQuickProgressRestoreForBook(params: {
  targetBookId: string;
  currentChapterIndex: number;
  scrollProgress?: number;
  lastParagraphIndex?: number;
  readChapters?: number[];
  highlights?: BookHighlight[];
  termDictionary?: BookTermRule[];
  rating?: number;
  notes?: string;
  shelfStatus?: ReadingShelfStatus;
  translationStyle?: TranslationStyleId;
  autoDownloadTranslatedEpub?: boolean;
  lastReadAt?: number;
  lastActivityAt?: number;
  sourceUrl?: string | null;
  backupProgress?: ReadingProgressRecord | null;
  backupHistory?: ProgressHistoryEntry[];
  mode?: 'merge_furthest' | 'overwrite_matched';
}): Promise<boolean> {
  const { targetBookId } = params;
  const mode = params.mode || 'merge_furthest';
  const existingBook = await getBook(targetBookId);
  if (!existingBook) return false;

  const totalChapters = Math.max(1, existingBook.totalChapters || 1);
  const existingProgressRecord = await getReadingProgress(targetBookId).catch(() => null);

  const localChapterIdx = Math.max(
    0,
    Math.min(
      totalChapters - 1,
      normalizeNonNegInt(
        existingProgressRecord?.chapterIndex ?? existingBook.currentChapterIndex ?? 0
      )
    )
  );
  const localScroll = clampScrollPercent(
    existingProgressRecord?.scrollPercent ?? existingBook.scrollProgress ?? 0
  );
  const localParagraph = normalizeNonNegInt(
    existingProgressRecord?.paragraphIndex ?? existingBook.lastParagraphIndex ?? 0
  );

  const backupChapterIdx = Math.max(
    0,
    Math.min(
      totalChapters - 1,
      normalizeNonNegInt(params.backupProgress?.chapterIndex ?? params.currentChapterIndex)
    )
  );
  const backupScroll = clampScrollPercent(
    params.backupProgress?.scrollPercent ?? params.scrollProgress ?? 0
  );
  const backupParagraph = normalizeNonNegInt(
    params.backupProgress?.paragraphIndex ?? params.lastParagraphIndex ?? 0
  );

  let finalChapterIdx = backupChapterIdx;
  let finalScroll = backupScroll;
  let finalParagraph = backupParagraph;
  let finalChapterTitle =
    params.backupProgress?.chapterTitle || `Bölüm ${backupChapterIdx + 1}`;

  if (mode === 'merge_furthest') {
    const backupIsFurther =
      backupChapterIdx > localChapterIdx ||
      (backupChapterIdx === localChapterIdx &&
        (backupScroll > localScroll + 0.001 || backupParagraph > localParagraph));
    if (!backupIsFurther) {
      finalChapterIdx = localChapterIdx;
      finalScroll = localScroll;
      finalParagraph = localParagraph;
      finalChapterTitle =
        existingProgressRecord?.chapterTitle || `Bölüm ${localChapterIdx + 1}`;
    }
  }

  const patch: BookPartialPatch = {
    currentChapterIndex: finalChapterIdx,
    scrollProgress: finalScroll,
    lastParagraphIndex: finalParagraph
  };

  if (mode === 'overwrite_matched') {
    patch.readChapters = normalizeReadChapters(params.readChapters, totalChapters);
    patch.highlights = normalizeHighlights(params.highlights || [], totalChapters);
    if (Array.isArray(params.termDictionary)) {
      patch.termDictionary = normalizeTermDictionary(params.termDictionary);
    }
    if (typeof params.rating === 'number' && Number.isFinite(params.rating)) {
      patch.rating = normalizeRating(params.rating);
    }
    if (typeof params.notes === 'string') {
      patch.notes = params.notes;
    }
    if (params.shelfStatus && VALID_SHELF_STATUSES.has(params.shelfStatus)) {
      patch.shelfStatus = params.shelfStatus;
    }
    if (
      params.translationStyle === 'xianxia' ||
      params.translationStyle === 'litrpg' ||
      params.translationStyle === 'dark_fantasy' ||
      params.translationStyle === 'modern'
    ) {
      patch.translationStyle = params.translationStyle;
    }
    if (typeof params.autoDownloadTranslatedEpub === 'boolean') {
      patch.autoDownloadTranslatedEpub = params.autoDownloadTranslatedEpub;
    }
  } else {
    // merge_furthest: union readChapters, deduplicated highlights & termDictionary, fill empty fields
    const mergedReadSet = new Set<number>([
      ...normalizeReadChapters(existingBook.readChapters, totalChapters),
      ...normalizeReadChapters(params.readChapters, totalChapters)
    ]);
    patch.readChapters = Array.from(mergedReadSet).sort((a, b) => a - b);
    patch.highlights = normalizeHighlights(
      [...(existingBook.highlights || []), ...(params.highlights || [])],
      totalChapters
    );
    if (Array.isArray(params.termDictionary) && params.termDictionary.length > 0) {
      patch.termDictionary = mergeTermDictionaries(
        existingBook.termDictionary,
        params.termDictionary
      );
    }
    if (
      (!existingBook.rating || existingBook.rating <= 0) &&
      typeof params.rating === 'number' &&
      params.rating > 0
    ) {
      patch.rating = normalizeRating(params.rating);
    }
    if (typeof params.notes === 'string' && params.notes.trim() && !existingBook.notes?.trim()) {
      patch.notes = params.notes;
    }
    if (!existingBook.shelfStatus && params.shelfStatus && VALID_SHELF_STATUSES.has(params.shelfStatus)) {
      patch.shelfStatus = params.shelfStatus;
    }
    if (
      !existingBook.translationStyle &&
      (params.translationStyle === 'xianxia' ||
        params.translationStyle === 'litrpg' ||
        params.translationStyle === 'dark_fantasy' ||
        params.translationStyle === 'modern')
    ) {
      patch.translationStyle = params.translationStyle;
    }
    if (
      existingBook.autoDownloadTranslatedEpub === undefined &&
      typeof params.autoDownloadTranslatedEpub === 'boolean'
    ) {
      patch.autoDownloadTranslatedEpub = params.autoDownloadTranslatedEpub;
    }
  }

  if (!existingBook.sourceUrl && typeof params.sourceUrl === 'string' && params.sourceUrl.trim()) {
    patch.sourceUrl = params.sourceUrl.trim();
  }
  if (typeof params.lastReadAt === 'number' && Number.isFinite(params.lastReadAt)) {
    patch.lastReadAt =
      mode === 'overwrite_matched'
        ? params.lastReadAt
        : Math.max(existingBook.lastReadAt || 0, params.lastReadAt);
  }
  if (typeof params.lastActivityAt === 'number' && Number.isFinite(params.lastActivityAt)) {
    patch.lastActivityAt =
      mode === 'overwrite_matched'
        ? params.lastActivityAt
        : Math.max(existingBook.lastActivityAt || 0, params.lastActivityAt);
  }

  await updateBookPartial(targetBookId, patch);

  await saveReadingProgress(
    {
      bookId: targetBookId,
      chapterIndex: finalChapterIdx,
      chapterId: `${targetBookId}_${finalChapterIdx}`,
      paragraphIndex: finalParagraph,
      scrollPercent: finalScroll,
      chapterTitle: finalChapterTitle,
      totalChapters
    },
    { explicitReset: true, recordHistory: false }
  );

  if (Array.isArray(params.backupHistory) && params.backupHistory.length > 0) {
    await restoreProgressFromBackupForBook({
      targetBookId,
      isExistingBook: true,
      backupProgress: null,
      backupHistory: params.backupHistory
    });
  }

  return true;
}



