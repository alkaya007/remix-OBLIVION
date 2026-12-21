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
import type {
  Book,
  BookProgressHistoryRecord,
  ProgressHistoryEntry,
  ReadingProgressRecord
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

export interface BackupChapterPayload {
  index: number;
  title: string;
  content: string;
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
  readingProgress?: ReadingProgressRecord[];
  progressHistory?: BookProgressHistoryRecord[];
  pronunciationRules?: PronunciationRule[];
  romanNumeralsEnabled?: boolean;
  readingStats?: ReadingStatsBackupPayload;
  autoGlossaries?: Record<string, BookGlossary>;
  encryptedCredentials?: EncryptedCredentialsEnvelope;
}

export interface ExportBackupOptions {
  includeEncryptedKeys?: boolean;
  encryptionPassword?: string;
  filenameOverride?: string;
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

export async function exportLibraryBackupBlob(
  onProgress?: (done: number, total: number) => void,
  options?: ExportBackupOptions
): Promise<{
  blob: Blob;
  bookCount: number;
  chapterCount: number;
  filename: string;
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

  const [books, progressExport] = await Promise.all([
    FenrirDB.getAllBooks(),
    FenrirDB.exportAllProgressData()
  ]);
  const parts: string[] = [];
  const readingStatsBackup = exportReadingStatsBackup();
  const autoGlossariesBackup = exportAllBookGlossaries();
  const headerMeta: Record<string, unknown> = {
    type: 'fenrir-library-backup',
    appName: 'OBLIVION',
    version: 3,
    exportedAt: new Date().toISOString(),
    pronunciationRules: loadPronunciationRules(),
    romanNumeralsEnabled: loadRomanNumeralsEnabled(),
    readingStats: readingStatsBackup,
    autoGlossaries: autoGlossariesBackup,
    readingProgress: progressExport.readingProgress,
    progressHistory: progressExport.progressHistory
  };
  if (encryptedCredentials) {
    headerMeta.encryptedCredentials = encryptedCredentials;
  }

  // Strip trailing closing brace so we can stream the books array cleanly
  const headerPrefix = JSON.stringify(headerMeta).slice(0, -1);
  parts.push(`${headerPrefix},"books":[`);

  let totalChapters = 0;
  for (let i = 0; i < books.length; i++) {
    const book = books[i];
    const [chaptersRaw, coverDataUrl] = await Promise.all([
      FenrirDB.getAllBookChapters(book.id),
      FenrirDB.resolveBookCoverDataUrl(book)
    ]);

    const chapters: BackupChapterPayload[] = [];
    for (const ch of chaptersRaw) {
      const content = await FenrirDB.inlineBookImagesAsDataUrls(ch.content);
      chapters.push({
        index: ch.index,
        title: ch.title,
        content,
        translationStatus: ch.translationStatus,
        translatedAt: ch.translatedAt,
        translationRepairAttempts: ch.translationRepairAttempts,
        translationIssueReason: ch.translationIssueReason,
        originalWordCount: ch.originalWordCount
      });
    }
    totalChapters += chapters.length;

    const coverBase64 =
      coverDataUrl && coverDataUrl.startsWith('data:') ? coverDataUrl : null;

    const exportBook: Book & { coverBase64?: string | null } = {
      ...book,
      cover: coverDataUrl,
      coverBase64
    };

    const entryJson = JSON.stringify({
      book: exportBook,
      coverBase64,
      chapters
    });
    parts.push(i > 0 ? `,${entryJson}` : entryJson);
    onProgress?.(i + 1, books.length);
  }

  parts.push(']}');

  const blob = new Blob(parts, { type: 'application/json;charset=utf-8' });
  const dateTag = new Date().toISOString().slice(0, 10);
  return {
    blob,
    bookCount: books.length,
    chapterCount: totalChapters,
    filename: options?.filenameOverride || `oblivion-yedek-${dateTag}.json`,
    includedEncryptedCredentials: Boolean(encryptedCredentials)
  };
}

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
    const rawBook = entry.book as Partial<Book> | undefined;
    const rawChapters = entry.chapters;

    if (!rawBook || typeof rawBook.id !== 'string' || !rawBook.title || !Array.isArray(rawChapters)) {
      continue;
    }

    const cleanChapters: BackupChapterPayload[] = rawChapters
      .filter(
        (c): c is Record<string, unknown> => Boolean(c && typeof c === 'object')
      )
      .map((c, idx) => ({
        index: typeof c.index === 'number' && !Number.isNaN(c.index) ? c.index : idx,
        title: typeof c.title === 'string' && c.title ? c.title : `Bölüm ${idx + 1}`,
        content:
          typeof c.content === 'string'
            ? sanitizeChapterHtml(c.content, { allowInternalImageRefs: true })
            : '<p></p>',
        translationStatus:
          c.translationStatus === 'translated'
            ? 'translated'
            : c.translationStatus === 'faulty'
            ? 'faulty'
            : undefined,
        translatedAt: typeof c.translatedAt === 'number' ? c.translatedAt : undefined,
        translationRepairAttempts:
          typeof c.translationRepairAttempts === 'number' ? c.translationRepairAttempts : undefined,
        translationIssueReason:
          typeof c.translationIssueReason === 'string' ? c.translationIssueReason : undefined,
        originalWordCount:
          typeof c.originalWordCount === 'number' ? c.originalWordCount : undefined
      }));

    if (cleanChapters.length === 0) continue;

    const rawBookWithCover = rawBook as Partial<Book> & { coverBase64?: unknown };
    const rawCoverCandidate =
      typeof entry.coverBase64 === 'string' && entry.coverBase64.trim()
        ? entry.coverBase64
        : typeof rawBookWithCover.coverBase64 === 'string' && rawBookWithCover.coverBase64.trim()
        ? rawBookWithCover.coverBase64
        : rawBook.coverImage ?? rawBook.cover;
    const sanitizedCover = sanitizeCoverImageReference(rawCoverCandidate);
    const sanitizedCoverBase64 =
      sanitizedCover && sanitizedCover.startsWith('data:') ? sanitizedCover : null;
    const cleanBook: Book & { coverBase64?: string | null } = {
      id: rawBook.id,
      title: String(rawBook.title),
      author: typeof rawBook.author === 'string' ? rawBook.author : 'Bilinmeyen Yazar',
      format: rawBook.format === 'epub' ? 'epub' : 'txt',
      cover: sanitizedCover,
      coverImage: sanitizedCover,
      coverBase64: sanitizedCoverBase64,
      rating: typeof rawBook.rating === 'number' ? rawBook.rating : 0,
      notes: typeof rawBook.notes === 'string' ? rawBook.notes : '',
      totalChapters: cleanChapters.length,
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
        rawBook.translationStyle === 'modern'
          ? rawBook.translationStyle
          : undefined,
      translationState: rawBook.translationState
    };

    validEntries.push({
      book: cleanBook,
      coverBase64: sanitizedCoverBase64,
      chapters: cleanChapters
    });
  }

  if (validEntries.length === 0 && obj.books.length > 0) {
    throw new Error('Yedek dosyasında geri yüklenebilecek geçerli kitap bulunamadı.');
  }

  const parsedReadingProgress: ReadingProgressRecord[] = [];
  if (Array.isArray(obj.readingProgress)) {
    for (const item of obj.readingProgress) {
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
  } else if (obj.readingProgress && typeof obj.readingProgress === 'object') {
    for (const [bookIdKey, val] of Object.entries(obj.readingProgress as Record<string, unknown>)) {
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

  if (Array.isArray(obj.progressHistory)) {
    for (const item of obj.progressHistory) {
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
  } else if (obj.progressHistory && typeof obj.progressHistory === 'object') {
    for (const [bookIdKey, val] of Object.entries(obj.progressHistory as Record<string, unknown>)) {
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

  return {
    type: obj.type === 'oblivion-library-backup' ? 'oblivion-library-backup' : 'fenrir-library-backup',
    appName: typeof obj.appName === 'string' ? obj.appName : 'OBLIVION',
    version: typeof obj.version === 'number' ? obj.version : 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '',
    books: validEntries,
    readingProgress: parsedReadingProgress,
    progressHistory: parsedProgressHistory,
    pronunciationRules: Array.isArray(obj.pronunciationRules)
      ? (obj.pronunciationRules as PronunciationRule[])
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
        : undefined,
    encryptedCredentials: isEncryptedCredentialsEnvelope(obj.encryptedCredentials)
      ? obj.encryptedCredentials
      : undefined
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
  if (!backup.encryptedCredentials) {
    return { restoredPin: false, restoredKeyCount: 0, poolLabelCount: 0 };
  }

  const vault = await decryptApiKeysVault(backup.encryptedCredentials, password);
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

function makeTitleAuthorKey(book: Pick<Book, 'title' | 'author'>): string {
  return `${book.title.trim().toLowerCase()}::${(book.author || '').trim().toLowerCase()}`;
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
  onProgress?: (done: number, total: number) => void
): Promise<{
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
  restoredStatsDays: number;
  restoredGlossaryBooks: number;
}> {
  const analysis = analyzeBackupConflicts(backup, existingBooks);
  const totalWork =
    analysis.newEntries.length +
    (conflictStrategy === 'update' ? analysis.conflictEntries.length : 0);

  let done = 0;
  let addedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;

  const progressByBookId = new Map<string, ReadingProgressRecord>();
  for (const p of backup.readingProgress || []) {
    if (p?.bookId) progressByBookId.set(p.bookId, p);
  }
  const historyByBookId = new Map<string, ProgressHistoryEntry[]>();
  for (const h of backup.progressHistory || []) {
    if (h?.bookId && Array.isArray(h.entries)) historyByBookId.set(h.bookId, h.entries);
  }

  for (const entry of analysis.newEntries) {
    const entryCoverBase64 = entry.coverBase64 ?? entry.book.coverBase64 ?? null;
    await FenrirDB.restoreBookEntry(entry.book, entry.chapters, undefined, {
      coverBase64: entryCoverBase64
    });
    await FenrirDB.restoreProgressFromBackupForBook({
      targetBookId: entry.book.id,
      isExistingBook: false,
      backupProgress: progressByBookId.get(entry.book.id) || null,
      backupHistory: historyByBookId.get(entry.book.id),
      legacyBook: entry.book
    });
    addedCount++;
    done++;
    onProgress?.(done, Math.max(1, totalWork));
  }

  for (const { entry, existingBook } of analysis.conflictEntries) {
    if (conflictStrategy === 'skip') {
      skippedCount++;
      continue;
    }
    const entryCoverBase64 = entry.coverBase64 ?? entry.book.coverBase64 ?? null;
    await FenrirDB.restoreBookEntry(entry.book, entry.chapters, existingBook.id, {
      coverBase64: entryCoverBase64
    });
    await FenrirDB.restoreProgressFromBackupForBook({
      targetBookId: existingBook.id,
      isExistingBook: true,
      backupProgress: progressByBookId.get(entry.book.id) || progressByBookId.get(existingBook.id) || null,
      backupHistory: historyByBookId.get(entry.book.id) || historyByBookId.get(existingBook.id),
      legacyBook: entry.book
    });
    updatedCount++;
    done++;
    onProgress?.(done, Math.max(1, totalWork));
  }

  // Merge pronunciation rules if present in backup
  if (Array.isArray(backup.pronunciationRules) && backup.pronunciationRules.length > 0) {
    const existingRules = loadPronunciationRules();
    const byId = new Map<string, PronunciationRule>();
    for (const r of existingRules) byId.set(r.id, r);
    for (const r of backup.pronunciationRules) {
      if (r && r.id && r.pattern && !byId.has(r.id)) {
        byId.set(r.id, r);
      }
    }
    savePronunciationRules(Array.from(byId.values()));
  }
  if (typeof backup.romanNumeralsEnabled === 'boolean') {
    saveRomanNumeralsEnabled(backup.romanNumeralsEnabled);
  }

  let restoredStatsDays = 0;
  if (backup.readingStats) {
    const statsRes = importReadingStatsBackup(backup.readingStats);
    restoredStatsDays = statsRes.restoredDays;
  }

  let restoredGlossaryBooks = 0;
  if (backup.autoGlossaries) {
    const glossaryRes = importAllBookGlossaries(backup.autoGlossaries);
    restoredGlossaryBooks = glossaryRes.restoredBooks;
  }

  return { addedCount, updatedCount, skippedCount, restoredStatsDays, restoredGlossaryBooks };
}
