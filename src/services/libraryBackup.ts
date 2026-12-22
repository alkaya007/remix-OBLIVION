import JSZip from 'jszip';
import * as FenrirDB from './db';
import {
  isInstantTranslateEnabled,
  setInstantTranslateEnabled
} from './instantTranslate';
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
  getBookGlossary,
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
  BookTermRule,
  ProgressHistoryEntry,
  ReadingProgressRecord,
  ReadingShelfStatus,
  TranslationStyleId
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
import {
  loadReaderTypography,
  updateReaderTypography,
  type ReaderTypographySettings
} from '../utils/readerTypography';

const FONT_SIZE_KEY = 'fenrir_reader_font_size';
const FONT_FAMILY_KEY = 'fenrir_reader_font_family';
const PARALLEL_TRANSLATE_VIEW_KEY = 'oblivion_parallel_translate_view';
const LIBRARY_VIEW_MODE_KEY = 'oblivion_library_view_mode';

const EXPORT_CHAPTER_CHUNK_SIZE = 50;
const EXPORT_YIELD_EVERY_CHAPTERS = 200;
const IMPORT_CHAPTER_BATCH_SIZE = 60;
const ZIP_CHAPTER_BATCH_SIZE = 100;
const ZIP_ORIGINAL_BATCH_SIZE = 100;
const ZIP_IMAGE_BATCH_SIZE = 20;
const LARGE_LEGACY_JSON_WARN_BYTES = 60 * 1024 * 1024;

export type ProgressRestoreMode = 'merge_furthest' | 'overwrite_matched';

export interface BackupUserSettings {
  theme?: AppTheme;
  fontSize?: number;
  fontFamily?: 'serif' | 'sans';
  typography?: ReaderTypographySettings;
  instantTranslateEnabled?: boolean;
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
  termDictionary?: BookTermRule[];
  rating?: number;
  notes?: string;
  shelfStatus?: ReadingShelfStatus;
  translationStyle?: TranslationStyleId;
  autoDownloadTranslatedEpub?: boolean;
  lastReadAt?: number;
  lastActivityAt?: number;
  isHidden?: boolean;
}

export interface QuickProgressBackupPayload {
  type: 'oblivion-progress-backup';
  appName: 'OBLIVION';
  version: 1;
  exportedAt: string;
  booksProgress: QuickProgressBookEntry[];
  /** Legacy alias kept optional for older readers/backups */
  books?: QuickProgressBookEntry[];
  uiSettings: BackupUserSettings;
  /** Legacy alias kept optional for older backups */
  settings?: BackupUserSettings;
  readingProgress: ReadingProgressRecord[];
  progressHistory: BookProgressHistoryRecord[];
  pronunciationRules: PronunciationRule[];
  romanNumeralsEnabled: boolean;
  readingStats: ReadingStatsBackupPayload;
  autoGlossaries: Record<string, BookGlossary>;
  encryptedCredentials?: EncryptedCredentialsEnvelope;
}

export interface ZipLibraryBackupManifest {
  type: 'oblivion-library-zip' | 'oblivion-single-book-zip';
  appName: 'OBLIVION';
  version: number;
  exportedAt: string;
  bookId?: string;
  bookIds: string[];
  readingProgress: ReadingProgressRecord[];
  progressHistory: BookProgressHistoryRecord[];
  pronunciationRules: PronunciationRule[];
  romanNumeralsEnabled?: boolean;
  readingStats?: ReadingStatsBackupPayload;
  autoGlossary?: BookGlossary;
  autoGlossaries?: Record<string, BookGlossary>;
  uiSettings?: BackupUserSettings;
  encryptedCredentials?: EncryptedCredentialsEnvelope;
}

export interface ZipBookMetaDescriptor {
  bookDir: string;
  book: Book;
  coverFile: string | null;
  chapterBatchFiles: string[];
  originalBatchFiles: string[];
  imageFiles: Array<{ path: string; imgId: string; mimeType: string }>;
  estimatedChapters: number;
}

export interface ParsedZipLibraryBackup {
  type: 'oblivion-library-zip' | 'oblivion-single-book-zip';
  version: number;
  exportedAt: string;
  manifest: ZipLibraryBackupManifest;
  booksMeta: ZipBookMetaDescriptor[];
  zip: JSZip;
}

export interface ProgressBackupMatchItem {
  entry: QuickProgressBookEntry;
  existingBook: Book;
  matchedBy: 'id' | 'sourceUrl' | 'titleAuthor';
}

export interface ProgressBackupMatchAnalysis {
  totalCount: number;
  matched: ProgressBackupMatchItem[];
  unmatchedCount: number;
  hiddenMatched?: ProgressBackupMatchItem[];
  hiddenUnmatchedCount?: number;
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
  hiddenNewEntries?: LibraryBackupBookEntry[];
  hiddenConflictEntries?: Array<{
    entry: LibraryBackupBookEntry;
    existingBook: Book;
  }>;
}

export interface InspectedBackupFile {
  kind: 'oblivion-zip' | 'ndjson-stream' | 'quick-progress' | 'legacy-json';
  isGzip: boolean;
  isSingleBookZip?: boolean;
  singleBookTitle?: string;
  file: File;
  fileSizeBytes: number;
  largeLegacyJsonWarning: boolean;
  exportedAt: string;
  totalBooks: number;
  totalChapters: number;
  newBookCount: number;
  conflictBookCount: number;
  matchedQuickBookCount?: number;
  unmatchedQuickBookCount?: number;
  statsDaysCount: number;
  glossaryBookCount: number;
  hasUiSettings?: boolean;
  encryptedCredentials?: EncryptedCredentialsEnvelope;
  /** Lazily parsed ZIP archive handle (chapters/images stay unread until restore) */
  zipBackup?: ParsedZipLibraryBackup;
  /** Only populated for tiny quick-progress files or <=60MB legacy JSON */
  quickProgressPayload?: QuickProgressBackupPayload;
  legacyParsedBackup?: ParsedLibraryBackup;
}

export interface BackupRestoreSummary {
  kind: 'oblivion-zip' | 'ndjson-stream' | 'quick-progress' | 'legacy-json';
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
    typography: loadReaderTypography(),
    instantTranslateEnabled: isInstantTranslateEnabled(),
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
  if (s.typography && typeof s.typography === 'object' && !Array.isArray(s.typography)) {
    updateReaderTypography(s.typography);
    applied = true;
  }
  if (typeof s.instantTranslateEnabled === 'boolean') {
    setInstantTranslateEnabled(s.instantTranslateEnabled);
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
    uiSettings?: unknown;
    settings?: unknown;
    pronunciationRules?: unknown;
    romanNumeralsEnabled?: unknown;
    readingStats?: unknown;
    autoGlossaries?: unknown;
    autoGlossary?: unknown;
  },
  idRemap?: Map<string, string>,
  excludeGlossaryBookIds?: Set<string>
): {
  restoredStatsDays: number;
  restoredGlossaryBooks: number;
  restoredSettings: boolean;
} {
  const restoredSettings = restoreUserSettings(meta.uiSettings ?? meta.settings);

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

    if (excludeGlossaryBookIds && excludeGlossaryBookIds.size > 0) {
      const visibleGlossaries: Record<string, BookGlossary> = {};
      const hiddenGlossaries: Record<string, BookGlossary> = {};
      for (const [bookId, glossaryVal] of Object.entries(effectiveGlossaryPayload)) {
        if (excludeGlossaryBookIds.has(bookId)) {
          hiddenGlossaries[bookId] = glossaryVal;
        } else {
          visibleGlossaries[bookId] = glossaryVal;
        }
      }
      if (Object.keys(visibleGlossaries).length > 0) {
        restoredGlossaryBooks = importAllBookGlossaries(visibleGlossaries).restoredBooks;
      }
      if (Object.keys(hiddenGlossaries).length > 0) {
        importAllBookGlossaries(hiddenGlossaries);
      }
    } else {
      const glossaryRes = importAllBookGlossaries(effectiveGlossaryPayload);
      restoredGlossaryBooks = glossaryRes.restoredBooks;
    }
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
    translationState: rawBook.translationState,
    ...(rawBook.isHidden ? { isHidden: true } : {})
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

function normalizeSourceUrlForMatch(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${path}${parsed.search ? parsed.search.toLowerCase() : ''}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

function mimeToSafeImageExt(mimeType: string | undefined | null): string {
  const lower = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (lower === 'image/png') return 'png';
  if (lower === 'image/webp') return 'webp';
  if (lower === 'image/gif') return 'gif';
  if (lower === 'image/avif') return 'avif';
  if (lower === 'image/bmp') return 'bmp';
  return 'jpg';
}

function extToSafeImageMime(filename: string): string | null {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx === -1) return null;
  const ext = filename.slice(dotIdx + 1).toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'avif') return 'image/avif';
  if (ext === 'bmp') return 'image/bmp';
  return null;
}

function assertSafeZipEntryPath(entryPath: string): void {
  if (
    !entryPath ||
    entryPath.startsWith('/') ||
    entryPath.startsWith('\\') ||
    entryPath.includes('\\') ||
    entryPath.includes('\0')
  ) {
    throw new Error('Yedek arşivinde güvensiz dosya yolu tespit edildi.');
  }
  const segments = entryPath.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      throw new Error('Yedek arşivinde güvensiz klasör geçişi ("..") tespit edildi.');
    }
  }
}

function isSafeZipBookDir(bookId: string): boolean {
  return (
    bookId.length > 0 &&
    !bookId.includes('/') &&
    !bookId.includes('\\') &&
    !bookId.includes('..') &&
    !bookId.includes('\0')
  );
}

function extractInternalImageIdsFromHtml(html: string, targetSet: Set<string>): void {
  if (!html || !html.includes('oblivion-img://')) return;
  const re = /oblivion-img:\/\/([a-zA-Z0-9_-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (match[1]) targetSet.add(match[1]);
  }
}

function remapInternalImageRefs(html: string, imgIdRemap: Map<string, string>): string {
  if (!html || imgIdRemap.size === 0 || !html.includes('oblivion-img://')) return html;
  return html.replace(/oblivion-img:\/\/([a-zA-Z0-9_-]+)/g, (full, oldId: string) => {
    const mapped = imgIdRemap.get(oldId);
    return mapped ? `oblivion-img://${mapped}` : full;
  });
}

function parseChapterIndexFromOriginalId(origId: string, bookId: string): number {
  if (origId.startsWith(`${bookId}_`)) {
    const tail = origId.slice(bookId.length + 1);
    const num = Number(tail);
    if (Number.isInteger(num) && num >= 0) return num;
  }
  const lastUnderscore = origId.lastIndexOf('_');
  if (lastUnderscore !== -1) {
    const num = Number(origId.slice(lastUnderscore + 1));
    if (Number.isInteger(num) && num >= 0) return num;
  }
  return -1;
}

async function buildEncryptedCredentialsIfRequested(
  options?: ExportBackupOptions
): Promise<EncryptedCredentialsEnvelope | undefined> {
  if (!options?.includeEncryptedKeys) return undefined;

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
  return encryptApiKeysVault(vault, options.encryptionPassword || '');
}

// ============================================================================
// 0. NEXT-GEN .oblivion.zip & .oblivion-book.zip EXPORT (SHARED PACKAGING)
// ============================================================================

const SINGLE_BOOK_ZIP_SUFFIX = '-yedek.oblivion-book.zip';
const SINGLE_BOOK_FILENAME_MAX_LEN = 80;

function buildSingleBookBackupFilename(title: string): string {
  const turkishMap: Record<string, string> = {
    ç: 'c',
    Ç: 'c',
    ğ: 'g',
    Ğ: 'g',
    ı: 'i',
    İ: 'i',
    I: 'i',
    ö: 'o',
    Ö: 'o',
    ş: 's',
    Ş: 's',
    ü: 'u',
    Ü: 'u'
  };
  const replaced = (title || '')
    .split('')
    .map((ch) => turkishMap[ch] ?? ch)
    .join('')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const maxSlugLen = Math.max(8, SINGLE_BOOK_FILENAME_MAX_LEN - SINGLE_BOOK_ZIP_SUFFIX.length);
  const slug = (replaced || 'kitap').slice(0, maxSlugLen).replace(/-+$/g, '') || 'kitap';
  return `${slug}${SINGLE_BOOK_ZIP_SUFFIX}`;
}

async function packageBookIntoZip(
  zip: JSZip,
  book: Book,
  safeDir: string,
  onChapterBatchWritten?: (chaptersWrittenInBook: number, totalBookChapters: number) => void
): Promise<{
  chaptersWritten: number;
  imagesWritten: number;
  originalsWritten: number;
}> {
  const bookPrefix = `books/${safeDir}`;
  const [metas, originals] = await Promise.all([
    FenrirDB.getBookChapterSummaries(book.id),
    FenrirDB.getBookChapterOriginals(book.id).catch(() => [])
  ]);

  let imagesWritten = 0;
  let chaptersWritten = 0;
  let originalsWritten = 0;

  // 1. Resolve cover as real binary Blob (NOT Base64!)
  let coverFile: string | null = null;
  let nonDataCoverUrl: string | null = null;

  const coverCandidateIds = Array.from(
    new Set([book.coverImageId, `cover_${book.id}`].filter((id): id is string => Boolean(id)))
  );
  let coverBlob: Blob | null = null;
  for (const cid of coverCandidateIds) {
    try {
      const found = await FenrirDB.getImageBlob(cid);
      if (found && found.size > 0) {
        coverBlob = found;
        break;
      }
    } catch {
      // Try next candidate
    }
  }

  if (!coverBlob) {
    const rawCover = book.coverImage || book.cover || null;
    if (typeof rawCover === 'string' && rawCover.startsWith('data:image/')) {
      const converted = FenrirDB.dataUrlToBlob(rawCover);
      if (converted) {
        coverBlob = converted.blob;
      }
    } else if (typeof rawCover === 'string' && rawCover.trim()) {
      nonDataCoverUrl = rawCover.trim();
    }
  }

  if (coverBlob && coverBlob.size > 0) {
    const coverExt = mimeToSafeImageExt(coverBlob.type);
    const coverBytes = new Uint8Array(await coverBlob.arrayBuffer());
    coverFile = `cover.${coverExt}`;
    zip.file(`${bookPrefix}/${coverFile}`, coverBytes, { compression: 'STORE' });
    imagesWritten += 1;
  }

  // 2. Write books/<bookId>/meta.json (no Base64 cover, preserves all metadata fields)
  const metaPayload: Record<string, unknown> = {
    ...book,
    totalChapters: metas.length || book.totalChapters || 0,
    cover: nonDataCoverUrl,
    coverFile
  };
  delete metaPayload.coverImage;
  delete metaPayload.coverBase64;
  delete metaPayload.chapters;

  zip.file(`${bookPrefix}/meta.json`, JSON.stringify(metaPayload), {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  // 3. Stream chapters in batches of 100, keeping oblivion-img://<imgId> intact!
  const referencedImgIds = new Set<string>();
  let batchNumber = 0;

  for (let offset = 0; offset < metas.length; offset += ZIP_CHAPTER_BATCH_SIZE) {
    const metaSlice = metas.slice(offset, offset + ZIP_CHAPTER_BATCH_SIZE);
    const bodies = await FenrirDB.getChapterBodiesBatch(book.id, metaSlice);
    const batchChapters: BackupChapterPayload[] = [];

    for (const item of bodies) {
      if (!item) continue;
      const ch = item.meta;
      const content = item.content || '';
      extractInternalImageIdsFromHtml(content, referencedImgIds);

      batchChapters.push({
        index: ch.index,
        title: ch.title,
        content,
        sourceUrl: ch.sourceUrl,
        sourceOrder: ch.sourceOrder,
        translationStatus: ch.translationStatus,
        translatedAt: ch.translatedAt,
        translationRepairAttempts: ch.translationRepairAttempts,
        translationIssueReason: ch.translationIssueReason,
        originalWordCount: ch.originalWordCount
      });
    }

    if (batchChapters.length > 0) {
      const batchFile = `${bookPrefix}/chapters/batch-${String(batchNumber).padStart(3, '0')}.json`;
      zip.file(batchFile, JSON.stringify(batchChapters), {
        compression: 'DEFLATE',
        compressionOptions: { level: 6 }
      });
      batchNumber += 1;
      chaptersWritten += batchChapters.length;
    }

    onChapterBatchWritten?.(chaptersWritten, metas.length);
    await yieldToEventLoop();
  }

  // 4. Package chapterOriginals in batches of 100 (for Parallel View & Re-translate)
  if (originals.length > 0) {
    const normalizedOriginals = originals
      .map((orig) => ({
        index: parseChapterIndexFromOriginalId(orig.id, book.id),
        originalContent: orig.originalContent || '',
        originalTitle: orig.originalTitle,
        savedAt: orig.savedAt
      }))
      .filter((o) => o.index >= 0)
      .sort((a, b) => a.index - b.index);

    let origBatchNumber = 0;
    for (let offset = 0; offset < normalizedOriginals.length; offset += ZIP_ORIGINAL_BATCH_SIZE) {
      const slice = normalizedOriginals.slice(offset, offset + ZIP_ORIGINAL_BATCH_SIZE);
      for (const o of slice) {
        extractInternalImageIdsFromHtml(o.originalContent, referencedImgIds);
      }
      const origFile = `${bookPrefix}/originals/batch-${String(origBatchNumber).padStart(3, '0')}.json`;
      zip.file(origFile, JSON.stringify(slice), {
        compression: 'DEFLATE',
        compressionOptions: { level: 6 }
      });
      origBatchNumber += 1;
      originalsWritten += slice.length;
      await yieldToEventLoop();
    }
  }

  // 5. Package referenced chapter images from IndexedDB as real binary files (STORE)
  if (referencedImgIds.size > 0) {
    const imgIdList = Array.from(referencedImgIds);
    for (let offset = 0; offset < imgIdList.length; offset += ZIP_IMAGE_BATCH_SIZE) {
      const idSlice = imgIdList.slice(offset, offset + ZIP_IMAGE_BATCH_SIZE);
      const blobMap = await FenrirDB.getImagesByIds(idSlice);
      for (const [imgId, blob] of blobMap.entries()) {
        if (!blob || blob.size === 0) continue;
        const safeImgId = imgId.replace(/[^a-zA-Z0-9_-]/g, '');
        if (!safeImgId) continue;
        const ext = mimeToSafeImageExt(blob.type);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        zip.file(`${bookPrefix}/images/${safeImgId}.${ext}`, bytes, {
          compression: 'STORE'
        });
        imagesWritten += 1;
      }
      await yieldToEventLoop();
    }
  }

  return { chaptersWritten, imagesWritten, originalsWritten };
}

export async function exportSingleBookBackupZipBlob(
  bookId: string,
  onProgress?: (done: number, total: number) => void
): Promise<{
  blob: Blob;
  filename: string;
  bookTitle: string;
  chapterCount: number;
  imageCount: number;
  originalsCount: number;
}> {
  const book = await FenrirDB.getBook(bookId);
  if (!book) {
    throw new Error('Yedeklenecek kitap veritabanında bulunamadı.');
  }

  const [readingProgress, progressHistory] = await Promise.all([
    FenrirDB.getReadingProgress(bookId).catch(() => null),
    FenrirDB.getProgressHistory(bookId).catch(() => [])
  ]);

  const zip = new JSZip();
  const safeDir = isSafeZipBookDir(book.id) ? book.id : `book_${Date.now().toString(36)}`;
  const estimatedTotal = Math.max(1, book.totalChapters || 1);
  onProgress?.(0, estimatedTotal);

  const packaged = await packageBookIntoZip(zip, book, safeDir, (doneInBook, totalInBook) => {
    onProgress?.(doneInBook, Math.max(1, totalInBook));
  });

  const bookGlossary = getBookGlossary(book.id);
  const bookPronunciationRules = loadPronunciationRules().filter((r) => r.bookId === book.id);
  const historyRecords: BookProgressHistoryRecord[] =
    progressHistory.length > 0
      ? [
          {
            bookId: book.id,
            entries: progressHistory,
            updatedAt: progressHistory[0]?.updatedAt || Date.now()
          }
        ]
      : [];

  const manifest: ZipLibraryBackupManifest = {
    type: 'oblivion-single-book-zip',
    appName: 'OBLIVION',
    version: 1,
    exportedAt: new Date().toISOString(),
    bookId: book.id,
    bookIds: [safeDir],
    readingProgress: readingProgress ? [readingProgress] : [],
    progressHistory: historyRecords,
    autoGlossary: bookGlossary,
    autoGlossaries:
      bookGlossary.entries.length > 0 || !bookGlossary.enabled
        ? { [book.id]: bookGlossary }
        : {},
    pronunciationRules: bookPronunciationRules
  };

  zip.file('manifest.json', JSON.stringify(manifest), {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  onProgress?.(Math.max(1, packaged.chaptersWritten), Math.max(1, packaged.chaptersWritten));

  return {
    blob,
    filename: buildSingleBookBackupFilename(book.title),
    bookTitle: book.title,
    chapterCount: packaged.chaptersWritten,
    imageCount: packaged.imagesWritten,
    originalsCount: packaged.originalsWritten
  };
}

export async function exportLibraryBackupZipBlob(
  onProgress?: (done: number, total: number, detail?: BackupStreamProgress) => void,
  options?: ExportBackupOptions
): Promise<{
  blob: Blob;
  bookCount: number;
  chapterCount: number;
  imageCount: number;
  originalsCount: number;
  filename: string;
  includedEncryptedCredentials: boolean;
}> {
  const encryptedCredentials = await buildEncryptedCredentialsIfRequested(options);

  const [books, progressExport] = await Promise.all([
    FenrirDB.getBooksMetadata(),
    FenrirDB.exportAllProgressData()
  ]);

  const visibleBooks = books.filter((b) => !b.isHidden);
  const hiddenBooks = books.filter((b) => Boolean(b.isHidden));

  const zip = new JSZip();
  const visibleChaptersTarget = visibleBooks.reduce((acc, b) => acc + (b.totalChapters || 0), 0);

  let visibleChaptersDone = 0;
  let totalImagesWritten = 0;
  let totalOriginalsWritten = 0;
  const exportedBookDirs: string[] = [];

  const report = (booksDone: number, customLabel?: string) => {
    const totalForLabel = Math.max(visibleChaptersTarget, visibleChaptersDone);
    const label =
      customLabel ||
      (totalForLabel > 0
        ? `ZIP paketleniyor: ${visibleChaptersDone.toLocaleString('tr-TR')} / ${totalForLabel.toLocaleString('tr-TR')} bölüm (${booksDone}/${visibleBooks.length} kitap)...`
        : `ZIP paketleniyor: ${booksDone} / ${visibleBooks.length} kitap...`);
    onProgress?.(booksDone, Math.max(1, visibleBooks.length), {
      done: booksDone,
      total: Math.max(1, visibleBooks.length),
      chaptersDone: visibleChaptersDone,
      chaptersTotal: totalForLabel,
      booksDone,
      booksTotal: visibleBooks.length,
      label
    });
  };

  report(0, 'Kütüphane ZIP yedeği hazırlanıyor...');

  for (let i = 0; i < visibleBooks.length; i++) {
    const book = visibleBooks[i];
    const safeDir = isSafeZipBookDir(book.id) ? book.id : `book_${i}_${Date.now().toString(36)}`;
    exportedBookDirs.push(safeDir);
    const baseChaptersDone = visibleChaptersDone;

    const packaged = await packageBookIntoZip(zip, book, safeDir, (doneInBook) => {
      visibleChaptersDone = baseChaptersDone + doneInBook;
      report(i);
    });

    visibleChaptersDone = baseChaptersDone + packaged.chaptersWritten;
    totalImagesWritten += packaged.imagesWritten;
    totalOriginalsWritten += packaged.originalsWritten;
    report(i + 1);
  }

  // Silently archive hidden books without updating UI progress or visible counts
  for (let i = 0; i < hiddenBooks.length; i++) {
    const book = hiddenBooks[i];
    const safeDir = isSafeZipBookDir(book.id)
      ? book.id
      : `book_h_${i}_${Date.now().toString(36)}`;
    exportedBookDirs.push(safeDir);
    await packageBookIntoZip(zip, book, safeDir);
  }

  // Write top-level manifest.json
  const manifest: ZipLibraryBackupManifest = {
    type: 'oblivion-library-zip',
    appName: 'OBLIVION',
    version: 4,
    exportedAt: new Date().toISOString(),
    bookIds: exportedBookDirs,
    readingProgress: progressExport.readingProgress,
    progressHistory: progressExport.progressHistory,
    pronunciationRules: loadPronunciationRules(),
    romanNumeralsEnabled: loadRomanNumeralsEnabled(),
    readingStats: exportReadingStatsBackup(),
    autoGlossaries: exportAllBookGlossaries(),
    uiSettings: collectCurrentUserSettings(),
    ...(encryptedCredentials ? { encryptedCredentials } : {})
  };

  zip.file('manifest.json', JSON.stringify(manifest), {
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  report(visibleBooks.length, 'ZIP arşivi sıkıştırılıyor...');

  const blob = await zip.generateAsync(
    {
      type: 'blob',
      mimeType: 'application/zip',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    },
    (meta) => {
      const pct = Math.round(meta.percent || 0);
      onProgress?.(pct, 100, {
        done: pct,
        total: 100,
        chaptersDone: visibleChaptersDone,
        chaptersTotal: Math.max(visibleChaptersTarget, visibleChaptersDone),
        booksDone: visibleBooks.length,
        booksTotal: visibleBooks.length,
        label: `ZIP arşivi oluşturuluyor (%${pct})...`
      });
    }
  );

  const dateTag = new Date().toISOString().slice(0, 10);
  const defaultFilename = `oblivion-yedek-${dateTag}.oblivion.zip`;

  return {
    blob,
    bookCount: visibleBooks.length,
    chapterCount: visibleChaptersDone,
    imageCount: totalImagesWritten,
    originalsCount: totalOriginalsWritten,
    filename: options?.filenameOverride || defaultFilename,
    includedEncryptedCredentials: Boolean(encryptedCredentials)
  };
}

// ============================================================================
// 1. STREAMING FULL BACKUP EXPORT (NDJSON + Native Gzip .oblivion.gz — LEGACY COMPAT)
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
  const encryptedCredentials = await buildEncryptedCredentialsIfRequested(options);

  const [books, progressExport] = await Promise.all([
    FenrirDB.getBooksMetadata(),
    FenrirDB.exportAllProgressData()
  ]);

  const visibleBooks = books.filter((b) => !b.isHidden);
  const hiddenBooks = books.filter((b) => Boolean(b.isHidden));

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

    let visibleChaptersDone = 0;
    const visibleChaptersTarget = visibleBooks.reduce((acc, b) => acc + (b.totalChapters || 0), 0);

    const report = (booksDone: number) => {
      const totalForLabel = Math.max(visibleChaptersTarget, visibleChaptersDone);
      const label =
        totalForLabel > 0
          ? `Yedekleniyor: ${visibleChaptersDone.toLocaleString('tr-TR')} / ${totalForLabel.toLocaleString('tr-TR')} bölüm...`
          : `Yedekleniyor: ${booksDone} / ${visibleBooks.length} kitap...`;
      onProgress?.(booksDone, Math.max(1, visibleBooks.length), {
        done: visibleChaptersDone,
        total: Math.max(1, totalForLabel),
        chaptersDone: visibleChaptersDone,
        chaptersTotal: totalForLabel,
        booksDone,
        booksTotal: visibleBooks.length,
        label
      });
    };

    const writeBookToNdjson = async (book: Book, visibleIndex: number | null) => {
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

          if (visibleIndex !== null) {
            visibleChaptersDone += 1;
            if (visibleChaptersDone % EXPORT_YIELD_EVERY_CHAPTERS === 0) {
              report(visibleIndex);
              await yieldToEventLoop();
            }
          }
        }

        if (visibleIndex !== null) {
          report(visibleIndex);
        }
        await yieldToEventLoop();
      }

      if (visibleIndex !== null) {
        report(visibleIndex + 1);
      }
    };

    report(0);

    for (let i = 0; i < visibleBooks.length; i++) {
      await writeBookToNdjson(visibleBooks[i], i);
    }

    // Silently stream hidden books without changing UI counts or progress
    for (let i = 0; i < hiddenBooks.length; i++) {
      await writeBookToNdjson(hiddenBooks[i], null);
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
      bookCount: visibleBooks.length,
      chapterCount: visibleChaptersDone,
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
// 2. LIGHTWEIGHT PROGRESS & SETTINGS ONLY BACKUP (< 200 KB JSON — NO CHAPTER HTML/IMAGES)
// ============================================================================

export async function exportProgressOnlyBackupBlob(
  options?: ExportBackupOptions
): Promise<{
  blob: Blob;
  bookCount: number;
  filename: string;
  includedEncryptedCredentials: boolean;
}> {
  const [encryptedCredentials, books, progressExport] = await Promise.all([
    buildEncryptedCredentialsIfRequested(options),
    FenrirDB.getBooksMetadata(),
    FenrirDB.exportAllProgressData()
  ]);

  const booksProgress: QuickProgressBookEntry[] = books.map((b) => ({
    id: b.id,
    title: b.title,
    author: b.author || 'Bilinmeyen Yazar',
    sourceUrl: b.sourceUrl ?? null,
    rating: b.rating || 0,
    notes: b.notes || '',
    shelfStatus: b.shelfStatus,
    currentChapterIndex: b.currentChapterIndex || 0,
    scrollProgress: b.scrollProgress || 0,
    lastParagraphIndex: b.lastParagraphIndex,
    readChapters: Array.isArray(b.readChapters) ? b.readChapters : [],
    highlights: Array.isArray(b.highlights) ? b.highlights : [],
    termDictionary: Array.isArray(b.termDictionary) ? b.termDictionary : [],
    translationStyle: b.translationStyle,
    autoDownloadTranslatedEpub: b.autoDownloadTranslatedEpub,
    lastReadAt: b.lastReadAt ?? b.lastReadTime,
    lastActivityAt: b.lastActivityAt,
    ...(b.isHidden ? { isHidden: true } : {})
  }));

  const visibleCount = books.filter((b) => !b.isHidden).length;
  const uiSettings = collectCurrentUserSettings();

  const payload: QuickProgressBackupPayload = {
    type: 'oblivion-progress-backup',
    appName: 'OBLIVION',
    version: 1,
    exportedAt: new Date().toISOString(),
    booksProgress,
    uiSettings,
    readingProgress: progressExport.readingProgress,
    progressHistory: progressExport.progressHistory,
    pronunciationRules: loadPronunciationRules(),
    romanNumeralsEnabled: loadRomanNumeralsEnabled(),
    readingStats: exportReadingStatsBackup(),
    autoGlossaries: exportAllBookGlossaries(),
    ...(encryptedCredentials ? { encryptedCredentials } : {})
  };

  const blob = new Blob([JSON.stringify(payload)], {
    type: 'application/json;charset=utf-8'
  });
  const dateTag = new Date().toISOString().slice(0, 10);

  return {
    blob,
    bookCount: visibleCount,
    filename: options?.filenameOverride || `oblivion-ilerleme-${dateTag}.json`,
    includedEncryptedCredentials: Boolean(encryptedCredentials)
  };
}

/** Backward-compatible alias used by SettingsModal */
export async function exportQuickProgressBackupBlob(
  options?: ExportBackupOptions
): Promise<{
  blob: Blob;
  bookCount: number;
  filename: string;
  includedEncryptedCredentials: boolean;
}> {
  return exportProgressOnlyBackupBlob(options);
}

export function analyzeProgressBackupMatches(
  backup: QuickProgressBackupPayload,
  existingBooks: Book[]
): ProgressBackupMatchAnalysis {
  const entries = Array.isArray(backup.booksProgress)
    ? backup.booksProgress
    : Array.isArray(backup.books)
    ? backup.books
    : [];

  const byId = new Map<string, Book>();
  const bySourceUrl = new Map<string, Book>();
  const byTitleAuthor = new Map<string, Book>();

  for (const existing of existingBooks) {
    byId.set(existing.id, existing);
    const normUrl = normalizeSourceUrlForMatch(existing.sourceUrl);
    if (normUrl && !bySourceUrl.has(normUrl)) {
      bySourceUrl.set(normUrl, existing);
    }
    const taKey = makeTitleAuthorKey(existing);
    if (!byTitleAuthor.has(taKey)) {
      byTitleAuthor.set(taKey, existing);
    }
  }

  const matched: ProgressBackupMatchItem[] = [];
  const hiddenMatched: ProgressBackupMatchItem[] = [];
  const usedTargetIds = new Set<string>();
  let visibleCount = 0;
  let unmatchedCount = 0;
  let hiddenUnmatchedCount = 0;

  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string') continue;

    let existingBook: Book | undefined;
    let matchedBy: 'id' | 'sourceUrl' | 'titleAuthor' = 'id';

    const idHit = byId.get(entry.id);
    if (idHit && !usedTargetIds.has(idHit.id)) {
      existingBook = idHit;
      matchedBy = 'id';
    } else {
      const normUrl = normalizeSourceUrlForMatch(entry.sourceUrl);
      const urlHit = normUrl ? bySourceUrl.get(normUrl) : undefined;
      if (urlHit && !usedTargetIds.has(urlHit.id)) {
        existingBook = urlHit;
        matchedBy = 'sourceUrl';
      } else {
        const taHit = byTitleAuthor.get(
          makeTitleAuthorKey({ title: entry.title || '', author: entry.author || '' })
        );
        if (taHit && !usedTargetIds.has(taHit.id)) {
          existingBook = taHit;
          matchedBy = 'titleAuthor';
        }
      }
    }

    const isHiddenEntry = Boolean(entry.isHidden || existingBook?.isHidden);

    if (isHiddenEntry) {
      if (existingBook) {
        usedTargetIds.add(existingBook.id);
        hiddenMatched.push({ entry, existingBook, matchedBy });
      } else {
        hiddenUnmatchedCount += 1;
      }
      continue;
    }

    visibleCount += 1;
    if (existingBook) {
      usedTargetIds.add(existingBook.id);
      matched.push({ entry, existingBook, matchedBy });
    } else {
      unmatchedCount += 1;
    }
  }

  return {
    totalCount: visibleCount,
    matched,
    unmatchedCount,
    hiddenMatched,
    hiddenUnmatchedCount
  };
}

export async function applyProgressOnlyBackupRestore(
  backup: QuickProgressBackupPayload,
  existingBooks: Book[],
  mode: ProgressRestoreMode = 'merge_furthest',
  onProgress?: (progress: BackupStreamProgress) => void
): Promise<BackupRestoreSummary> {
  // Match against full IndexedDB book list so hidden books are matched silently without leaking into UI
  const allDbBooks = await FenrirDB.getBooksMetadata().catch(() => existingBooks);
  const mergedExisting = new Map<string, Book>();
  for (const b of existingBooks) mergedExisting.set(b.id, b);
  for (const b of allDbBooks) mergedExisting.set(b.id, b);

  const analysis = analyzeProgressBackupMatches(backup, Array.from(mergedExisting.values()));
  const progressByBookId = new Map<string, ReadingProgressRecord>();
  for (const p of normalizeParsedReadingProgress(backup.readingProgress)) {
    progressByBookId.set(p.bookId, p);
  }
  const historyByBookId = new Map<string, ProgressHistoryEntry[]>();
  for (const h of normalizeParsedProgressHistory(backup.progressHistory)) {
    historyByBookId.set(h.bookId, h.entries);
  }

  let updatedCount = 0;
  const totalMatched = analysis.matched.length;
  const idRemap = new Map<string, string>();
  const hiddenBookIds = new Set<string>();
  const rawEntries = Array.isArray(backup.booksProgress)
    ? backup.booksProgress
    : Array.isArray(backup.books)
    ? backup.books
    : [];
  for (const e of rawEntries) {
    if (e?.isHidden && typeof e.id === 'string') {
      hiddenBookIds.add(e.id);
    }
  }

  for (let i = 0; i < totalMatched; i++) {
    const { entry, existingBook } = analysis.matched[i];
    if (existingBook.id !== entry.id) {
      idRemap.set(entry.id, existingBook.id);
    }

    await FenrirDB.applyQuickProgressRestoreForBook({
      targetBookId: existingBook.id,
      currentChapterIndex: entry.currentChapterIndex || 0,
      scrollProgress: entry.scrollProgress || 0,
      lastParagraphIndex: entry.lastParagraphIndex,
      readChapters: entry.readChapters,
      highlights: entry.highlights,
      termDictionary: entry.termDictionary,
      rating: entry.rating,
      notes: entry.notes,
      shelfStatus: entry.shelfStatus,
      translationStyle: entry.translationStyle,
      autoDownloadTranslatedEpub: entry.autoDownloadTranslatedEpub,
      lastReadAt: entry.lastReadAt,
      lastActivityAt: entry.lastActivityAt,
      sourceUrl: entry.sourceUrl,
      backupProgress: progressByBookId.get(entry.id) || progressByBookId.get(existingBook.id) || null,
      backupHistory: historyByBookId.get(entry.id) || historyByBookId.get(existingBook.id),
      mode
    });

    updatedCount += 1;
    onProgress?.({
      done: i + 1,
      total: Math.max(1, totalMatched),
      chaptersDone: 0,
      chaptersTotal: 0,
      booksDone: i + 1,
      booksTotal: totalMatched,
      label: `İlerleme güncelleniyor: ${updatedCount} / ${totalMatched} kitap...`
    });
  }

  // Silently restore matched hidden books' progress without changing UI counts or progress
  for (const { entry, existingBook } of analysis.hiddenMatched || []) {
    hiddenBookIds.add(entry.id);
    hiddenBookIds.add(existingBook.id);
    if (existingBook.id !== entry.id) {
      idRemap.set(entry.id, existingBook.id);
    }

    await FenrirDB.applyQuickProgressRestoreForBook({
      targetBookId: existingBook.id,
      currentChapterIndex: entry.currentChapterIndex || 0,
      scrollProgress: entry.scrollProgress || 0,
      lastParagraphIndex: entry.lastParagraphIndex,
      readChapters: entry.readChapters,
      highlights: entry.highlights,
      termDictionary: entry.termDictionary,
      rating: entry.rating,
      notes: entry.notes,
      shelfStatus: entry.shelfStatus,
      translationStyle: entry.translationStyle,
      autoDownloadTranslatedEpub: entry.autoDownloadTranslatedEpub,
      lastReadAt: entry.lastReadAt,
      lastActivityAt: entry.lastActivityAt,
      sourceUrl: entry.sourceUrl,
      backupProgress: progressByBookId.get(entry.id) || progressByBookId.get(existingBook.id) || null,
      backupHistory: historyByBookId.get(entry.id) || historyByBookId.get(existingBook.id),
      mode
    });
  }

  const extras = restoreSharedBackupExtras(backup, idRemap, hiddenBookIds);
  return {
    kind: 'quick-progress',
    addedCount: 0,
    updatedCount,
    skippedCount: analysis.unmatchedCount,
    restoredChaptersCount: 0,
    ...extras
  };
}

// ============================================================================
// 3. STREAMING LINE READER (Gzip + Plain NDJSON) & AUTO-DETECTION
// ============================================================================

async function isFileZipArchive(file: File): Promise<boolean> {
  if (file.size >= 4) {
    const headerBuf = await file.slice(0, 4).arrayBuffer();
    const bytes = new Uint8Array(headerBuf);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      return true;
    }
  }
  return file.name.toLowerCase().endsWith('.zip');
}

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

export async function parseZipLibraryBackupFile(
  file: File,
  onScanProgress?: (label: string) => void
): Promise<ParsedZipLibraryBackup> {
  onScanProgress?.('ZIP arşivi açılıyor...');
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('Seçilen .zip dosyası açılamadı veya bozuk.');
  }

  // Zip-slip path traversal guard across EVERY entry in the archive
  const allEntryNames = Object.keys(zip.files);
  for (const entryPath of allEntryNames) {
    assertSafeZipEntryPath(entryPath);
  }

  const manifestEntry = zip.file('manifest.json');
  if (!manifestEntry) {
    throw new Error(
      'Bu ZIP dosyası geçerli bir OBLIVION yedeği değil. EPUB kitapları için .epub uzantılı dosya seçin.'
    );
  }

  let rawManifest: unknown;
  try {
    const manifestText = await manifestEntry.async('string');
    rawManifest = JSON.parse(manifestText);
  } catch {
    throw new Error('ZIP yedeğindeki manifest.json okunamadı.');
  }

  if (!rawManifest || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) {
    throw new Error(
      'Bu ZIP dosyası geçerli bir OBLIVION yedeği değil. EPUB kitapları için .epub uzantılı dosya seçin.'
    );
  }

  const mObj = rawManifest as Record<string, unknown>;
  const isSingleBookZip = mObj.type === 'oblivion-single-book-zip';
  const isFullLibraryZip = mObj.type === 'oblivion-library-zip';
  if (!isSingleBookZip && !isFullLibraryZip) {
    throw new Error(
      'Bu ZIP dosyası geçerli bir OBLIVION yedeği değil. EPUB kitapları için .epub uzantılı dosya seçin.'
    );
  }

  const parsedAutoGlossaries: Record<string, BookGlossary> =
    mObj.autoGlossaries &&
    typeof mObj.autoGlossaries === 'object' &&
    !Array.isArray(mObj.autoGlossaries)
      ? { ...(mObj.autoGlossaries as Record<string, BookGlossary>) }
      : {};

  // Single-book ZIPs store per-book glossary in manifest.autoGlossary as well
  const singleGlossaryRaw = mObj.autoGlossary;
  const manifestBookId = typeof mObj.bookId === 'string' && mObj.bookId ? mObj.bookId : undefined;
  if (
    isSingleBookZip &&
    singleGlossaryRaw &&
    typeof singleGlossaryRaw === 'object' &&
    !Array.isArray(singleGlossaryRaw) &&
    Array.isArray((singleGlossaryRaw as Partial<BookGlossary>).entries) &&
    manifestBookId &&
    !parsedAutoGlossaries[manifestBookId]
  ) {
    parsedAutoGlossaries[manifestBookId] = singleGlossaryRaw as BookGlossary;
  }

  const manifest: ZipLibraryBackupManifest = {
    type: isSingleBookZip ? 'oblivion-single-book-zip' : 'oblivion-library-zip',
    appName: 'OBLIVION',
    version: typeof mObj.version === 'number' ? mObj.version : isSingleBookZip ? 1 : 4,
    exportedAt: typeof mObj.exportedAt === 'string' ? mObj.exportedAt : '',
    bookId: manifestBookId,
    bookIds: Array.isArray(mObj.bookIds)
      ? mObj.bookIds.filter((id): id is string => typeof id === 'string' && isSafeZipBookDir(id))
      : manifestBookId && isSafeZipBookDir(manifestBookId)
      ? [manifestBookId]
      : [],
    readingProgress: normalizeParsedReadingProgress(mObj.readingProgress),
    progressHistory: normalizeParsedProgressHistory(mObj.progressHistory),
    pronunciationRules: Array.isArray(mObj.pronunciationRules)
      ? (mObj.pronunciationRules as PronunciationRule[])
      : [],
    romanNumeralsEnabled:
      typeof mObj.romanNumeralsEnabled === 'boolean' ? mObj.romanNumeralsEnabled : undefined,
    readingStats:
      mObj.readingStats && typeof mObj.readingStats === 'object' && !Array.isArray(mObj.readingStats)
        ? (mObj.readingStats as ReadingStatsBackupPayload)
        : undefined,
    autoGlossaries: parsedAutoGlossaries,
    uiSettings:
      mObj.uiSettings && typeof mObj.uiSettings === 'object' && !Array.isArray(mObj.uiSettings)
        ? (mObj.uiSettings as BackupUserSettings)
        : mObj.settings && typeof mObj.settings === 'object' && !Array.isArray(mObj.settings)
        ? (mObj.settings as BackupUserSettings)
        : undefined,
    encryptedCredentials: isEncryptedCredentialsEnvelope(mObj.encryptedCredentials)
      ? mObj.encryptedCredentials
      : undefined
  };

  // Discover all book directories in manifest order + any extra books/<dir>/meta.json entries
  const bookDirSet = new Set<string>(manifest.bookIds);
  for (const name of allEntryNames) {
    const match = /^books\/([^/]+)\/meta\.json$/.exec(name);
    if (match && match[1] && isSafeZipBookDir(match[1])) {
      bookDirSet.add(match[1]);
    }
  }

  // Index batch & image paths per book directory WITHOUT reading their contents (low-RAM lazy parse)
  const chapterBatchesByDir = new Map<string, string[]>();
  const originalBatchesByDir = new Map<string, string[]>();
  const imagesByDir = new Map<string, Array<{ path: string; imgId: string; mimeType: string }>>();

  for (const name of allEntryNames) {
    const zipObj = zip.files[name];
    if (!zipObj || zipObj.dir) continue;

    const chMatch = /^books\/([^/]+)\/chapters\/batch-(\d+)\.json$/.exec(name);
    if (chMatch) {
      const dir = chMatch[1];
      const list = chapterBatchesByDir.get(dir) || [];
      list.push(name);
      chapterBatchesByDir.set(dir, list);
      continue;
    }

    const origMatch = /^books\/([^/]+)\/originals\/batch-(\d+)\.json$/.exec(name);
    if (origMatch) {
      const dir = origMatch[1];
      const list = originalBatchesByDir.get(dir) || [];
      list.push(name);
      originalBatchesByDir.set(dir, list);
      continue;
    }

    const imgMatch = /^books\/([^/]+)\/images\/([a-zA-Z0-9_-]+)\.([a-zA-Z0-9]+)$/.exec(name);
    if (imgMatch) {
      const dir = imgMatch[1];
      const imgId = imgMatch[2];
      const mimeType = extToSafeImageMime(`${imgId}.${imgMatch[3]}`);
      if (mimeType) {
        const list = imagesByDir.get(dir) || [];
        list.push({ path: name, imgId, mimeType });
        imagesByDir.set(dir, list);
      }
    }
  }

  const sortBatchFiles = (files: string[]): string[] =>
    files.sort((a, b) => {
      const na = parseInt(/batch-(\d+)\.json$/.exec(a)?.[1] || '0', 10);
      const nb = parseInt(/batch-(\d+)\.json$/.exec(b)?.[1] || '0', 10);
      return na - nb;
    });

  const booksMeta: ZipBookMetaDescriptor[] = [];
  const bookDirs = Array.from(bookDirSet);
  let visibleScannedCount = 0;

  for (let i = 0; i < bookDirs.length; i++) {
    const bookDir = bookDirs[i];
    const metaEntry = zip.file(`books/${bookDir}/meta.json`);
    if (!metaEntry) continue;

    let rawMeta: Record<string, unknown>;
    try {
      rawMeta = JSON.parse(await metaEntry.async('string')) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!rawMeta || typeof rawMeta !== 'object' || typeof rawMeta.id !== 'string' || !rawMeta.title) {
      continue;
    }

    const sanitized = sanitizeRestoredBookObject(
      rawMeta as Partial<Book> & { coverBase64?: unknown }
    );

    let coverFile: string | null = null;
    if (typeof rawMeta.coverFile === 'string' && rawMeta.coverFile.trim()) {
      const candidate = rawMeta.coverFile.trim();
      if (
        !candidate.includes('/') &&
        !candidate.includes('\\') &&
        !candidate.includes('..') &&
        extToSafeImageMime(candidate) &&
        zip.file(`books/${bookDir}/${candidate}`)
      ) {
        coverFile = candidate;
      }
    }

    const chapterBatchFiles = sortBatchFiles(chapterBatchesByDir.get(bookDir) || []);
    const originalBatchFiles = sortBatchFiles(originalBatchesByDir.get(bookDir) || []);
    const imageFiles = imagesByDir.get(bookDir) || [];

    const estimatedChapters =
      sanitized.book.totalChapters > 0
        ? sanitized.book.totalChapters
        : chapterBatchFiles.length * ZIP_CHAPTER_BATCH_SIZE;

    booksMeta.push({
      bookDir,
      book: sanitized.book,
      coverFile,
      chapterBatchFiles,
      originalBatchFiles,
      imageFiles,
      estimatedChapters
    });

    if (!sanitized.book.isHidden) {
      visibleScannedCount += 1;
      if (visibleScannedCount % 10 === 0) {
        onScanProgress?.(`ZIP inceleniyor: ${visibleScannedCount} kitap okundu...`);
        await yieldToEventLoop();
      }
    }
  }

  // If single-book ZIP had manifest.autoGlossary without manifest.bookId, attach it to the parsed book's ID
  if (
    isSingleBookZip &&
    singleGlossaryRaw &&
    typeof singleGlossaryRaw === 'object' &&
    !Array.isArray(singleGlossaryRaw) &&
    Array.isArray((singleGlossaryRaw as Partial<BookGlossary>).entries) &&
    booksMeta.length > 0 &&
    manifest.autoGlossaries &&
    !manifest.autoGlossaries[booksMeta[0].book.id]
  ) {
    manifest.autoGlossaries[booksMeta[0].book.id] = singleGlossaryRaw as BookGlossary;
  }

  return {
    type: manifest.type,
    version: manifest.version,
    exportedAt: manifest.exportedAt,
    manifest,
    booksMeta,
    zip
  };
}

export async function applyZipLibraryBackupRestore(
  zipBackup: ParsedZipLibraryBackup,
  existingBooks: Book[],
  conflictStrategy: 'skip' | 'update',
  onProgress?: (progress: BackupStreamProgress) => void
): Promise<BackupRestoreSummary> {
  // Match against full IndexedDB book list so hidden conflicts are detected silently without duplicating
  const allDbBooks = await FenrirDB.getBooksMetadata().catch(() => existingBooks);
  const byId = new Map<string, Book>();
  const byTitleAuthor = new Map<string, Book>();
  for (const existing of existingBooks) {
    byId.set(existing.id, existing);
    byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
  }
  for (const existing of allDbBooks) {
    byId.set(existing.id, existing);
    if (!byTitleAuthor.has(makeTitleAuthorKey(existing))) {
      byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
    }
  }

  const progressByBookId = new Map<string, ReadingProgressRecord>();
  for (const p of zipBackup.manifest.readingProgress || []) {
    if (p?.bookId) progressByBookId.set(p.bookId, p);
  }
  const historyByBookId = new Map<string, ProgressHistoryEntry[]>();
  for (const h of zipBackup.manifest.progressHistory || []) {
    if (h?.bookId && Array.isArray(h.entries)) historyByBookId.set(h.bookId, h.entries);
  }

  const visibleDescs = zipBackup.booksMeta.filter((d) => !d.book.isHidden);
  const hiddenDescs = zipBackup.booksMeta.filter((d) => Boolean(d.book.isHidden));
  const hiddenBookIds = new Set<string>(hiddenDescs.map((d) => d.book.id));

  const totalBooks = visibleDescs.length;
  const totalExpectedChapters = visibleDescs.reduce(
    (acc, b) => acc + Math.max(0, b.estimatedChapters),
    0
  );

  let addedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let restoredChaptersCount = 0;
  const idRemap = new Map<string, string>();

  const emitProgress = (booksDone: number, customLabel?: string) => {
    const denom = Math.max(totalExpectedChapters, restoredChaptersCount, 1);
    onProgress?.({
      done: totalExpectedChapters > 0 ? restoredChaptersCount : booksDone,
      total: totalExpectedChapters > 0 ? denom : Math.max(1, totalBooks),
      chaptersDone: restoredChaptersCount,
      chaptersTotal: totalExpectedChapters,
      booksDone,
      booksTotal: totalBooks,
      label:
        customLabel ||
        (totalExpectedChapters > 0
          ? `ZIP geri yükleniyor: ${restoredChaptersCount.toLocaleString('tr-TR')} / ${totalExpectedChapters.toLocaleString('tr-TR')} bölüm (${booksDone}/${totalBooks} kitap)...`
          : `ZIP geri yükleniyor: ${booksDone} / ${totalBooks} kitap...`)
    });
  };

  const restoreDescriptor = async (
    desc: ZipBookMetaDescriptor,
    visibleIndex: number | null
  ): Promise<void> => {
    const isSilent = visibleIndex === null;
    const match =
      byId.get(desc.book.id) || byTitleAuthor.get(makeTitleAuthorKey(desc.book));

    if (match && conflictStrategy === 'skip') {
      if (!isSilent) {
        skippedCount += 1;
        emitProgress(visibleIndex + 1);
      }
      return;
    }

    // 1. Read cover binary directly as Blob (no Base64)
    let coverBlob: Blob | null = null;
    if (desc.coverFile) {
      const coverEntry = zipBackup.zip.file(`books/${desc.bookDir}/${desc.coverFile}`);
      const coverMime = extToSafeImageMime(desc.coverFile);
      if (coverEntry && coverMime) {
        try {
          const u8 = await coverEntry.async('uint8array');
          const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
          coverBlob = new Blob([ab], { type: coverMime });
        } catch {
          coverBlob = null;
        }
      }
    }

    const handle = await FenrirDB.beginStreamingBookRestore(
      desc.book,
      match ? match.id : undefined,
      { coverBlob }
    );

    if (handle.effectiveId !== desc.book.id) {
      idRemap.set(desc.book.id, handle.effectiveId);
    }
    if (isSilent) {
      hiddenBookIds.add(handle.effectiveId);
    }

    // 2. Restore book binary images directly into IndexedDB images store
    const imgIdRemap = new Map<string, string>();
    if (desc.imageFiles.length > 0) {
      let pendingImages: Array<{ id: string; bytes: ArrayBuffer; mimeType: string }> = [];
      for (const imgMeta of desc.imageFiles) {
        const entry = zipBackup.zip.file(imgMeta.path);
        if (!entry) continue;
        try {
          const u8 = await entry.async('uint8array');
          const bytes = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
          let finalImgId = imgMeta.imgId;
          if (handle.effectiveId !== desc.book.id) {
            finalImgId = imgMeta.imgId.startsWith(desc.book.id)
              ? `${handle.effectiveId}${imgMeta.imgId.slice(desc.book.id.length)}`
              : `${handle.effectiveId}_${imgMeta.imgId}`;
            imgIdRemap.set(imgMeta.imgId, finalImgId);
          }
          pendingImages.push({
            id: finalImgId,
            bytes,
            mimeType: imgMeta.mimeType
          });
          if (pendingImages.length >= ZIP_IMAGE_BATCH_SIZE) {
            await FenrirDB.putBookImagesBatch(handle.effectiveId, pendingImages);
            pendingImages = [];
            await yieldToEventLoop();
          }
        } catch {
          // Skip unreadable binary image entry
        }
      }
      if (pendingImages.length > 0) {
        await FenrirDB.putBookImagesBatch(handle.effectiveId, pendingImages);
        pendingImages = [];
      }
    }

    // 3. Stream chapter batches from ZIP, sanitizing every chapter HTML
    let writtenChapters = 0;
    let inlineImgSeq = 0;
    for (const batchPath of desc.chapterBatchFiles) {
      const batchEntry = zipBackup.zip.file(batchPath);
      if (!batchEntry) continue;

      let rawBatch: unknown;
      try {
        rawBatch = JSON.parse(await batchEntry.async('string'));
      } catch {
        continue;
      }
      if (!Array.isArray(rawBatch)) continue;

      const cleanedBatch: FenrirDB.StreamingChapterRestoreInput[] = [];
      for (let k = 0; k < rawBatch.length; k++) {
        const item = rawBatch[k];
        if (!item || typeof item !== 'object') continue;
        const cleanCh = sanitizeBackupChapterPayload(
          item as Record<string, unknown>,
          writtenChapters + cleanedBatch.length
        );
        if (imgIdRemap.size > 0) {
          cleanCh.content = remapInternalImageRefs(cleanCh.content, imgIdRemap);
        }
        cleanedBatch.push(cleanCh);
      }

      for (let offset = 0; offset < cleanedBatch.length; offset += IMPORT_CHAPTER_BATCH_SIZE) {
        const slice = cleanedBatch.slice(offset, offset + IMPORT_CHAPTER_BATCH_SIZE);
        inlineImgSeq = await FenrirDB.writeStreamingChaptersBatch(
          handle.effectiveId,
          slice,
          inlineImgSeq
        );
        writtenChapters += slice.length;
        if (!isSilent) {
          restoredChaptersCount += slice.length;
          emitProgress(visibleIndex);
        }
        await yieldToEventLoop();
      }
    }

    // 4. Restore chapterOriginals batches (Parallel View & Re-translate)
    for (const origPath of desc.originalBatchFiles) {
      const origEntry = zipBackup.zip.file(origPath);
      if (!origEntry) continue;

      let rawOrigBatch: unknown;
      try {
        rawOrigBatch = JSON.parse(await origEntry.async('string'));
      } catch {
        continue;
      }
      if (!Array.isArray(rawOrigBatch)) continue;

      const cleanedOriginals: Array<{
        index: number;
        originalContent: string;
        originalTitle?: string;
        savedAt?: number;
      }> = [];

      for (const item of rawOrigBatch) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const idx =
          typeof rec.index === 'number' && Number.isFinite(rec.index) && rec.index >= 0
            ? Math.floor(rec.index)
            : -1;
        if (idx < 0 || typeof rec.originalContent !== 'string') continue;

        let sanitizedOrig = sanitizeChapterHtml(rec.originalContent, {
          allowInternalImageRefs: true
        });
        if (imgIdRemap.size > 0) {
          sanitizedOrig = remapInternalImageRefs(sanitizedOrig, imgIdRemap);
        }
        cleanedOriginals.push({
          index: idx,
          originalContent: sanitizedOrig,
          originalTitle: typeof rec.originalTitle === 'string' ? rec.originalTitle : undefined,
          savedAt: typeof rec.savedAt === 'number' ? rec.savedAt : undefined
        });
      }

      if (cleanedOriginals.length > 0) {
        await FenrirDB.writeChapterOriginalsBatch(handle.effectiveId, cleanedOriginals);
        await yieldToEventLoop();
      }
    }

    await FenrirDB.finalizeStreamingBookRestore(handle.effectiveId, writtenChapters);
    await FenrirDB.restoreProgressFromBackupForBook({
      targetBookId: handle.effectiveId,
      isExistingBook: Boolean(match),
      backupProgress:
        progressByBookId.get(desc.book.id) ||
        progressByBookId.get(handle.effectiveId) ||
        null,
      backupHistory:
        historyByBookId.get(desc.book.id) ||
        historyByBookId.get(handle.effectiveId),
      legacyBook: desc.book
    });

    if (!isSilent) {
      if (handle.outcome === 'updated') {
        updatedCount += 1;
      } else {
        addedCount += 1;
      }
      emitProgress(visibleIndex + 1);
    }
  };

  // Pass 1: Restore visible books with UI progress
  for (let i = 0; i < visibleDescs.length; i++) {
    await restoreDescriptor(visibleDescs[i], i);
  }

  // Pass 2: Silently restore hidden books without affecting UI counts or progress
  for (let i = 0; i < hiddenDescs.length; i++) {
    await restoreDescriptor(hiddenDescs[i], null);
  }

  const extras = restoreSharedBackupExtras(zipBackup.manifest, idRemap, hiddenBookIds);
  return {
    kind: 'oblivion-zip',
    addedCount,
    updatedCount,
    skippedCount,
    restoredChaptersCount,
    ...extras
  };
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
  const byId = new Map<string, Book>();
  const byTitleAuthor = new Map<string, Book>();
  for (const existing of existingBooks) {
    byId.set(existing.id, existing);
    byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
  }

  // Case 0: Next-Gen .oblivion.zip (PK magic bytes 0x50 0x4B or .zip extension) — lazy low-RAM parse
  const isZip = await isFileZipArchive(file);
  if (isZip) {
    const zipBackup = await parseZipLibraryBackupFile(file, onScanProgress);
    let newBookCount = 0;
    let conflictBookCount = 0;
    let totalChapters = 0;

    const visibleDescs = zipBackup.booksMeta.filter((d) => !d.book.isHidden);
    const hiddenBookIds = new Set(
      zipBackup.booksMeta.filter((d) => Boolean(d.book.isHidden)).map((d) => d.book.id)
    );

    for (const desc of visibleDescs) {
      totalChapters += Math.max(0, desc.estimatedChapters);
      const match =
        byId.get(desc.book.id) || byTitleAuthor.get(makeTitleAuthorKey(desc.book));
      if (match) {
        conflictBookCount += 1;
      } else {
        newBookCount += 1;
      }
    }

    const m = zipBackup.manifest;
    const isSingleBook = zipBackup.type === 'oblivion-single-book-zip';
    const glossaryCount = m.autoGlossaries
      ? Object.entries(m.autoGlossaries).filter(
          ([bookId, g]) =>
            !hiddenBookIds.has(bookId) && Array.isArray(g?.entries) && g.entries.length > 0
        ).length
      : 0;
    return {
      kind: 'oblivion-zip',
      isGzip: false,
      isSingleBookZip: isSingleBook,
      singleBookTitle:
        isSingleBook && !zipBackup.booksMeta[0]?.book.isHidden
          ? zipBackup.booksMeta[0]?.book.title
          : undefined,
      file,
      fileSizeBytes: file.size,
      largeLegacyJsonWarning: false,
      exportedAt: zipBackup.exportedAt,
      totalBooks: visibleDescs.length,
      totalChapters,
      newBookCount,
      conflictBookCount,
      statsDaysCount: m.readingStats?.days ? Object.keys(m.readingStats.days).length : 0,
      glossaryBookCount: glossaryCount,
      hasUiSettings: Boolean(m.uiSettings && Object.keys(m.uiSettings).length > 0),
      encryptedCredentials: m.encryptedCredentials,
      zipBackup
    };
  }

  const isGzip = await isFileGzipped(file);
  const head = (await readHeadSnippet(file, isGzip, 1024)).trimStart();
  const lowerName = file.name.toLowerCase();

  const looksLikeNdjson =
    isGzip ||
    lowerName.endsWith('.ndjson') ||
    lowerName.endsWith('.jsonl') ||
    head.includes('"oblivion-ndjson-v2"') ||
    (head.startsWith('{') && head.includes('"type":"meta"') && head.includes('\n'));

  // Case A: Streaming NDJSON v2 (gzip or uncompressed) — scan line by line without loading chapters
  if (looksLikeNdjson) {
    let validMetaSeen = false;
    let exportedAt = '';
    let totalBooks = 0;
    let totalChapters = 0;
    let newBookCount = 0;
    let conflictBookCount = 0;
    let statsDaysCount = 0;
    let rawGlossaryKeys: string[] = [];
    let encryptedCredentials: EncryptedCredentialsEnvelope | undefined;
    let currentBookIsHidden = false;
    let totalBooksIncludingHidden = 0;
    const hiddenBookIds = new Set<string>();

    await streamTextLines(file, isGzip, async (line, lineNum) => {
      // Fast-path chapter counting: NEVER allocate or JSON.parse giant chapter HTML in Pass 1!
      if (line.startsWith('{"type":"chapter"') || line.startsWith('{"type": "chapter"')) {
        if (!currentBookIsHidden) {
          totalChapters += 1;
          if (totalChapters % 400 === 0) {
            onScanProgress?.(
              `Yedek taranıyor: ${totalBooks} kitap · ${totalChapters.toLocaleString('tr-TR')} bölüm...`
            );
            await yieldToEventLoop();
          }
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
            rawGlossaryKeys = Object.keys(ag);
          }
          if (isEncryptedCredentialsEnvelope(obj.encryptedCredentials)) {
            encryptedCredentials = obj.encryptedCredentials;
          }
        } else if (obj.type === 'book' && obj.book && typeof obj.book === 'object') {
          const b = obj.book as Partial<Book>;
          if (typeof b.id === 'string' && b.title) {
            totalBooksIncludingHidden += 1;
            if (b.isHidden) {
              currentBookIsHidden = true;
              hiddenBookIds.add(b.id);
              return;
            }
            currentBookIsHidden = false;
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

    if (!validMetaSeen && totalBooksIncludingHidden === 0) {
      throw new Error('Bu dosya geçerli bir OBLIVION akışlı yedek (.oblivion.gz / .ndjson) değil.');
    }

    const glossaryBookCount = rawGlossaryKeys.filter((k) => !hiddenBookIds.has(k)).length;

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

  // Case B: Lightweight Progress & Settings Backup (< 200 KB JSON)
  if (head.includes('"oblivion-progress-backup"')) {
    const raw = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('Hızlı ilerleme yedeği geçerli bir JSON değil.');
    }
    const obj = parsed as Partial<QuickProgressBackupPayload>;
    const rawBooksList = Array.isArray(obj?.booksProgress)
      ? obj.booksProgress
      : Array.isArray(obj?.books)
      ? obj.books
      : null;

    if (obj?.type !== 'oblivion-progress-backup' || !rawBooksList) {
      throw new Error('Geçersiz ilerleme yedeği biçimi.');
    }

    const normalizedPayload: QuickProgressBackupPayload = {
      type: 'oblivion-progress-backup',
      appName: 'OBLIVION',
      version: 1,
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
      booksProgress: rawBooksList,
      uiSettings:
        obj.uiSettings && typeof obj.uiSettings === 'object' && !Array.isArray(obj.uiSettings)
          ? obj.uiSettings
          : obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)
          ? obj.settings
          : {},
      readingProgress: normalizeParsedReadingProgress(obj.readingProgress),
      progressHistory: normalizeParsedProgressHistory(obj.progressHistory),
      pronunciationRules: Array.isArray(obj.pronunciationRules) ? obj.pronunciationRules : [],
      romanNumeralsEnabled: Boolean(obj.romanNumeralsEnabled),
      readingStats:
        obj.readingStats && typeof obj.readingStats === 'object' && !Array.isArray(obj.readingStats)
          ? obj.readingStats
          : ({ days: {} } as ReadingStatsBackupPayload),
      autoGlossaries:
        obj.autoGlossaries &&
        typeof obj.autoGlossaries === 'object' &&
        !Array.isArray(obj.autoGlossaries)
          ? obj.autoGlossaries
          : {},
      encryptedCredentials: isEncryptedCredentialsEnvelope(obj.encryptedCredentials)
        ? obj.encryptedCredentials
        : undefined
    };

    const matchAnalysis = analyzeProgressBackupMatches(normalizedPayload, existingBooks);
    const hiddenBookIds = new Set(
      normalizedPayload.booksProgress.filter((b) => Boolean(b?.isHidden)).map((b) => b.id)
    );
    const visibleGlossaryCount = normalizedPayload.autoGlossaries
      ? Object.keys(normalizedPayload.autoGlossaries).filter((k) => !hiddenBookIds.has(k)).length
      : 0;

    return {
      kind: 'quick-progress',
      isGzip: false,
      file,
      fileSizeBytes: file.size,
      largeLegacyJsonWarning: false,
      exportedAt: normalizedPayload.exportedAt,
      totalBooks: matchAnalysis.totalCount,
      totalChapters: 0,
      newBookCount: 0,
      conflictBookCount: matchAnalysis.matched.length,
      matchedQuickBookCount: matchAnalysis.matched.length,
      unmatchedQuickBookCount: matchAnalysis.unmatchedCount,
      statsDaysCount: normalizedPayload.readingStats?.days
        ? Object.keys(normalizedPayload.readingStats.days).length
        : 0,
      glossaryBookCount: visibleGlossaryCount,
      hasUiSettings: Object.keys(normalizedPayload.uiSettings || {}).length > 0,
      encryptedCredentials: normalizedPayload.encryptedCredentials,
      quickProgressPayload: normalizedPayload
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
  const legacyHiddenBookIds = new Set(
    legacyParsed.books.filter((e) => Boolean(e.book.isHidden)).map((e) => e.book.id)
  );
  const legacyVisibleGlossaryCount = legacyParsed.autoGlossaries
    ? Object.keys(legacyParsed.autoGlossaries).filter((k) => !legacyHiddenBookIds.has(k)).length
    : 0;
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
    glossaryBookCount: legacyVisibleGlossaryCount,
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
  onProgress?: (progress: BackupStreamProgress) => void,
  progressRestoreMode: ProgressRestoreMode = 'merge_furthest'
): Promise<BackupRestoreSummary> {
  // ---- PATH 0: Next-Gen .oblivion.zip (one book at a time, binary images & originals) ----
  if (inspected.kind === 'oblivion-zip' && inspected.zipBackup) {
    return applyZipLibraryBackupRestore(
      inspected.zipBackup,
      existingBooks,
      conflictStrategy,
      onProgress
    );
  }

  // ---- PATH A: Lightweight Progress & Settings Backup (never deletes or modifies chapter HTML) ----
  if (inspected.kind === 'quick-progress' && inspected.quickProgressPayload) {
    return applyProgressOnlyBackupRestore(
      inspected.quickProgressPayload,
      existingBooks,
      progressRestoreMode,
      onProgress
    );
  }

  const allDbBooks = await FenrirDB.getBooksMetadata().catch(() => existingBooks);
  const byId = new Map<string, Book>();
  const byTitleAuthor = new Map<string, Book>();
  for (const existing of existingBooks) {
    byId.set(existing.id, existing);
    byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
  }
  for (const existing of allDbBooks) {
    byId.set(existing.id, existing);
    if (!byTitleAuthor.has(makeTitleAuthorKey(existing))) {
      byTitleAuthor.set(makeTitleAuthorKey(existing), existing);
    }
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
    const hiddenBookIds = new Set<string>();
    let pendingMetaExtras: Record<string, unknown> | null = null;

    let activeBook: {
      sourceBookId: string;
      effectiveId: string;
      isExistingBook: boolean;
      isHidden: boolean;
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
      if (!activeBook.isHidden) {
        restoredChaptersCount += batch.length;
        emitRestoreProgress();
      }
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
        const isHidden = Boolean(sanitized.book.isHidden);
        if (isHidden) {
          hiddenBookIds.add(sanitized.book.id);
        }
        const match =
          byId.get(sanitized.book.id) || byTitleAuthor.get(makeTitleAuthorKey(sanitized.book));
        if (!isHidden) {
          booksProcessed += 1;
        }

        if (match && conflictStrategy === 'skip') {
          skippingSourceBookId = sanitized.book.id;
          if (!isHidden) {
            skippedCount += 1;
            emitRestoreProgress();
          }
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
        if (isHidden) {
          hiddenBookIds.add(handle.effectiveId);
        }

        if (!isHidden) {
          if (handle.outcome === 'updated') {
            updatedCount += 1;
          } else {
            addedCount += 1;
          }
        }

        activeBook = {
          sourceBookId: sanitized.book.id,
          effectiveId: handle.effectiveId,
          isExistingBook: Boolean(match),
          isHidden,
          bookSnapshot: sanitized.book,
          inlineImgSeq: 0,
          writtenChapters: 0,
          chapterBatch: []
        };
        if (!isHidden) {
          emitRestoreProgress();
        }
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
      extrasResult = restoreSharedBackupExtras(pendingMetaExtras, idRemap, hiddenBookIds);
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
  const hiddenNewEntries: LibraryBackupBookEntry[] = [];
  const hiddenConflictEntries: Array<{ entry: LibraryBackupBookEntry; existingBook: Book }> = [];
  let totalBackupBooks = 0;
  let totalBackupChapters = 0;

  for (const entry of backup.books) {
    const match =
      byId.get(entry.book.id) || byTitleAuthor.get(makeTitleAuthorKey(entry.book));
    if (entry.book.isHidden) {
      if (match) {
        hiddenConflictEntries.push({ entry, existingBook: match });
      } else {
        hiddenNewEntries.push(entry);
      }
      continue;
    }

    totalBackupBooks += 1;
    totalBackupChapters += entry.chapters.length;
    if (match) {
      conflictEntries.push({ entry, existingBook: match });
    } else {
      newEntries.push(entry);
    }
  }

  return {
    totalBackupBooks,
    totalBackupChapters,
    newEntries,
    conflictEntries,
    hiddenNewEntries,
    hiddenConflictEntries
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
  const allDbBooks = await FenrirDB.getBooksMetadata().catch(() => existingBooks);
  const mergedExisting = new Map<string, Book>();
  for (const b of existingBooks) mergedExisting.set(b.id, b);
  for (const b of allDbBooks) mergedExisting.set(b.id, b);

  const analysis = analyzeBackupConflicts(backup, Array.from(mergedExisting.values()));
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

  const hiddenWorkItems: Array<{
    entry: LibraryBackupBookEntry;
    targetBookId?: string;
    isExisting: boolean;
  }> = [
    ...(analysis.hiddenNewEntries || []).map((entry) => ({ entry, isExisting: false })),
    ...(conflictStrategy === 'update'
      ? (analysis.hiddenConflictEntries || []).map(({ entry, existingBook }) => ({
          entry,
          targetBookId: existingBook.id,
          isExisting: true
        }))
      : [])
  ];

  const hiddenBookIds = new Set<string>(
    backup.books.filter((e) => Boolean(e.book.isHidden)).map((e) => e.book.id)
  );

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

  const restoreEntry = async (
    item: { entry: LibraryBackupBookEntry; targetBookId?: string; isExisting: boolean },
    silent: boolean
  ) => {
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
    if (silent) {
      hiddenBookIds.add(handle.effectiveId);
    }

    let imgSeq = 0;
    for (let offset = 0; offset < sortedChapters.length; offset += IMPORT_CHAPTER_BATCH_SIZE) {
      const slice = sortedChapters.slice(offset, offset + IMPORT_CHAPTER_BATCH_SIZE).map((ch, idx) => ({
        ...ch,
        index: offset + idx
      }));
      imgSeq = await FenrirDB.writeStreamingChaptersBatch(handle.effectiveId, slice, imgSeq);
      if (!silent) {
        restoredChaptersCount += slice.length;
        onProgress?.(done, Math.max(1, totalWork), restoredChaptersCount, totalChaptersToWrite);
      }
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

    if (!silent) {
      if (isExisting) {
        updatedCount += 1;
      } else {
        addedCount += 1;
      }
      done += 1;
      onProgress?.(done, Math.max(1, totalWork), restoredChaptersCount, totalChaptersToWrite);
    }
  };

  // Pass 1: Restore visible books with UI progress
  for (const item of workItems) {
    await restoreEntry(item, false);
  }

  // Pass 2: Silently restore hidden books without affecting UI counts or progress
  for (const item of hiddenWorkItems) {
    await restoreEntry(item, true);
  }

  const extras = restoreSharedBackupExtras(backup, idRemap, hiddenBookIds);

  return {
    addedCount,
    updatedCount,
    skippedCount,
    restoredChaptersCount,
    ...extras
  };
}
