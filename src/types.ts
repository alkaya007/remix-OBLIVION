export type BookFormat = 'epub' | 'txt';

export interface BookTermRule {
  id: string;
  find: string;
  replaceWith: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  createdAt?: number;
}

export type HighlightColor = 'purple' | 'amber' | 'crimson' | 'emerald';

export interface BookHighlight {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex: number;
  excerpt: string;
  color: HighlightColor;
  note?: string;
  createdAt: number;
}

export type ReadingShelfStatus = 'reading' | 'awaiting_update' | 'completed';

export type ChapterTranslationStatus = 'pending' | 'translated' | 'faulty';

export type TranslationStyleId = 'litrpg' | 'xianxia' | 'dark_fantasy' | 'modern';

export interface BookTranslationState {
  status: 'idle' | 'translating' | 'paused' | 'completed';
  pauseReason?: 'manual' | 'offline' | 'rate_limit' | 'error';
  lastError?: string;
  updatedAt?: number;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  cover: string | null;
  coverImage?: string | null;
  coverImageId?: string | null;
  rating: number;
  notes: string;
  totalChapters: number;
  currentChapterIndex: number;
  scrollProgress: number;
  lastParagraphIndex?: number;
  readChapters: number[];
  lastReadTime: number;
  lastReadAt?: number;
  addedAt?: number;
  lastActivityAt?: number;
  createdAt: number;
  sourceUrl?: string | null;
  lastScrapedChapterUrl?: string | null;
  pendingNewCount?: number;
  lastUpdateCheckAt?: number;
  autoTranslateNewChapters?: boolean;
  autoDownloadTranslatedEpub?: boolean;
  termDictionary?: BookTermRule[];
  highlights?: BookHighlight[];
  shelfStatus?: ReadingShelfStatus;
  metadataTranslated?: boolean;
  translationStyle?: TranslationStyleId;
  translationState?: BookTranslationState;
  isHidden?: boolean;
}

export interface ChapterMeta {
  id?: string;
  bookId?: string;
  index: number;
  title: string;
  sourceUrl?: string | null;
  sourceOrder?: number;
  status?: ChapterTranslationStatus;
  translationStatus?: ChapterTranslationStatus;
  wordCount?: number;
  isTranslated?: boolean;
  hasOriginal?: boolean;
  translatedAt?: number;
  translationRepairAttempts?: number;
  translationIssueReason?: string;
  originalWordCount?: number;
}

export interface ChapterBodyRecord {
  id: string;
  bookId: string;
  content: string;
}

export interface ChapterOriginalRecord {
  id: string;
  bookId: string;
  originalContent: string;
  originalTitle?: string;
  savedAt?: number;
}

export interface ChapterContent {
  id: string;
  bookId: string;
  index: number;
  title: string;
  content: string;
  status?: ChapterTranslationStatus;
  translationStatus?: ChapterTranslationStatus;
  wordCount?: number;
  isTranslated?: boolean;
  hasOriginalContent?: boolean;
  translatedAt?: number;
  translationRepairAttempts?: number;
  translationIssueReason?: string;
  originalWordCount?: number;
}

export interface EmbeddedImageAsset {
  id: string;
  blob: Blob;
  bytes?: ArrayBuffer;
  mimeType: string;
}

export interface ImageRecord {
  id: string;
  bookId: string;
  kind: 'cover' | 'epub_image';
  blob?: Blob | null;
  bytes?: ArrayBuffer;
  mimeType: string;
  createdAt: number;
}

export interface BookStorageBreakdown {
  bookId: string;
  title: string;
  chapterCount: number;
  totalBytes: number;
  metaBytes: number;
  bodyBytes: number;
  originalBytes: number;
  imageBytes: number;
}

export interface StorageOverview {
  supported: boolean;
  persisted: boolean | null;
  usageBytes: number | null;
  quotaBytes: number | null;
  appCalculatedBytes: number;
  perBook: BookStorageBreakdown[];
}

export interface ParsedBookResult {
  book: Book;
  coverBlob?: Blob | null;
  embeddedImages?: EmbeddedImageAsset[];
  warnings?: string[];
  chapters: Array<{
    index: number;
    title: string;
    content: string;
  }>;
}

export type PitchProfileId = 'vadi' | 'gol' | 'bulut';

export interface PitchProfile {
  id: PitchProfileId;
  label: string;
  pitch: number;
}

export type TtsStatus = 'playing' | 'paused' | 'stopped';

export type DownloadJobChapterStatus = 'pending' | 'fetching' | 'saved' | 'failed';
export type DownloadJobRecordStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'error';

export interface DownloadJobChapterItem {
  index: number;
  bookChapterIndex: number;
  sourceOrder?: number;
  url: string;
  title: string;
  isGeneratedPlaceholder?: boolean;
  status: DownloadJobChapterStatus;
  error?: string;
  attempts: number;
  updatedAt?: number;
}

export interface DownloadJobRecord {
  id: string;
  mode: 'new' | 'append' | 'retry';
  isHidden?: boolean;
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  sourceUrl: string | null;
  coverDataUrl: string | null;
  host: string;
  status: DownloadJobRecordStatus;
  queueReason?: 'same_host' | 'max_slots' | null;
  serverJobId: string | null;
  serverCursor: number;
  usedRelay: boolean;
  alsoDownloadEpub: boolean;
  epubDownloaded: boolean;
  autoTranslate: boolean;
  autoDownloadTranslatedEpub: boolean;
  translationStyle: TranslationStyleId;
  termDictionary?: BookTermRule[];
  chapters: DownloadJobChapterItem[];
  blockedByCloudflare?: boolean;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface BookMissingDownloadSummary {
  bookId: string;
  failedCount: number;
  pendingCount: number;
  hasActiveJob: boolean;
  retryableChapters: Array<{
    jobId: string;
    itemIndex: number;
    bookChapterIndex: number;
    sourceOrder?: number;
    url: string;
    title: string;
    isGeneratedPlaceholder?: boolean;
  }>;
}

export interface ReadingProgressRecord {
  bookId: string;
  chapterIndex: number;
  chapterId: string;
  paragraphIndex: number;
  scrollPercent: number;
  chapterTitle: string;
  updatedAt: number;
}

export interface ProgressHistoryEntry {
  id: string;
  bookId: string;
  chapterIndex: number;
  chapterId: string;
  chapterTitle: string;
  paragraphIndex: number;
  scrollPercent: number;
  bookPercent: number;
  updatedAt: number;
}

export interface BookProgressHistoryRecord {
  bookId: string;
  entries: ProgressHistoryEntry[];
  updatedAt: number;
}
