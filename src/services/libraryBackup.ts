import * as FenrirDB from './db';
import {
  loadPronunciationRules,
  loadRomanNumeralsEnabled,
  savePronunciationRules,
  saveRomanNumeralsEnabled,
  type PronunciationRule
} from './pronunciation';
import {
  getLocalGeminiRawKeys,
  importLocalGeminiKeysFromBackup
} from './localKeyPool';
import {
  exportReadingStatsBackup,
  importReadingStatsBackup,
  type ReadingStatsBackupPayload
} from './readingStats';
import {
  exportAllBookGlossaries,
  importAllBookGlossaries,
  type BookGlossary
} from './autoGlossary';
import {
  loadRecapIntroEnabled,
  loadRecapSettingEnabled,
  saveRecapIntroEnabled,
  saveRecapSettingEnabled
} from './recapService';
import {
  loadAutoRadarOnStartupEnabled,
  saveAutoRadarOnStartupEnabled
} from './updateRadar';
import type {
  Book,
  BookHighlight,
  BookProgressHistoryRecord,
  ProgressHistoryEntry,
  ReadingProgressRecord,
  ReadingShelfStatus
} from '../types';
import { buildApiHeaders, getSessionAccessPin, setSessionAccessPin } from '../utils/apiAuth';
import {
  decryptApiKeysVault,
  encryptApiKeysVault,
  getInMemoryBackupKeys,
  isEncryptedCredentialsEnvelope,
  setInMemoryBackupKeys,
  type BackupApiKeysVault,
  type EncryptedCredentialsEnvelope
} from '../utils/backupCrypto';
import {
  sanitizeChapterHtml,
  sanitizeCoverImageReference
} from '../utils/htmlSanitizer';
import { loadAppTheme, setAppTheme, type AppTheme } from '../utils/theme';

const FONT_SIZE_KEY = 'fenrir_reader_font_size';
const FONT_FAMILY_KEY = 'fenrir_reader_font_family';
const PARALLEL_TRANSLATE_VIEW_KEY = 'oblivion_parallel_translate_view';
const LIBRARY_VIEW_MODE_KEY = 'oblivion_library_view_mode';

const EXPORT_CHAPTER_CHUNK_SIZE = 50;
const EXPORT_YIELD_EVERY_CHAPTERS = 200;
const IMPORT_CHAPTER_BATCH_SIZE = 60;
const LARGE_LEGACY_JSON_WARN_BYTES = 60 * 1024 * 1024;

export interface BackupUserSettings {
  theme?: AppTheme;
  fontSize?: number;
  fontFamily?: 'serif' | 'sans';
  recapEnabled?: boolean;
  recapIntroEnabled?: boolean;
  autoRadarOnStartup?: boolean;
  parallelTranslateView?: boolean;
  libraryViewMode?: 'grid' | 'list';
}

export interface BackupChapterPayload {
  index: number;
  title: string;
  content: string;
  sourceUrl?: string | null;
  sourceOrder?: number;
  translationStatus?: 'pending' | 'translated' | 'faulty';
  translatedAt?: number;
  translationRepairAttempts?: number;
  translationIssueReason?: string;
  originalWordCount?: number;
}

export interface LibraryBackupBookEntry {
  book: Book & { coverBase64?: string | null };
  coverBase64?: string | null;
  chapters: BackupChapterPayload[];
}

export interface ParsedLibraryBackup {
  type: 'fenrir-library-backup' | 'oblivion-library-backup';
  appName?: string;
  version: number;
  exportedAt: string;
  books: LibraryBackupBookEntry[];
  settings?: BackupUserSettings;
  readingProgress?: ReadingProgressRecord[];
  progressHistory?: BookProgressHistoryRecord[];
  pronunciationRules?: PronunciationRule[];
  romanNumeralsEnabled?: boolean;
  readingStats?: ReadingStatsBackupPayload;
  autoGlossaries?: Record<string, BookGlossary>;
  encryptedCredentials?: EncryptedCredentialsEnvelope;
}

export interface QuickProgressBookEntry {
  id: string;
  title: string;
  author: string;
  sourceUrl?: string | null;
  currentChapterIndex: number;
  scrollProgress: number;
  lastParagraphIndex?: number;
  readChapters: number[];
  highlights?: BookHighlight[];
  rating?: number;
  notes?: string;
  shelfStatus?: ReadingShelfStatus;
  lastReadAt?: number;
  lastActivityAt?: number;
}

export interface QuickProgressBackupPayload {
  type: 'oblivion-progress-backup';
  appName: 'OBLIVION';
  version: 1;
  exportedAt: string;
  settings: BackupUserSettings;
  books: QuickProgressBookEntry[];
  readingProgress: ReadingProgressRecord[];
  progressHistory: BookProgressHistoryRecord[];
  pronunciationRules: PronunciationRule[];
  romanNumeralsEnabled: boolean;
  readingStats: ReadingStatsBackupPayload;
  autoGlossaries: Record<string, BookGlossary>;
}

export interface ExportBackupOptions {
  includeEncryptedKeys?: boolean;
  encryptionPassword?: string;
  filenameOverride?: string;
}

export interface BackupStreamProgress {
  done: number;
  total: number;
  chaptersDone: number;
  chaptersTotal: number;
  booksDone: number;
  booksTotal: number;
  label: string;
}

export interface BackupConflictAnalysis {
  totalBackupBooks: number;
  totalBackupChapters: number;
  newEntries: LibraryBackupBookEntry[];
  conflictEntries: Array<{
    entry: LibraryBackupBookEntry;
    existingBook: Book;
  }>;
}

export interface InspectedBackupFile {
  kind: 'ndjson-stream' | 'quick-progress' | 'legacy-json';
  isGzip: boolean;
  file: File;
  fileSizeBytes: number;
  largeLegacyJsonWarning: boolean;
  exportedAt: string;
  totalBooks: number;
  totalChapters: number;
  newBookCount: number;
  conflictBookCount: number;
  matchedQuickBookCount?: number;
  statsDaysCount: number;
  glossaryBookCount: number;
  encryptedCredentials?: EncryptedCredentialsEnvelope;
  /** Only populated for tiny quick-progress files or <=60MB legacy JSON */
  quickProgressPayload?: QuickProgressBackupPayload;
  legacyParsedBackup?: ParsedLibraryBackup;
}

export interface BackupRestoreSummary {
  kind: 'ndjson-stream' | 'quick-progress' | 'legacy-json';
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
  restoredChaptersCount: number;
  restoredStatsDays: number;
  restoredGlossaryBooks: number;
  restoredSettings: boolean;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function isNativeGzipSupported(): boolean {
  return (
    typeof CompressionStream !== 'undefined' &&
    typeof DecompressionStream !== 'undefined'
  );
}

function collectCurrentUserSettings(): BackupUserSettings {
  const settings: BackupUserSettings = {
    theme: loadAppTheme(),
    recapEnabled: loadRecapSettingEnabled(),
    recapIntroEnabled: loadRecapIntroEnabled(),
    autoRadarOnStartup: loadAutoRadarOnStartupEnabled()
  };

  if (typeof window !== 'undefined') {
    try {
      const fs = parseInt(localStorage.getItem(FONT_SIZE_KEY) || '', 10);
      if (Number.isFinite(fs) && fs >= 12 && fs <= 32) {
        settings.fontSize = fs;
      }
      const ff = localStorage.getItem(FONT_FAMILY_KEY);
      if (ff === 'serif' || ff === 'sans') {
        settings.fontFamily = ff;
      }
      const pv = localStorage.getItem(PARALLEL_TRANSLATE_VIEW_KEY);
      if (pv === 'true' || pv === 'false') {
        settings.parallelTranslateView = pv === 'true';
      }
      const vm = localStorage.getItem(LIBRARY_VIEW_MODE_KEY);
      if (vm === 'grid' || vm === 'list') {
        settings.libraryViewMode = vm;
      }
    } catch {
      // Ignore storage access errors
    }
  }

  return settings;
}

function restoreUserSettings(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const s = raw as BackupUserSettings;
  let applied = false;

  if (
    s.theme === 'oblivion' ||
    s.theme === 'oled' ||
    s.theme === 'cream' ||
    s.theme === 'neon-green'
  ) {
    setAppTheme(s.theme);
    applied = true;
  }
  if (typeof s.recapEnabled === 'boolean') {
    saveRecapSettingEnabled(s.recapEnabled);
    applied = true;
  }
  if (typeof s.recapIntroEnabled === 'boolean') {
    saveRecapIntroEnabled(s.recapIntroEnabled);
    applied = true;
  }
  if (typeof s.autoRadarOnStartup === 'boolean') {
    saveAutoRadarOnStartupEnabled(s.autoRadarOnStartup);
    applied = true;
  }

  if (typeof window !== 'undefined') {
    try {
      if (typeof s.fontSize === 'number' && Number.isFinite(s.fontSize)) {
        const clamped = Math.max(14, Math.min(26, Math.round(s.fontSize)));
        localStorage.setItem(FONT_SIZE_KEY, String(clamped));
        applied = true;
      }
      if (s.fontFamily === 'serif' || s.fontFamily === 'sans') {
        localStorage.setItem(FONT_FAMILY_KEY, s.fontFamily);
        applied = true;
      }
      if (typeof s.parallelTranslateView === 'boolean') {
        localStorage.setItem(PARALLEL_TRANSLATE_VIEW_KEY, String(s.parallelTranslateView));
        applied = true;
      }
      if (s.libraryViewMode === 'grid' || s.libraryViewMode === 'list') {
        localStorage.setItem(LIBRARY_VIEW_MODE_KEY, s.libraryViewMode);
        applied = true;
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  return applied;
}

function restoreSharedBackupExtras(
  meta: {
    settings?: unknown;
    pronunciationRules?: unknown;
    romanNumeralsEnabled?: unknown;
    readingStats?: unknown;
    autoGlossaries?: unknown;
    autoGlossary?: unknown;
  },
  idRemap?: Map<string, string>
): {
  restoredStatsDays: number;
  restoredGlossaryBooks: number;
  restoredSettings: boolean;
} {
  const restoredSettings = restoreUserSettings(meta.settings);

  if (Array.isArray(meta.pronunciationRules) && meta.pronunciationRules.length > 0) {
    const existingRules = loadPronunciationRules();
    const byId = new Map<string, PronunciationRule>();
    for (const r of existingRules) byId.set(r.id, r);
    for (const rawRule of meta.pronunciationRules) {
      const r = rawRule as Partial<PronunciationRule> | null;
      if (
        r &&
        typeof r.id === 'string' &&
        r.id &&
        typeof r.pattern === 'string' &&
        r.pattern &&
        typeof r.spokenAs === 'string' &&
        !byId.has(r.id)
      ) {
        const mappedBookId =
          typeof r.bookId === 'string' && r.bookId && idRemap?.has(r.bookId)
            ? idRemap.get(r.bookId)!
            : r.bookId;
        byId.set(r.id, {
          id: r.id,
          pattern: r.pattern,
          spokenAs: r.spokenAs,
          matchCase: Boolean(r.matchCase),
          wholeWord: r.wholeWord !== false,
          enabled: r.enabled !== false,
          bookId: mappedBookId ?? null
        });
      }
    }
    savePronunciationRules(Array.from(byId.values()));
  }

  if (typeof meta.romanNumeralsEnabled === 'boolean') {
    saveRomanNumeralsEnabled(meta.romanNumeralsEnabled);
  }

  let restoredStatsDays = 0;
  if (meta.readingStats && typeof meta.readingStats === 'object' && !Array.isArray(meta.readingStats)) {
    const statsRes = importReadingStatsBackup(meta.readingStats as ReadingStatsBackupPayload);
    restoredStatsDays = statsRes.restoredDays;
  }

  let restoredGlossaryBooks = 0;
  const rawGlossaryPayload =
    meta.autoGlossaries && typeof meta.autoGlossaries === 'object' && !Array.isArray(meta.autoGlossaries)
      ? (meta.autoGlossaries as Record<string, BookGlossary>)
      : meta.autoGlossary && typeof meta.autoGlossary === 'object' && !Array.isArray(meta.autoGlossary)
      ? (meta.autoGlossary as Record<string, BookGlossary>)
      : null;

  if (rawGlossaryPayload) {
    let effectiveGlossaryPayload = rawGlossaryPayload;
    if (idRemap && idRemap.size > 0) {
      const remapped: Record<string, BookGlossary> = {};
      for (const [rawBookId, glossaryVal] of Object.entries(rawGlossaryPayload)) {
        if (!glossaryVal || typeof glossaryVal !== 'object') continue;
        const targetId = idRemap.get(rawBookId) || rawBookId;
        const prev = remapped[targetId];
        if (!prev) {
          remapped[targetId] = glossaryVal;
        } else {
          remapped[targetId] = {
            enabled: prev.enabled || glossaryVal.enabled,
            autoExtractAfterTranslate:
              prev.autoExtractAfterTranslate || glossaryVal.autoExtractAfterTranslate,
            entries: [
              ...(Array.isArray(prev.entries) ? prev.entries : []),
              ...(Array.isArray(glossaryVal.entries) ? glossaryVal.entries : [])
            ]
          };
        }
      }
      effectiveGlossaryPayload = remapped;
    }
    const glossaryRes = importAllBookGlossaries(effectiveGlossaryPayload);
    restoredGlossaryBooks = glossaryRes.restoredBooks;
  }

  return { restoredStatsDays, restoredGlossaryBooks, restoredSettings };
}

function normalizeParsedReadingProgress(raw: unknown): ReadingProgressRecord[] {
  const parsedReadingProgress: ReadingProgressRecord[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Partial<ReadingProgressRecord>;
      if (typeof p.bookId !== 'string' || !p.bookId) continue;
      const chapterIndex =
        typeof p.chapterIndex === 'number' && Number.isFinite(p.chapterIndex) && p.chapterIndex >= 0
          ? Math.floor(p.chapterIndex)
          : 0;
      parsedReadingProgress.push({
        bookId: p.bookId,
        chapterIndex,
        chapterId:
          typeof p.chapterId === 'string' && p.chapterId ? p.chapterId : `${p.bookId}_${chapterIndex}`,
        paragraphIndex:
          typeof p.paragraphIndex === 'number' && Number.isFinite(p.paragraphIndex) && p.paragraphIndex >= 0
            ? Math.floor(p.paragraphIndex)
            : 0,
        scrollPercent:
          typeof p.scrollPercent === 'number' && Number.isFinite(p.scrollPercent)
            ? Math.max(0, Math.min(1, p.scrollPercent))
            : 0,
        chapterTitle:
          typeof p.chapterTitle === 'string' && p.chapterTitle.trim()
            ? p.chapterTitle.trim()
            : `Bölüm ${chapterIndex + 1}`,
        updatedAt:
          typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) && p.updatedAt > 0
            ? p.updatedAt
            : Date.now()
      });
    }
  } else if (raw && typeof raw === 'object') {
    for (const [bookIdKey, val] of Object.entries(raw as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const p = val as Partial<ReadingProgressRecord>;
      const bookId = typeof p.bookId === 'string' && p.bookId ? p.bookId : bookIdKey;
      const chapterIndex =
        typeof p.chapterIndex === 'number' && Number.isFinite(p.chapterIndex) && p.chapterIndex >= 0
          ? Math.floor(p.chapterIndex)
          : 0;
      parsedReadingProgress.push({
        bookId,
        chapterIndex,
        chapterId:
          typeof p.chapterId === 'string' && p.chapterId ? p.chapterId : `${bookId}_${chapterIndex}`,
        paragraphIndex:
          typeof p.paragraphIndex === 'number' && Number.isFinite(p.paragraphIndex) && p.paragraphIndex >= 0
            ? Math.floor(p.paragraphIndex)
            : 0,
        scrollPercent:
          typeof p.scrollPercent === 'number' && Number.isFinite(p.scrollPercent)
            ? Math.max(0, Math.min(1, p.scrollPercent))
            : 0,
        chapterTitle:
          typeof p.chapterTitle === 'string' && p.chapterTitle.trim()
            ? p.chapterTitle.trim()
            : `Bölüm ${chapterIndex + 1}`,
        updatedAt:
          typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) && p.updatedAt > 0
            ? p.updatedAt
            : Date.now()
      });
    }
  }
  return parsedReadingProgress;
}

function normalizeParsedProgressHistory(raw: unknown): BookProgressHistoryRecord[] {
  const parsedProgressHistory: BookProgressHistoryRecord[] = [];
  const normalizeHistList = (rawEntries: unknown[], bookId: string): ProgressHistoryEntry[] => {
    const out: ProgressHistoryEntry[] = [];
    for (const item of rawEntries) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Partial<ProgressHistoryEntry>;
      const chapterIndex =
        typeof e.chapterIndex === 'number' && Number.isFinite(e.chapterIndex) && e.chapterIndex >= 0
          ? Math.floor(e.chapterIndex)
          : 0;
      const paragraphIndex =
        typeof e.paragraphIndex === 'number' && Number.isFinite(e.paragraphIndex) && e.paragraphIndex >= 0
          ? Math.floor(e.paragraphIndex)
          : 0;
      const updatedAt =
        typeof e.updatedAt === 'number' && Number.isFinite(e.updatedAt) && e.updatedAt > 0
          ? e.updatedAt
          : Date.now();
      out.push({
        id:
          typeof e.id === 'string' && e.id
            ? e.id
            : `${bookId}_${chapterIndex}_${paragraphIndex}_${updatedAt}`,
        bookId,
        chapterIndex,
        chapterId:
          typeof e.chapterId === 'string' && e.chapterId ? e.chapterId : `${bookId}_${chapterIndex}`,
        chapterTitle:
          typeof e.chapterTitle === 'string' && e.chapterTitle.trim()
            ? e.chapterTitle.trim()
            : `Bölüm ${chapterIndex + 1}`,
        paragraphIndex,
        scrollPercent:
          typeof e.scrollPercent === 'number' && Number.isFinite(e.scrollPercent)
            ? Math.max(0, Math.min(1, e.scrollPercent))
            : 0,
        bookPercent:
          typeof e.bookPercent === 'number' && Number.isFinite(e.bookPercent)
            ? Math.max(0, Math.min(100, Math.round(e.bookPercent)))
            : 0,
        updatedAt
      });
    }
    return out;
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<BookProgressHistoryRecord>;
      if (typeof rec.bookId !== 'string' || !rec.bookId || !Array.isArray(rec.entries)) continue;
      const entries = normalizeHistList(rec.entries, rec.bookId);
      if (entries.length > 0) {
        parsedProgressHistory.push({
          bookId: rec.bookId,
          entries,
          updatedAt:
            typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
              ? rec.updatedAt
              : entries[0].updatedAt
        });
      }
    }
  } else if (raw && typeof raw === 'object') {
    for (const [bookIdKey, val] of Object.entries(raw as Record<string, unknown>)) {
      if (Array.isArray(val)) {
        const entries = normalizeHistList(val, bookIdKey);
        if (entries.length > 0) {
          parsedProgressHistory.push({
            bookId: bookIdKey,
            entries,
            updatedAt: entries[0].updatedAt
          });
        }
      }
    }
  }
  return parsedProgressHistory;
}

function sanitizeRestoredBookObject(
  rawBook: Partial<Book> & { coverBase64?: unknown },
  coverOverride?: unknown
): { book: Book & { coverBase64?: string | null }; coverBase64: string | null } {
  const rawCoverCandidate =
    typeof coverOverride === 'string' && coverOverride.trim()
      ? coverOverride
      : typeof rawBook.coverBase64 === 'string' && rawBook.coverBase64.trim()
      ? rawBook.coverBase64
      : rawBook.coverImage ?? rawBook.cover;
  const sanitizedCover = sanitizeCoverImageReference(rawCoverCandidate);
  const sanitizedCoverBase64 =
    sanitizedCover && sanitizedCover.startsWith('data:') ? sanitizedCover : null;

  const cleanBook: Book & { coverBase64?: string | null } = {
    id: String(rawBook.id),
    title: String(rawBook.title || 'Adsız Kitap'),
    author: typeof rawBook.author === 'string' ? rawBook.author : 'Bilinmeyen Yazar',
    format: rawBook.format === 'epub' ? 'epub' : 'txt',
    cover: sanitizedCover,
    coverImage: sanitizedCover,
    coverBase64: sanitizedCoverBase64,
    rating: typeof rawBook.rating === 'number' ? rawBook.rating : 0,
    notes: typeof rawBook.notes === 'string' ? rawBook.notes : '',
    totalChapters:
      typeof rawBook.totalChapters === 'number' && rawBook.totalChapters >= 0
        ? Math.floor(rawBook.totalChapters)
        : 0,
    currentChapterIndex:
      typeof rawBook.currentChapterIndex === 'number' ? rawBook.currentChapterIndex : 0,
    scrollProgress: typeof rawBook.scrollProgress === 'number' ? rawBook.scrollProgress : 0,
    lastParagraphIndex:
      typeof rawBook.lastParagraphIndex === 'number' ? rawBook.lastParagraphIndex : undefined,
    readChapters: Array.isArray(rawBook.readChapters)
      ? rawBook.readChapters.filter((n): n is number => typeof n === 'number')
      : [],
    lastReadTime: typeof rawBook.lastReadTime === 'number' ? rawBook.lastReadTime : Date.now(),
    lastReadAt:
      typeof rawBook.lastReadAt === 'number'
        ? rawBook.lastReadAt
        : typeof rawBook.lastReadTime === 'number'
        ? rawBook.lastReadTime
        : Date.now(),
    createdAt: typeof rawBook.createdAt === 'number' ? rawBook.createdAt : Date.now(),
    addedAt:
      typeof rawBook.addedAt === 'number'
        ? rawBook.addedAt
        : typeof rawBook.createdAt === 'number'
        ? rawBook.createdAt
        : Date.now(),
    lastActivityAt:
      typeof rawBook.lastActivityAt === 'number' ? rawBook.lastActivityAt : undefined,
    sourceUrl: typeof rawBook.sourceUrl === 'string' ? rawBook.sourceUrl : null,
    lastScrapedChapterUrl:
      typeof rawBook.lastScrapedChapterUrl === 'string'
        ? rawBook.lastScrapedChapterUrl
        : null,
    pendingNewCount:
      typeof rawBook.pendingNewCount === 'number' ? rawBook.pendingNewCount : 0,
    lastUpdateCheckAt:
      typeof rawBook.lastUpdateCheckAt === 'number' ? rawBook.lastUpdateCheckAt : undefined,
    autoTranslateNewChapters: Boolean(rawBook.autoTranslateNewChapters),
    autoDownloadTranslatedEpub: Boolean(rawBook.autoDownloadTranslatedEpub),
    termDictionary: Array.isArray(rawBook.termDictionary) ? rawBook.termDictionary : [],
    highlights: Array.isArray(rawBook.highlights) ? rawBook.highlights : [],
    shelfStatus:
      rawBook.shelfStatus === 'reading' ||
      rawBook.shelfStatus === 'awaiting_update' ||
      rawBook.shelfStatus === 'completed'
        ? rawBook.shelfStatus
        : undefined,
    metadataTranslated: Boolean(rawBook.metadataTranslated),
    translationStyle:
      rawBook.translationStyle === 'xianxia' ||
      rawBook.translationStyle === 'litrpg' ||
      rawBook.translationStyle === 'dark_fantasy' ||
      rawBook.translationStyle === 'modern'
        ? rawBook.translationStyle
        : undefined,
    translationState: rawBook.translationState
  };

  return { book: cleanBook, coverBase64: sanitizedCoverBase64 };
}

function sanitizeBackupChapterPayload(
  raw: Record<string, unknown>,
  fallbackIndex: number
): BackupChapterPayload {
  const index =
    typeof raw.index === 'number' && Number.isFinite(raw.index) && raw.index >= 0
      ? Math.floor(raw.index)
      : fallbackIndex;
  const contentRaw =
    typeof raw.content === 'string'
      ? raw.content
      : typeof raw.translatedContent === 'string'
      ? raw.translatedContent
      : '<p></p>';
  return {
    index,
    title: typeof raw.title === 'string' && raw.title ? raw.title : `Bölüm ${index + 1}`,
    content: sanitizeChapterHtml(contentRaw, { allowInternalImageRefs: true }),
    sourceUrl: typeof raw.sourceUrl === 'string' ? raw.sourceUrl : undefined,
    sourceOrder:
      typeof raw.sourceOrder === 'number' && Number.isFinite(raw.sourceOrder)
        ? raw.sourceOrder
        : undefined,
    translationStatus:
      raw.translationStatus === 'translated' || raw.status === 'translated'
        ? 'translated'
        : raw.translationStatus === 'faulty' || raw.status === 'faulty'
        ? 'faulty'
        : undefined,
    translatedAt: typeof raw.translatedAt === 'number' ? raw.translatedAt : undefined,
    translationRepairAttempts:
      typeof raw.translationRepairAttempts === 'number'
        ? raw.translationRepairAttempts
        : undefined,
    translationIssueReason:
      typeof raw.translationIssueReason === 'string' ? raw.translationIssueReason : undefined,
    originalWordCount:
      typeof raw.originalWordCount === 'number' ? raw.originalWordCount : undefined
  };
}

function makeTitleAuthorKey(book: Pick<Book, 'title' | 'author'>): string {
  return `${book.title.trim().toLowerCase()}::${(book.author || '').trim().toLowerCase()}`;
}

// ============================================================================
// 1. STREAMING FULL BACKUP EXPORT (NDJSON + Native Gzip .oblivion.gz)
// ============================================================================

export async function exportLibraryBackupBlob(
  onProgress?: (done: number, total: number, detail?: BackupStreamProgress) => void,
  options?: ExportBackupOptions
): Promise<{
  blob: Blob;
  bookCount: number;
  chapterCount: number;
  filename: string;
  compressed: boolean;
  includedEncryptedCredentials: boolean;
}> {
  let encryptedCredentials: EncryptedCredentialsEnvelope | undefined;
  if (options?.includeEncryptedKeys) {
    let serverPoolLabels: string[] = [];
    try {
      const poolRes = await fetch('/api/pool/status', { headers: buildApiHeaders() });
      if (poolRes.ok) {
        const poolData = (await poolRes.json()) as {
          keys?: Array<{ label?: string }>;
        };
        if (Array.isArray(poolData.keys)) {
          serverPoolLabels = poolData.keys
            .map((k) => (typeof k.label === 'string' ? k.label : ''))
            .filter(Boolean);
        }
      }
    } catch {
      // Offline export still works cleanly without pool labels
    }

    const mergedKeys = Array.from(
      new Set([...getLocalGeminiRawKeys(), ...getInMemoryBackupKeys()])
    );

    const vault: BackupApiKeysVault = {
      exportedAt: new Date().toISOString(),
      sessionAccessPin: getSessionAccessPin() || undefined,
      customApiKeys: mergedKeys,
      serverPoolLabels
    };
    encryptedCredentials = await encryptApiKeysVault(
      vault,
      options.encryptionPassword || ''
    );
  }

  const [books, totalChaptersEstimated, progressExport] = await Promise.all([
    FenrirDB.getBooksMetadata(),
    FenrirDB.getTotalChapterCount(),
    FenrirDB.exportAllProgressData()
  ]);

  const readingStatsBackup = exportReadingStatsBackup();
  const autoGlossariesBackup = exportAllBookGlossaries();
  const settingsSnapshot = collectCurrentUserSettings();

  const encoder = new TextEncoder();
  const useGzip = typeof CompressionStream !== 'undefined';

  let cs: CompressionStream | null = null;
  let writer: WritableStreamDefaultWriter<BufferSource> | null = null;
  let readerDrainPromise: Promise<void> | null = null;
  const outputChunks: Uint8Array[] = [];

  if (useGzip) {
    cs = new CompressionStream('gzip');
    writer = cs.writable.getWriter();
    const readable = cs.readable;
    readerDrainPromise = (async () => {
      const reader = readable.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            outputChunks.push(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
    })();
  }

  const emitNdjsonLine = async (record: Record<string, unknown>): Promise<void> => {
    const encoded = encoder.encode(`${JSON.stringify(record)}\n`);
    if (writer) {
      await writer.write(encoded);
    } else {
      outputChunks.push(encoded);
    }
  };

  try {
    // Line 1: meta
    const metaLine: Record<string, unknown> = {
      type: 'meta',
      format: 'oblivion-ndjson-v2',
      appName: 'OBLIVION',
      version: 4,
      exportedAt: new Date().toISOString(),
      settings: settingsSnapshot,
      pronunciationRules: loadPronunciationRules(),
      romanNumeralsEnabled: loadRomanNumeralsEnabled(),
      readingStats: readingStatsBackup,
      autoGlossaries: autoGlossariesBackup,
      autoGlossary: autoGlossariesBackup,
      readingProgress: progressExport.readingProgress,
      progressHistory: progressExport.progressHistory
    };
    if (encryptedCredentials) {
      metaLine.encryptedCredentials = encryptedCredentials;
    }
    await emitNdjsonLine(metaLine);

    let chaptersDone = 0;
    const chaptersTarget = Math.max(
      totalChaptersEstimated,
      books.reduce((acc, b) => acc + (b.totalChapters || 0), 0)
    );

    const report = (booksDone: number) => {
      const totalForLabel = Math.max(chaptersTarget, chaptersDone);
      const label =
        totalForLabel > 0
          ? `Yedekleniyor: ${chaptersDone.toLocaleString('tr-TR')} / ${totalForLabel.toLocaleString('tr-TR')} bölüm...`
          : `Yedekleniyor: ${booksDone} / ${books.length} kitap...`;
      onProgress?.(booksDone, Math.max(1, books.length), {
        done: chaptersDone,
        total: Math.max(1, totalForLabel),
        chaptersDone,
        chaptersTotal: totalForLabel,
        booksDone,
        booksTotal: books.length,
        label
      });
    };

    report(0);

    for (let i = 0; i < books.length; i++) {
      const book = books[i];
      const [metas, coverDataUrl] = await Promise.all([
        FenrirDB.getBookChapterSummaries(book.id),
        FenrirDB.resolveBookCoverDataUrl(book)
      ]);

      const coverBase64 =
        coverDataUrl && coverDataUrl.startsWith('data:') ? coverDataUrl : null;
      const nonDataCoverUrl =
        coverDataUrl && !coverDataUrl.startsWith('data:') ? coverDataUrl : null;

      const exportBook: Book & { coverBase64?: string | null; chapters?: never[] } = {
        ...book,
        totalChapters: metas.length || book.totalChapters || 0,
        cover: nonDataCoverUrl,
        chapters: []
      };
      // Store Base64 cover ONLY once in top-level entry.coverBase64 (never duplicate inside book)
      delete exportBook.coverImage;
      delete exportBook.coverBase64;

      // Book metadata line (zero chapter bodies embedded)
      await emitNdjsonLine({
        type: 'book',
        book: exportBook,
        coverBase64
      });

      // Stream chapters in small chunks via IndexedDB batched body reads
      for (let offset = 0; offset < metas.length; offset += EXPORT_CHAPTER_CHUNK_SIZE) {
        const metaSlice = metas.slice(offset, offset + EXPORT_CHAPTER_CHUNK_SIZE);
        const batch = await FenrirDB.getChapterBodiesBatch(book.id, metaSlice);

        for (const item of batch) {
          if (!item) continue;
          const ch = item.meta;
          const inlinedContent = await FenrirDB.inlineBookImagesAsDataUrls(item.content || '');
          const chapterPayload: BackupChapterPayload = {
            index: ch.index,
            title: ch.title,
            content: inlinedContent,
            sourceUrl: ch.sourceUrl,
            sourceOrder: ch.sourceOrder,
            translationStatus: ch.translationStatus,
            translatedAt: ch.translatedAt,
            translationRepairAttempts: ch.translationRepairAttempts,
            translationIssueReason: ch.translationIssueReason,
            originalWordCount: ch.originalWordCount
          };

          await emitNdjsonLine({
            type: 'chapter',
            bookId: book.id,
            chapter: chapterPayload
          });

          chaptersDone += 1;
          if (chaptersDone % EXPORT_YIELD_EVERY_CHAPTERS === 0) {
            report(i);
            await yieldToEventLoop();
          }
        }

        report(i);
        await yieldToEventLoop();
      }

      report(i + 1);
    }

    if (writer && readerDrainPromise) {
      await writer.close();
      await readerDrainPromise;
    }

    const blobParts = outputChunks.map(
      (chunk) => chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer
    );
    const blob = useGzip
      ? new Blob(blobParts, { type: 'application/gzip' })
      : new Blob(blobParts, { type: 'application/x-ndjson;charset=utf-8' });

    const dateTag = new Date().toISOString().slice(0, 10);
    const defaultFilename = useGzip
      ? `oblivion-yedek-${dateTag}.oblivion.gz`
      : `oblivion-yedek-${dateTag}.oblivion.ndjson`;

    return {
      blob,
      bookCount: books.length,
      chapterCount: chaptersDone,
      filename: options?.filenameOverride || defaultFilename,
      compressed: useGzip,
      includedEncryptedCredentials: Boolean(encryptedCredentials)
    };
  } catch (err) {
    if (writer) {
      await writer.abort(err).catch(() => {});
    }
    throw err;
  }
}

// ============================================================================
// 2. QUICK PROGRESS BACKUP EXPORT (< 1 MB JSON — NO CHAPTER TEXT)
// ============================================================================

export async function exportQuickProgressBackupBlob(): Promise<{
  blob: Blob;
  bookCount: number;
  filename: string;
}> {
  const [books, progressExport] = await Promise.all([
    FenrirDB.getBooksMetadata(),
    FenrirDB.exportAllProgressData()
  ]);

  const lightBooks: QuickProgressBookEntry[] = books.map((b) => ({
    id: b.id,
    title: b.title,
    author: b.author || 'Bilinmeyen Yazar',
    sourceUrl: b.sourceUrl ?? null,
    currentChapterIndex: b.currentChapterIndex || 0,
    scrollProgress: b.scrollProgress || 0,
    lastParagraphIndex: b.lastParagraphIndex,
    readChapters: Array.isArray(b.readChapters) ? b.readChapters : [],
    highlights: Array.isArray(b.highlights) ? b.highlights : [],
    rating: b.rating || 0,
    notes: b.notes || '',
    shelfStatus: b.shelfStatus,
    lastReadAt: b.lastReadAt ?? b.lastReadTime,
    lastActivityAt: b.lastActivityAt
  }));

  const payload: QuickProgressBackupPayload = {
    type: 'oblivion-progress-backup',
    appName: 'OBLIVION',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: collectCurrentUserSettings(),
    books: lightBooks,
    readingProgress: progressExport.readingProgress,
    progressHistory: progressExport.progressHistory,
    pronunciationRules: loadPronunciationRules(),
    romanNumeralsEnabled: loadRomanNumeralsEnabled(),
    readingStats: exportReadingStatsBackup(),
    autoGlossaries: exportAllBookGlossaries()
  };

  const blob = new Blob([JSON.stringify(payload)], {
    type: 'application/json;charset=utf-8'
  });
  const dateTag = new Date().toISOString().slice(0, 10);

  return {
    blob,
    bookCount: lightBooks.length,
    filename: `oblivion-hizli-ilerleme-${dateTag}.json`
  };
}

// ============================================================================
// 3. STREAMING LINE READER (Gzip + Plain NDJSON) & AUTO-DETECTION
// ============================================================================

async function isFileGzipped(file: File): Promise<boolean> {
  if (file.size >= 2) {
    const headerBuf = await file.slice(0, 2).arrayBuffer();
    const bytes = new Uint8Array(headerBuf);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      return true;
    }
  }
  return file.name.toLowerCase().endsWith('.gz');
}

async function readHeadSnippet(file: File, isGzip: boolean, maxChars = 1024): Promise<string> {
  if (!isGzip) {
    return file.slice(0, Math.min(file.size, maxChars * 2)).text();
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Bu tarayıcı Gzip (.gz) sıkıştırmasını açmayı desteklemiyor.');
  }
  const textStream = file
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .pipeThrough(new TextDecoderStream());
  const reader = textStream.getReader();
  let snippet = '';
  try {
    while (snippet.length < maxChars) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) snippet += value;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return snippet.slice(0, maxChars);
}

async function streamTextLines(
  file: File,
  isGzip: boolean,
  onLine: (line: string, lineNumber: number) => Promise<void> | void
): Promise<void> {
  let byteStream = file.stream();
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Bu tarayıcı Gzip (.gz) dosyalarını açmayı desteklemiyor.');
    }
    byteStream = byteStream.pipeThrough(new DecompressionStream('gzip'));
  }

  const textStream = byteStream.pipeThrough(new TextDecoderStream());
  const reader = textStream.getReader();
  let buffer = '';
  let lineNumber = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      buffer += value;

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const trimmed = rawLine.trim();
        if (trimmed) {
          lineNumber += 1;
          await onLine(trimmed, lineNumber);
        }
        newlineIdx = buffer.indexOf('\n');
      }
    }

    const trailing = buffer.trim();
    if (trailing) {
      lineNumber += 1;
      await onLine(trailing, lineNumber);
    }
  } finally {
    reader.releaseLock();
  }
}

// ============================================================================
// 4. LIGHTWEIGHT BACKUP INSPECTION (PASS 1 — ZERO CHAPTER CONTENT IN RAM)
// ============================================================================

export async function inspectBackupFile(
  file: File,
  existingBooks: Book[],
  onScanProgress?: (label: string) => void
): Promise<InspectedBackupFile> {
  const isGzip = await isFileGzipped(file);
  const head = (await readHeadSnippet(file, isGzip, 1024)).trimStart();
  const lowerName = file.name.toLowerCase();

  const looksLikeNdjson =
    isGzip ||
    lowerName.endsWith('.ndjson') ||
    lowerName.endsWith('.jsonl') ||
    head.includes('"oblivion-ndjson-v2"') ||
    (head.startsWith('{') && head.includes('"type":"meta"') && head.includes('\n'));

  const byId = new Map<string, Book>();
  const byTitleAuthor = new Map<string, Book>();
  for (const existing of existingBooks) {
    byId.set(existing.id, existing);
    byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
  }

  // Case A: Streaming NDJSON v2 (gzip or uncompressed) — scan line by line without loading chapters
  if (looksLikeNdjson) {
    let validMetaSeen = false;
    let exportedAt = '';
    let totalBooks = 0;
    let totalChapters = 0;
    let newBookCount = 0;
    let conflictBookCount = 0;
    let statsDaysCount = 0;
    let glossaryBookCount = 0;
    let encryptedCredentials: EncryptedCredentialsEnvelope | undefined;

    await streamTextLines(file, isGzip, async (line, lineNum) => {
      // Fast-path chapter counting: NEVER allocate or JSON.parse giant chapter HTML in Pass 1!
      if (line.startsWith('{"type":"chapter"') || line.startsWith('{"type": "chapter"')) {
        totalChapters += 1;
        if (totalChapters % 400 === 0) {
          onScanProgress?.(
            `Yedek taranıyor: ${totalBooks} kitap · ${totalChapters.toLocaleString('tr-TR')} bölüm...`
          );
          await yieldToEventLoop();
        }
        return;
      }

      if (lineNum === 1 || line.startsWith('{"type":"meta"') || line.startsWith('{"type":"book"')) {
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }

        if (obj.type === 'meta') {
          if (obj.format === 'oblivion-ndjson-v2' || obj.appName === 'OBLIVION') {
            validMetaSeen = true;
          }
          if (typeof obj.exportedAt === 'string') exportedAt = obj.exportedAt;
          const rs = obj.readingStats as ReadingStatsBackupPayload | undefined;
          if (rs?.days && typeof rs.days === 'object') {
            statsDaysCount = Object.keys(rs.days).length;
          }
          const ag = (obj.autoGlossaries || obj.autoGlossary) as Record<string, unknown> | undefined;
          if (ag && typeof ag === 'object' && !Array.isArray(ag)) {
            glossaryBookCount = Object.keys(ag).length;
          }
          if (isEncryptedCredentialsEnvelope(obj.encryptedCredentials)) {
            encryptedCredentials = obj.encryptedCredentials;
          }
        } else if (obj.type === 'book' && obj.book && typeof obj.book === 'object') {
          const b = obj.book as Partial<Book>;
          if (typeof b.id === 'string' && b.title) {
            totalBooks += 1;
            const match =
              byId.get(b.id) ||
              byTitleAuthor.get(
                makeTitleAuthorKey({
                  title: String(b.title),
                  author: typeof b.author === 'string' ? b.author : ''
                })
              );
            if (match) {
              conflictBookCount += 1;
            } else {
              newBookCount += 1;
            }
          }
        }
      }
    });

    if (!validMetaSeen && totalBooks === 0) {
      throw new Error('Bu dosya geçerli bir OBLIVION akışlı yedek (.oblivion.gz / .ndjson) değil.');
    }

    return {
      kind: 'ndjson-stream',
      isGzip,
      file,
      fileSizeBytes: file.size,
      largeLegacyJsonWarning: false,
      exportedAt,
      totalBooks,
      totalChapters,
      newBookCount,
      conflictBookCount,
      statsDaysCount,
      glossaryBookCount,
      encryptedCredentials
    };
  }

  // Case B: Quick Progress Backup (< 1 MB JSON)
  if (head.includes('"oblivion-progress-backup"')) {
    const raw = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Hızlı ilerleme yedeği geçerli bir JSON değil.');
    }
    const obj = parsed as Partial<QuickProgressBackupPayload>;
    if (obj?.type !== 'oblivion-progress-backup' || !Array.isArray(obj.books)) {
      throw new Error('Geçersiz hızlı ilerleme yedeği biçimi.');
    }

    let matchedQuickBookCount = 0;
    for (const b of obj.books) {
      if (!b || typeof b.id !== 'string') continue;
      const match =
        byId.get(b.id) ||
        byTitleAuthor.get(makeTitleAuthorKey({ title: b.title || '', author: b.author || '' }));
      if (match) matchedQuickBookCount += 1;
    }

    return {
      kind: 'quick-progress',
      isGzip: false,
      file,
      fileSizeBytes: file.size,
      largeLegacyJsonWarning: false,
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
      totalBooks: obj.books.length,
      totalChapters: 0,
      newBookCount: 0,
      conflictBookCount: matchedQuickBookCount,
      matchedQuickBookCount,
      statsDaysCount: obj.readingStats?.days ? Object.keys(obj.readingStats.days).length : 0,
      glossaryBookCount: obj.autoGlossaries ? Object.keys(obj.autoGlossaries).length : 0,
      quickProgressPayload: obj as QuickProgressBackupPayload
    };
  }

  // Case C: Legacy single-object .json backup
  if (file.size > LARGE_LEGACY_JSON_WARN_BYTES) {
    // Warn the user BEFORE allocating a >60 MB string in RAM
    const isLikelyOblivion =
      head.includes('"fenrir-library-backup"') || head.includes('"oblivion-library-backup"');
    if (!isLikelyOblivion) {
      throw new Error('Bu dosya geçerli bir OBLIVION kütüphane yedeği değil.');
    }
    return {
      kind: 'legacy-json',
      isGzip: false,
      file,
      fileSizeBytes: file.size,
      largeLegacyJsonWarning: true,
      exportedAt: '',
      totalBooks: 0,
      totalChapters: 0,
      newBookCount: 0,
      conflictBookCount: 0,
      statsDaysCount: 0,
      glossaryBookCount: 0
    };
  }

  onScanProgress?.('Klasik JSON yedeği okunuyor...');
  const legacyParsed = await parseLibraryBackupFile(file);
  const analysis = analyzeBackupConflicts(legacyParsed, existingBooks);
  return {
    kind: 'legacy-json',
    isGzip: false,
    file,
    fileSizeBytes: file.size,
    largeLegacyJsonWarning: false,
    exportedAt: legacyParsed.exportedAt,
    totalBooks: analysis.totalBackupBooks,
    totalChapters: analysis.totalBackupChapters,
    newBookCount: analysis.newEntries.length,
    conflictBookCount: analysis.conflictEntries.length,
    statsDaysCount: legacyParsed.readingStats?.days
      ? Object.keys(legacyParsed.readingStats.days).length
      : 0,
    glossaryBookCount: legacyParsed.autoGlossaries
      ? Object.keys(legacyParsed.autoGlossaries).length
      : 0,
    encryptedCredentials: legacyParsed.encryptedCredentials,
    legacyParsedBackup: legacyParsed
  };
}

// ============================================================================
// 5. STREAMING & BATCHED RESTORE EXECUTION (PASS 2)
// ============================================================================

export async function applyBackupRestoreFromFile(
  inspected: InspectedBackupFile,
  existingBooks: Book[],
  conflictStrategy: 'skip' | 'update',
  onProgress?: (progress: BackupStreamProgress) => void
): Promise<BackupRestoreSummary> {
  const byId = new Map<string, Book>();
  const byTitleAuthor = new Map<string, Book>();
  for (const existing of existingBooks) {
    byId.set(existing.id, existing);
    byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
  }

  // ---- PATH A: Quick Progress Backup (never deletes or overwrites chapter bodies) ----
  if (inspected.kind === 'quick-progress' && inspected.quickProgressPayload) {
    const payload = inspected.quickProgressPayload;
    const progressByBookId = new Map<string, ReadingProgressRecord>();
    for (const p of normalizeParsedReadingProgress(payload.readingProgress)) {
      progressByBookId.set(p.bookId, p);
    }
    const historyByBookId = new Map<string, ProgressHistoryEntry[]>();
    for (const h of normalizeParsedProgressHistory(payload.progressHistory)) {
      historyByBookId.set(h.bookId, h.entries);
    }

    let updatedCount = 0;
    let skippedCount = 0;
    const totalBooks = payload.books.length;
    const idRemap = new Map<string, string>();

    for (let i = 0; i < totalBooks; i++) {
      const item = payload.books[i];
      if (!item || typeof item.id !== 'string') continue;
      const existing =
        byId.get(item.id) ||
        byTitleAuthor.get(makeTitleAuthorKey({ title: item.title || '', author: item.author || '' }));
      if (!existing) {
        skippedCount += 1;
        continue;
      }

      if (existing.id !== item.id) {
        idRemap.set(item.id, existing.id);
      }

      await FenrirDB.applyQuickProgressRestoreForBook({
        targetBookId: existing.id,
        currentChapterIndex: item.currentChapterIndex || 0,
        scrollProgress: item.scrollProgress || 0,
        lastParagraphIndex: item.lastParagraphIndex,
        readChapters: item.readChapters,
        highlights: item.highlights,
        rating: item.rating,
        notes: item.notes,
        shelfStatus: item.shelfStatus,
        sourceUrl: item.sourceUrl,
        backupProgress: progressByBookId.get(item.id) || progressByBookId.get(existing.id) || null,
        backupHistory: historyByBookId.get(item.id) || historyByBookId.get(existing.id)
      });

      updatedCount += 1;
      onProgress?.({
        done: i + 1,
        total: Math.max(1, totalBooks),
        chaptersDone: 0,
        chaptersTotal: 0,
        booksDone: i + 1,
        booksTotal: totalBooks,
        label: `İlerleme güncelleniyor: ${updatedCount} kitap...`
      });
    }

    const extras = restoreSharedBackupExtras(payload, idRemap);
    return {
      kind: 'quick-progress',
      addedCount: 0,
      updatedCount,
      skippedCount,
      restoredChaptersCount: 0,
      ...extras
    };
  }

  // ---- PATH B: Streaming NDJSON v2 (gzip or plain) — 60-chapter batched IDB writes ----
  if (inspected.kind === 'ndjson-stream') {
    let addedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let restoredChaptersCount = 0;
    let booksProcessed = 0;
    let extrasResult = {
      restoredStatsDays: 0,
      restoredGlossaryBooks: 0,
      restoredSettings: false
    };

    const progressByBookId = new Map<string, ReadingProgressRecord>();
    const historyByBookId = new Map<string, ProgressHistoryEntry[]>();
    const idRemap = new Map<string, string>();
    let pendingMetaExtras: Record<string, unknown> | null = null;

    let activeBook: {
      sourceBookId: string;
      effectiveId: string;
      isExistingBook: boolean;
      bookSnapshot: Book;
      inlineImgSeq: number;
      writtenChapters: number;
      chapterBatch: FenrirDB.StreamingChapterRestoreInput[];
    } | null = null;
    let skippingSourceBookId: string | null = null;

    const totalExpectedChapters = Math.max(0, inspected.totalChapters);
    const totalExpectedBooks = Math.max(1, inspected.totalBooks);

    const emitRestoreProgress = () => {
      const denom = Math.max(totalExpectedChapters, restoredChaptersCount, 1);
      onProgress?.({
        done: restoredChaptersCount,
        total: denom,
        chaptersDone: restoredChaptersCount,
        chaptersTotal: totalExpectedChapters,
        booksDone: booksProcessed,
        booksTotal: totalExpectedBooks,
        label:
          totalExpectedChapters > 0
            ? `Geri yükleniyor: ${restoredChaptersCount.toLocaleString('tr-TR')} / ${totalExpectedChapters.toLocaleString('tr-TR')} bölüm işlendi...`
            : `Geri yükleniyor: ${restoredChaptersCount.toLocaleString('tr-TR')} bölüm işlendi...`
      });
    };

    const flushActiveBatch = async () => {
      if (!activeBook || activeBook.chapterBatch.length === 0) return;
      const batch = activeBook.chapterBatch;
      activeBook.chapterBatch = [];
      activeBook.inlineImgSeq = await FenrirDB.writeStreamingChaptersBatch(
        activeBook.effectiveId,
        batch,
        activeBook.inlineImgSeq
      );
      activeBook.writtenChapters += batch.length;
      restoredChaptersCount += batch.length;
      emitRestoreProgress();
      await yieldToEventLoop();
    };

    const finishActiveBook = async () => {
      if (!activeBook) return;
      await flushActiveBatch();
      await FenrirDB.finalizeStreamingBookRestore(
        activeBook.effectiveId,
        activeBook.writtenChapters
      );
      await FenrirDB.restoreProgressFromBackupForBook({
        targetBookId: activeBook.effectiveId,
        isExistingBook: activeBook.isExistingBook,
        backupProgress:
          progressByBookId.get(activeBook.sourceBookId) ||
          progressByBookId.get(activeBook.effectiveId) ||
          null,
        backupHistory:
          historyByBookId.get(activeBook.sourceBookId) ||
          historyByBookId.get(activeBook.effectiveId),
        legacyBook: activeBook.bookSnapshot
      });
      activeBook = null;
    };

    await streamTextLines(inspected.file, inspected.isGzip, async (line) => {
      // Fast-skip chapters of skipped books without heavy HTML sanitization or full allocations
      if (
        skippingSourceBookId &&
        (line.startsWith('{"type":"chapter"') || line.startsWith('{"type": "chapter"')) &&
        line.includes(`"bookId":"${skippingSourceBookId}"`)
      ) {
        return;
      }

      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      if (record.type === 'meta') {
        for (const p of normalizeParsedReadingProgress(record.readingProgress)) {
          progressByBookId.set(p.bookId, p);
        }
        for (const h of normalizeParsedProgressHistory(record.progressHistory)) {
          historyByBookId.set(h.bookId, h.entries);
        }
        // Defer glossary/pronunciation restore until all books are processed so idRemap is complete
        pendingMetaExtras = record;
        return;
      }

      if (record.type === 'book' && record.book && typeof record.book === 'object') {
        await finishActiveBook();
        skippingSourceBookId = null;

        const rawBook = record.book as Partial<Book> & { coverBase64?: unknown };
        if (typeof rawBook.id !== 'string' || !rawBook.title) return;

        const sanitized = sanitizeRestoredBookObject(rawBook, record.coverBase64);
        const match =
          byId.get(sanitized.book.id) || byTitleAuthor.get(makeTitleAuthorKey(sanitized.book));
        booksProcessed += 1;

        if (match && conflictStrategy === 'skip') {
          skippingSourceBookId = sanitized.book.id;
          skippedCount += 1;
          emitRestoreProgress();
          return;
        }

        const handle = await FenrirDB.beginStreamingBookRestore(
          sanitized.book,
          match ? match.id : undefined,
          { coverBase64: sanitized.coverBase64 }
        );

        if (handle.effectiveId !== sanitized.book.id) {
          idRemap.set(sanitized.book.id, handle.effectiveId);
        }

        if (handle.outcome === 'updated') {
          updatedCount += 1;
        } else {
          addedCount += 1;
        }

        activeBook = {
          sourceBookId: sanitized.book.id,
          effectiveId: handle.effectiveId,
          isExistingBook: Boolean(match),
          bookSnapshot: sanitized.book,
          inlineImgSeq: 0,
          writtenChapters: 0,
          chapterBatch: []
        };
        emitRestoreProgress();
        return;
      }

      if (record.type === 'chapter' && record.chapter && typeof record.chapter === 'object') {
        const chapterBookId = typeof record.bookId === 'string' ? record.bookId : '';
        if (skippingSourceBookId && chapterBookId === skippingSourceBookId) {
          return;
        }
        if (!activeBook || (chapterBookId && chapterBookId !== activeBook.sourceBookId)) {
          return;
        }

        const cleanCh = sanitizeBackupChapterPayload(
          record.chapter as Record<string, unknown>,
          activeBook.writtenChapters + activeBook.chapterBatch.length
        );
        activeBook.chapterBatch.push(cleanCh);

        if (activeBook.chapterBatch.length >= IMPORT_CHAPTER_BATCH_SIZE) {
          await flushActiveBatch();
        }
      }
    });

    await finishActiveBook();

    if (pendingMetaExtras) {
      extrasResult = restoreSharedBackupExtras(pendingMetaExtras, idRemap);
    }

    return {
      kind: 'ndjson-stream',
      addedCount,
      updatedCount,
      skippedCount,
      restoredChaptersCount,
      ...extrasResult
    };
  }

  // ---- PATH C: Legacy single-object .json (full backward compatibility + batched IDB writes) ----
  onProgress?.({
    done: 0,
    total: 1,
    chaptersDone: 0,
    chaptersTotal: inspected.totalChapters,
    booksDone: 0,
    booksTotal: Math.max(1, inspected.totalBooks),
    label: 'Klasik JSON yedeği işleniyor...'
  });
  const backup = inspected.legacyParsedBackup || (await parseLibraryBackupFile(inspected.file));
  const summary = await applyLibraryBackupRestore(
    backup,
    existingBooks,
    conflictStrategy,
    (done, total, chaptersDone, chaptersTotal) => {
      onProgress?.({
        done,
        total,
        chaptersDone: chaptersDone ?? 0,
        chaptersTotal: chaptersTotal ?? 0,
        booksDone: done,
        booksTotal: total,
        label:
          chaptersTotal && chaptersTotal > 0
            ? `Geri yükleniyor: ${(chaptersDone ?? 0).toLocaleString('tr-TR')} / ${chaptersTotal.toLocaleString('tr-TR')} bölüm...`
            : `Geri yükleniyor: ${done} / ${total} kitap...`
      });
    }
  );
  return {
    kind: 'legacy-json',
    ...summary
  };
}

// ============================================================================
// 6. LEGACY JSON PARSER & COMPATIBILITY HELPERS (100% BACKWARD COMPATIBLE)
// ============================================================================

export async function parseLibraryBackupFile(file: File): Promise<ParsedLibraryBackup> {
  const raw = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Seçilen yedek dosyası geçerli bir JSON değil.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Geçersiz yedek dosyası biçimi.');
  }

  const obj = parsed as Record<string, unknown>;
  const isValidType =
    obj.type === 'fenrir-library-backup' || obj.type === 'oblivion-library-backup';
  if (!isValidType || !Array.isArray(obj.books)) {
    throw new Error('Bu dosya geçerli bir OBLIVION kütüphane yedeği değil.');
  }

  const validEntries: LibraryBackupBookEntry[] = [];
  for (const item of obj.books) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const rawBook = entry.book as (Partial<Book> & { coverBase64?: unknown }) | undefined;
    const rawChapters = entry.chapters;

    if (!rawBook || typeof rawBook.id !== 'string' || !rawBook.title || !Array.isArray(rawChapters)) {
      continue;
    }

    const cleanChapters: BackupChapterPayload[] = rawChapters
      .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      .map((c, idx) => sanitizeBackupChapterPayload(c, idx));

    if (cleanChapters.length === 0) continue;

    const sanitized = sanitizeRestoredBookObject(
      { ...rawBook, totalChapters: cleanChapters.length },
      entry.coverBase64
    );

    validEntries.push({
      book: sanitized.book,
      coverBase64: sanitized.coverBase64,
      chapters: cleanChapters
    });
  }

  if (validEntries.length === 0 && obj.books.length > 0) {
    throw new Error('Yedek dosyasında geri yüklenebilecek geçerli kitap bulunamadı.');
  }

  return {
    type:
      obj.type === 'oblivion-library-backup'
        ? 'oblivion-library-backup'
        : 'fenrir-library-backup',
    appName: typeof obj.appName === 'string' ? obj.appName : 'OBLIVION',
    version: typeof obj.version === 'number' ? obj.version : 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
    books: validEntries,
    settings:
      obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
        ? (obj.settings as BackupUserSettings)
        : undefined,
    readingProgress: normalizeParsedReadingProgress(obj.readingProgress),
    progressHistory: normalizeParsedProgressHistory(obj.progressHistory),
    pronunciationRules: Array.isArray(obj.pronunciationRules)
      ? (obj.pronunciationRules as unknown[]).filter(
          (r): r is PronunciationRule =>
            Boolean(
              r &&
                typeof r === 'object' &&
                typeof (r as Partial<PronunciationRule>).id === 'string' &&
                typeof (r as Partial<PronunciationRule>).pattern === 'string' &&
                typeof (r as Partial<PronunciationRule>).spokenAs === 'string'
            )
        )
      : undefined,
    romanNumeralsEnabled:
      typeof obj.romanNumeralsEnabled === 'boolean' ? obj.romanNumeralsEnabled : undefined,
    readingStats:
      obj.readingStats && typeof obj.readingStats === 'object' && !Array.isArray(obj.readingStats)
        ? (obj.readingStats as ReadingStatsBackupPayload)
        : undefined,
    autoGlossaries:
      obj.autoGlossaries &&
      typeof obj.autoGlossaries === 'object' &&
      !Array.isArray(obj.autoGlossaries)
        ? (obj.autoGlossaries as Record<string, BookGlossary>)
        : obj.autoGlossary &&
          typeof obj.autoGlossary === 'object' &&
          !Array.isArray(obj.autoGlossary)
        ? (obj.autoGlossary as Record<string, BookGlossary>)
        : undefined,
    encryptedCredentials: isEncryptedCredentialsEnvelope(obj.encryptedCredentials)
      ? obj.encryptedCredentials
      : undefined
  };
}

export async function unlockEncryptedCredentialsEnvelope(
  envelope: EncryptedCredentialsEnvelope | undefined,
  password: string
): Promise<{
  restoredPin: boolean;
  restoredKeyCount: number;
  poolLabelCount: number;
}> {
  if (!envelope) {
    return { restoredPin: false, restoredKeyCount: 0, poolLabelCount: 0 };
  }

  const vault = await decryptApiKeysVault(envelope, password);
  let restoredPin = false;
  if (typeof vault.sessionAccessPin === 'string' && vault.sessionAccessPin.trim()) {
    setSessionAccessPin(vault.sessionAccessPin.trim());
    restoredPin = true;
  }

  const customKeys = Array.isArray(vault.customApiKeys)
    ? vault.customApiKeys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    : [];
  if (customKeys.length > 0) {
    setInMemoryBackupKeys(customKeys);
    importLocalGeminiKeysFromBackup(customKeys);
  }

  const poolLabelCount = Array.isArray(vault.serverPoolLabels)
    ? vault.serverPoolLabels.length
    : 0;

  return {
    restoredPin,
    restoredKeyCount: customKeys.length,
    poolLabelCount
  };
}

export async function unlockBackupEncryptedCredentials(
  backup: ParsedLibraryBackup,
  password: string
): Promise<{
  restoredPin: boolean;
  restoredKeyCount: number;
  poolLabelCount: number;
}> {
  return unlockEncryptedCredentialsEnvelope(backup.encryptedCredentials, password);
}

export function analyzeBackupConflicts(
  backup: ParsedLibraryBackup,
  existingBooks: Book[]
): BackupConflictAnalysis {
  const byId = new Map<string, Book>();
  const byTitleAuthor = new Map<string, Book>();

  for (const existing of existingBooks) {
    byId.set(existing.id, existing);
    byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
  }

  const newEntries: LibraryBackupBookEntry[] = [];
  const conflictEntries: Array<{ entry: LibraryBackupBookEntry; existingBook: Book }> = [];
  let totalBackupChapters = 0;

  for (const entry of backup.books) {
    totalBackupChapters += entry.chapters.length;
    const match =
      byId.get(entry.book.id) || byTitleAuthor.get(makeTitleAuthorKey(entry.book));
    if (match) {
      conflictEntries.push({ entry, existingBook: match });
    } else {
      newEntries.push(entry);
    }
  }

  return {
    totalBackupBooks: backup.books.length,
    totalBackupChapters,
    newEntries,
    conflictEntries
  };
}

export async function applyLibraryBackupRestore(
  backup: ParsedLibraryBackup,
  existingBooks: Book[],
  conflictStrategy: 'skip' | 'update',
  onProgress?: (
    done: number,
    total: number,
    chaptersDone?: number,
    chaptersTotal?: number
  ) => void
): Promise<{
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
  restoredChaptersCount: number;
  restoredStatsDays: number;
  restoredGlossaryBooks: number;
  restoredSettings: boolean;
}> {
  const analysis = analyzeBackupConflicts(backup, existingBooks);
  const workItems: Array<{ entry: LibraryBackupBookEntry; targetBookId?: string; isExisting: boolean }> = [
    ...analysis.newEntries.map((entry) => ({ entry, isExisting: false })),
    ...(conflictStrategy === 'update'
      ? analysis.conflictEntries.map(({ entry, existingBook }) => ({
          entry,
          targetBookId: existingBook.id,
          isExisting: true
        }))
      : [])
  ];

  const totalWork = workItems.length;
  const totalChaptersToWrite = workItems.reduce((acc, w) => acc + w.entry.chapters.length, 0);

  let done = 0;
  let addedCount = 0;
  let updatedCount = 0;
  const skippedCount = conflictStrategy === 'skip' ? analysis.conflictEntries.length : 0;
  let restoredChaptersCount = 0;

  const progressByBookId = new Map<string, ReadingProgressRecord>();
  for (const p of backup.readingProgress || []) {
    if (p?.bookId) progressByBookId.set(p.bookId, p);
  }
  const historyByBookId = new Map<string, ProgressHistoryEntry[]>();
  for (const h of backup.progressHistory || []) {
    if (h?.bookId && Array.isArray(h.entries)) historyByBookId.set(h.bookId, h.entries);
  }

  const idRemap = new Map<string, string>();

  for (const item of workItems) {
    const { entry, targetBookId, isExisting } = item;
    const entryCoverBase64 =
      entry.coverBase64 ??
      entry.book.coverBase64 ??
      (typeof entry.book.cover === 'string' && entry.book.cover.startsWith('data:')
        ? entry.book.cover
        : null);
    const sortedChapters = [...entry.chapters].sort((a, b) => a.index - b.index);

    // Use batched IndexedDB writes so even huge legacy .json backups never blow IDB memory
    const handle = await FenrirDB.beginStreamingBookRestore(entry.book, targetBookId, {
      coverBase64: entryCoverBase64
    });

    if (handle.effectiveId !== entry.book.id) {
      idRemap.set(entry.book.id, handle.effectiveId);
    }

    let imgSeq = 0;
    for (let offset = 0; offset < sortedChapters.length; offset += IMPORT_CHAPTER_BATCH_SIZE) {
      const slice = sortedChapters.slice(offset, offset + IMPORT_CHAPTER_BATCH_SIZE).map((ch, idx) => ({
        ...ch,
        index: offset + idx
      }));
      imgSeq = await FenrirDB.writeStreamingChaptersBatch(handle.effectiveId, slice, imgSeq);
      restoredChaptersCount += slice.length;
      onProgress?.(done, Math.max(1, totalWork), restoredChaptersCount, totalChaptersToWrite);
      await yieldToEventLoop();
    }

    await FenrirDB.finalizeStreamingBookRestore(handle.effectiveId, sortedChapters.length);
    await FenrirDB.restoreProgressFromBackupForBook({
      targetBookId: handle.effectiveId,
      isExistingBook: isExisting,
      backupProgress:
        progressByBookId.get(entry.book.id) ||
        (targetBookId ? progressByBookId.get(targetBookId) : null) ||
        null,
      backupHistory:
        historyByBookId.get(entry.book.id) ||
        (targetBookId ? historyByBookId.get(targetBookId) : undefined),
      legacyBook: entry.book
    });

    if (isExisting) {
      updatedCount += 1;
    } else {
      addedCount += 1;
    }
    done += 1;
    onProgress?.(done, Math.max(1, totalWork), restoredChaptersCount, totalChaptersToWrite);
  }

  const extras = restoreSharedBackupExtras(backup, idRemap);

  return {
    addedCount,
    updatedCount,
    skippedCount,
    restoredChaptersCount,
    ...extras
  };
}
