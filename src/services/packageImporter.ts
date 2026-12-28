import * as FenrirDB from './db';
import { parseEpubFile } from './parsers/epubParser';
import { parseTxtFile } from './parsers/txtParser';
import type { ExtractedDomChapter } from './bookmarkletGenerator';
import {
  extractChapterNumber,
  smartMergeChaptersIntoBook
} from '../utils/chapterNumbering';
import type { Book } from '../types';

export interface BookmarkletPackageChapter {
  title: string;
  content: string;
  chapterNumber?: number | null;
  sourceUrl?: string;
}

export interface BookmarkletNovelPackage {
  format: 'fenrir-novel-package';
  version?: number;
  title: string;
  author?: string;
  sourceUrl?: string | null;
  coverUrl?: string | null;
  lastScrapedChapterUrl?: string | null;
  createdAt?: number;
  chapters: BookmarkletPackageChapter[];
}

export interface ImportedPackageResult {
  bookId: string;
  title: string;
  chapterCount: number;
}

export interface StagedImportChapter {
  index: number;
  title: string;
  content: string;
  chapterNumber: number | null;
  sourceUrl?: string | null;
  plainTextPreview: string;
  wordCount: number;
  charCount: number;
}

export interface StagedImportPackage {
  sourceLabel: 'bookmarklet' | 'package_file' | 'html_paste';
  format?: 'epub' | 'txt';
  bookTitle: string;
  author: string;
  sourceUrl: string | null;
  lastScrapedChapterUrl: string | null;
  coverUrl: string | null;
  coverBlob?: Blob | null;
  embeddedImages?: Array<{ id: string; blob: Blob; mimeType: string }>;
  chapters: StagedImportChapter[];
  totalWordCount: number;
  totalCharCount: number;
  shortChapterCount: number;
}

export interface MatchedLibraryBook {
  book: Book;
  reason: 'url' | 'title';
}

export interface CommitStagedImportResult {
  bookId: string;
  title: string;
  isNewBook: boolean;
  addedCount: number;
  updatedCount: number;
  skippedCount: number;
  totalChapters: number;
}

const ALLOWED_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'blockquote',
  'strong',
  'b',
  'em',
  'i',
  'br',
  'hr',
  'ul',
  'ol',
  'li',
  'span',
  'div',
  'img'
]);

const SAFE_CLIENT_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=\s]+$/i;
const SAFE_CLIENT_INTERNAL_IMAGE_RE = /^oblivion-img:\/\/[a-zA-Z0-9_-]+$/i;

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeChapterImgSrc(rawSrc: string | null): string | null {
  if (typeof rawSrc !== 'string') return null;
  const trimmed = rawSrc.trim();
  if (!trimmed) return null;
  if (SAFE_CLIENT_INTERNAL_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }
  if (SAFE_CLIENT_RASTER_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed.replace(/\s+/g, '');
  }
  if (trimmed.length > 4096) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Reject invalid or unsafe URIs (e.g. javascript:, data:image/svg+xml, relative paths)
  }
  return null;
}

const MAX_IMPORT_CHAPTERS = 5000;

export function sanitizeChapterHtmlClient(rawHtml: string): string {
  const trimmed = (rawHtml || '').trim();
  if (!trimmed) return '<p></p>';

  // If plain text without tags, wrap paragraphs cleanly
  if (!/<[a-z][\s\S]*>/i.test(trimmed)) {
    const paragraphs = trimmed
      .split(/\n{2,}|\r\n\r\n/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (paragraphs.length === 0) return '<p></p>';
    return paragraphs
      .map((p) => {
        const div = document.createElement('div');
        div.textContent = p;
        return `<p>${div.innerHTML.replace(/\n/g, '<br />')}</p>`;
      })
      .join('\n');
  }

  const doc = new DOMParser().parseFromString(`<div>${trimmed}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '<p></p>';

  const sanitizeNode = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const span = document.createElement('span');
      span.textContent = node.textContent || '';
      return span.innerHTML;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (
      tag === 'script' ||
      tag === 'style' ||
      tag === 'iframe' ||
      tag === 'object' ||
      tag === 'embed' ||
      tag === 'noscript' ||
      tag === 'svg' ||
      tag === 'math' ||
      tag === 'form' ||
      tag === 'input' ||
      tag === 'button' ||
      tag === 'textarea' ||
      tag === 'select' ||
      tag === 'option' ||
      tag === 'link' ||
      tag === 'meta' ||
      tag === 'base' ||
      tag === 'template' ||
      tag === 'audio' ||
      tag === 'video' ||
      tag === 'source' ||
      tag === 'track' ||
      tag === 'picture' ||
      tag === 'canvas'
    ) {
      return '';
    }

    if (tag === 'br') return '<br />';
    if (tag === 'hr') return '<hr />';
    if (tag === 'img') {
      const safeSrc = sanitizeChapterImgSrc(el.getAttribute('src'));
      if (!safeSrc) return '';
      const rawAlt = el.getAttribute('alt');
      const safeAlt =
        typeof rawAlt === 'string'
          ? rawAlt.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
          : '';
      return safeAlt
        ? `<img src="${escapeHtmlAttr(safeSrc)}" alt="${escapeHtmlAttr(safeAlt)}" />`
        : `<img src="${escapeHtmlAttr(safeSrc)}" />`;
    }

    const inner = Array.from(el.childNodes).map(sanitizeNode).join('');
    if (!ALLOWED_TAGS.has(tag)) {
      return inner;
    }
    return `<${tag}>${inner}</${tag}>`;
  };

  const cleaned = Array.from(root.childNodes).map(sanitizeNode).join('').trim();
  return cleaned || '<p></p>';
}

function htmlToPlainText(html: string): string {
  return (html || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|blockquote)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function computeStagedChapterMetrics(
  index: number,
  title: string,
  cleanHtml: string,
  sourceUrl?: string | null,
  explicitChapterNumber?: number | null
): StagedImportChapter {
  const plain = htmlToPlainText(cleanHtml);
  const charCount = plain.length;
  const wordCount = plain ? plain.split(/\s+/).filter(Boolean).length : 0;
  const cleanTitle = title.trim() || `Bölüm ${index + 1}`;
  return {
    index,
    title: cleanTitle,
    content: cleanHtml,
    chapterNumber: extractChapterNumber(cleanTitle, sourceUrl, explicitChapterNumber),
    sourceUrl: sourceUrl || null,
    plainTextPreview: plain.slice(0, 260),
    wordCount,
    charCount
  };
}

function sanitizeOptionalCoverUrl(rawCover: unknown): string | null {
  if (typeof rawCover !== 'string') return null;
  const trimmed = rawCover.trim();
  if (!trimmed) return null;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore invalid cover URL
  }
  return null;
}

function sanitizeOptionalExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Ignore invalid URL
  }
  return null;
}

export function normalizeTitleForMatch(raw: string | null | undefined): string {
  return String(raw || '')
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function normalizeUrlForCompare(raw: string | null | undefined): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    return `${host}${path}`;
  } catch {
    return '';
  }
}

function extractHostAndNovelSlug(raw: string | null | undefined): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const segments = u.pathname
      .split('/')
      .map((s) => decodeURIComponent(s).trim().toLowerCase())
      .filter(Boolean);
    for (const seg of segments) {
      if (/^\d+$/.test(seg)) continue;
      if (/^(novel|novels|book|books|series|roman|kitap|manga|read|oku|b|n|tr|en|chapters?)$/i.test(seg)) {
        continue;
      }
      if (/^(bolum|bölüm|chapter|ch|ep|episode|part)[-_]?\d+/i.test(seg)) {
        continue;
      }
      const slug = seg.replace(/\.(html?|php|aspx?)$/i, '');
      if (slug.length >= 3) {
        return `${host}::${slug}`;
      }
    }
    return '';
  } catch {
    return '';
  }
}

export function findBestMatchingBook(
  existingBooks: Book[],
  incoming: Pick<StagedImportPackage, 'bookTitle' | 'sourceUrl' | 'lastScrapedChapterUrl'>
): MatchedLibraryBook | null {
  if (!existingBooks || existingBooks.length === 0) return null;

  const incomingUrls = [incoming.sourceUrl, incoming.lastScrapedChapterUrl]
    .map(normalizeUrlForCompare)
    .filter(Boolean);
  const incomingSlugs = [incoming.sourceUrl, incoming.lastScrapedChapterUrl]
    .map(extractHostAndNovelSlug)
    .filter(Boolean);

  // 1. URL / host+novelSlug match (highest precision)
  if (incomingUrls.length > 0 || incomingSlugs.length > 0) {
    for (const book of existingBooks) {
      const bookUrls = [book.sourceUrl, book.lastScrapedChapterUrl]
        .map(normalizeUrlForCompare)
        .filter(Boolean);
      for (const iu of incomingUrls) {
        if (bookUrls.some((bu) => bu === iu || iu.startsWith(`${bu}/`) || bu.startsWith(`${iu}/`))) {
          return { book, reason: 'url' };
        }
      }
      const bookSlugs = [book.sourceUrl, book.lastScrapedChapterUrl]
        .map(extractHostAndNovelSlug)
        .filter(Boolean);
      for (const islg of incomingSlugs) {
        if (bookSlugs.includes(islg)) {
          return { book, reason: 'url' };
        }
      }
    }
  }

  // 2. Normalized title match
  const incomingNormTitle = normalizeTitleForMatch(incoming.bookTitle);
  if (incomingNormTitle.length >= 3) {
    for (const book of existingBooks) {
      if (normalizeTitleForMatch(book.title) === incomingNormTitle) {
        return { book, reason: 'title' };
      }
    }
    for (const book of existingBooks) {
      const bookNorm = normalizeTitleForMatch(book.title);
      if (
        bookNorm.length >= 5 &&
        (bookNorm.includes(incomingNormTitle) || incomingNormTitle.includes(bookNorm))
      ) {
        return { book, reason: 'title' };
      }
    }
  }

  return null;
}

export function parseBookmarkletPayloadObject(
  parsed: unknown,
  fallbackName = 'Web Romanı',
  sourceLabel: 'bookmarklet' | 'package_file' = 'package_file'
): StagedImportPackage {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Geçersiz paket verisi.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.type === 'fenrir-library-backup' || obj.type === 'oblivion-library-backup') {
    throw new Error(
      'Bu dosya bir kütüphane yedeği. Kütüphane ekranındaki "Yedekle / Geri Yükle" bölümünden içe aktarabilirsiniz.'
    );
  }

  const rawChapters = Array.isArray(obj.chapters) ? obj.chapters : null;
  if (!rawChapters || rawChapters.length === 0) {
    throw new Error('Pakette içe aktarılacak bölüm bulunamadı.');
  }

  const chapters: StagedImportChapter[] = [];
  let lastScrapedChapterUrl: string | null = sanitizeOptionalExternalUrl(obj.lastScrapedChapterUrl);

  const limit = Math.min(rawChapters.length, MAX_IMPORT_CHAPTERS);
  for (let idx = 0; idx < limit; idx++) {
    const entry = rawChapters[idx];
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const rawTitle =
      typeof item.title === 'string' && item.title.trim()
        ? item.title.trim().slice(0, 220)
        : `Bölüm ${chapters.length + 1}`;
    const rawContent =
      typeof item.content === 'string'
        ? item.content
        : typeof item.contentHtml === 'string'
          ? item.contentHtml
          : typeof item.text === 'string'
            ? item.text
            : '';

    const cleanHtml = sanitizeChapterHtmlClient(rawContent);
    const chUrl = sanitizeOptionalExternalUrl(item.sourceUrl || item.url);
    if (chUrl) lastScrapedChapterUrl = chUrl;
    const rawNum =
      typeof item.chapterNumber === 'number' && Number.isFinite(item.chapterNumber)
        ? item.chapterNumber
        : null;

    chapters.push(computeStagedChapterMetrics(chapters.length, rawTitle, cleanHtml, chUrl, rawNum));
  }

  if (chapters.length === 0) {
    throw new Error('Paketten geçerli bölüm verisi çıkarılamadı.');
  }

  const bookTitle =
    typeof obj.title === 'string' && obj.title.trim()
      ? obj.title.trim().slice(0, 180)
      : fallbackName.replace(/\.(fenrir\.)?json$/i, '') || 'Web Romanı';
  const author =
    typeof obj.author === 'string' && obj.author.trim()
      ? obj.author.trim().slice(0, 120)
      : 'Web Kaynağı';
  const sourceUrl = sanitizeOptionalExternalUrl(obj.sourceUrl);
  const coverUrl = sanitizeOptionalCoverUrl(obj.coverUrl || obj.coverImage || obj.cover);

  let totalWordCount = 0;
  let totalCharCount = 0;
  let shortChapterCount = 0;
  for (const ch of chapters) {
    totalWordCount += ch.wordCount;
    totalCharCount += ch.charCount;
    if (ch.charCount < 100) shortChapterCount++;
  }

  return {
    sourceLabel,
    bookTitle,
    author,
    sourceUrl,
    lastScrapedChapterUrl: lastScrapedChapterUrl || sourceUrl,
    coverUrl,
    chapters,
    totalWordCount,
    totalCharCount,
    shortChapterCount
  };
}

export async function parseBookmarkletJsonPackage(
  file: File
): Promise<{
  book: Book;
  chapters: Array<{ index: number; title: string; content: string; sourceUrl?: string | null }>;
}> {
  const rawText = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Seçilen JSON dosyası okunamadı. Geçerli bir paket dosyası seçin.');
  }

  const staged = parseBookmarkletPayloadObject(parsed, file.name, 'package_file');
  const now = Date.now();
  const bookId = `book_${now}_${Math.random().toString(36).slice(2, 8)}`;

  const book: Book = {
    id: bookId,
    title: staged.bookTitle,
    author: staged.author,
    format: 'epub',
    cover: staged.coverUrl,
    rating: 0,
    notes: staged.sourceUrl ? `Kaynak: ${staged.sourceUrl}` : '',
    totalChapters: staged.chapters.length,
    currentChapterIndex: 0,
    scrollProgress: 0,
    readChapters: [],
    lastReadTime: now,
    addedAt: now,
    lastActivityAt: now,
    createdAt: now,
    sourceUrl: staged.sourceUrl,
    lastScrapedChapterUrl: staged.lastScrapedChapterUrl,
    termDictionary: []
  };

  return {
    book,
    chapters: staged.chapters.map((ch) => ({
      index: ch.index,
      title: ch.title,
      content: ch.content,
      sourceUrl: ch.sourceUrl
    }))
  };
}

export async function parseFileToStagedImport(file: File): Promise<StagedImportPackage> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.json')) {
    const rawText = await file.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('Seçilen JSON dosyası okunamadı. Geçerli bir paket dosyası seçin.');
    }
    return parseBookmarkletPayloadObject(parsed, file.name, 'package_file');
  }

  if (lower.endsWith('.epub') || lower.endsWith('.txt')) {
    const parsed = lower.endsWith('.epub') ? await parseEpubFile(file) : await parseTxtFile(file);
    const stagedChapters = parsed.chapters.map((ch, idx) =>
      computeStagedChapterMetrics(idx, ch.title, ch.content, null)
    );
    let totalWordCount = 0;
    let totalCharCount = 0;
    let shortChapterCount = 0;
    for (const ch of stagedChapters) {
      totalWordCount += ch.wordCount;
      totalCharCount += ch.charCount;
      if (ch.charCount < 100) shortChapterCount++;
    }
    return {
      sourceLabel: 'package_file',
      format: parsed.book.format,
      bookTitle: parsed.book.title,
      author: parsed.book.author || 'Web Kaynağı',
      sourceUrl: parsed.book.sourceUrl || null,
      lastScrapedChapterUrl: parsed.book.lastScrapedChapterUrl || null,
      coverUrl: parsed.book.cover || null,
      coverBlob: parsed.coverBlob || null,
      embeddedImages: parsed.embeddedImages,
      chapters: stagedChapters,
      totalWordCount,
      totalCharCount,
      shortChapterCount
    };
  }

  throw new Error('Desteklenmeyen dosya türü. Lütfen .json, .epub veya .txt dosyası seçin.');
}

export function buildStagedImportFromExtractedChapter(
  extracted: ExtractedDomChapter
): StagedImportPackage {
  const cleanHtml = sanitizeChapterHtmlClient(extracted.content);
  const chapter = computeStagedChapterMetrics(
    0,
    extracted.chapterTitle,
    cleanHtml,
    sanitizeOptionalExternalUrl(extracted.sourceUrl)
  );
  const safeUrl = sanitizeOptionalExternalUrl(extracted.sourceUrl);
  let hostAuthor = 'Web Kaynağı';
  if (safeUrl) {
    try {
      hostAuthor = new URL(safeUrl).hostname.replace(/^www\./i, '');
    } catch {
      // Keep default
    }
  }
  return {
    sourceLabel: 'html_paste',
    bookTitle: extracted.bookTitle || 'Web Romanı',
    author: hostAuthor,
    sourceUrl: safeUrl,
    lastScrapedChapterUrl: safeUrl,
    coverUrl: null,
    chapters: [chapter],
    totalWordCount: chapter.wordCount,
    totalCharCount: chapter.charCount,
    shortChapterCount: chapter.charCount < 100 ? 1 : 0
  };
}

export async function commitStagedImportToLibrary(params: {
  staged: StagedImportPackage;
  targetBookId: string | null;
  bookTitle: string;
  singleChapterTitle?: string;
  renameExistingBook?: boolean;
  isHidden?: boolean;
}): Promise<CommitStagedImportResult> {
  const { staged, targetBookId, renameExistingBook } = params;
  const cleanBookTitle = params.bookTitle.trim() || staged.bookTitle || 'Web Romanı';

  const effectiveChapters = staged.chapters.map((ch, idx) => ({
    ...ch,
    title:
      staged.chapters.length === 1 && params.singleChapterTitle?.trim()
        ? params.singleChapterTitle.trim()
        : ch.title || `Bölüm ${idx + 1}`
  }));

  // Case 1: Create new book
  if (!targetBookId) {
    const sortedForNewBook = effectiveChapters;

    const now = Date.now();
    const bookId = `book_${now}_${Math.random().toString(36).slice(2, 8)}`;
    const book: Book = {
      id: bookId,
      title: cleanBookTitle,
      author: staged.author || 'Web Kaynağı',
      format: staged.format || 'epub',
      cover: staged.coverUrl,
      rating: 0,
      notes: staged.sourceUrl ? `Kaynak: ${staged.sourceUrl}` : '',
      totalChapters: sortedForNewBook.length,
      currentChapterIndex: 0,
      scrollProgress: 0,
      readChapters: [],
      lastReadTime: now,
      addedAt: now,
      lastActivityAt: now,
      createdAt: now,
      sourceUrl: staged.sourceUrl,
      lastScrapedChapterUrl:
        sortedForNewBook[sortedForNewBook.length - 1]?.sourceUrl || staged.lastScrapedChapterUrl,
      termDictionary: [],
      ...(params.isHidden ? { isHidden: true } : {})
    };

    const savedId = await FenrirDB.saveBook(
      book,
      sortedForNewBook.map((ch, idx) => ({
        index: idx,
        title: ch.title,
        content: ch.content,
        sourceUrl: ch.sourceUrl || undefined
      })),
      {
        coverBlob: staged.coverBlob,
        embeddedImages: staged.embeddedImages
      }
    );

    return {
      bookId: savedId,
      title: cleanBookTitle,
      isNewBook: true,
      addedCount: sortedForNewBook.length,
      updatedCount: 0,
      skippedCount: 0,
      totalChapters: sortedForNewBook.length
    };
  }

  // Case 2: Smart sorted merge & deduplication into existing book (preserves currentChapterIndex, readChapters, translations)
  const existingBook = await FenrirDB.getBook(targetBookId);
  if (!existingBook) {
    throw new Error('Seçilen hedef kitap kütüphanede bulunamadı.');
  }

  let finalTitle = existingBook.title;
  if (renameExistingBook && cleanBookTitle && cleanBookTitle !== existingBook.title) {
    await FenrirDB.updateBookDetails(targetBookId, { title: cleanBookTitle });
    finalTitle = cleanBookTitle;
  }

  const merged = await smartMergeChaptersIntoBook({
    bookId: targetBookId,
    incomingChapters: effectiveChapters.map((ch) => ({
      title: ch.title,
      content: ch.content,
      sourceUrl: ch.sourceUrl || null,
      chapterNumber: ch.chapterNumber
    })),
    embeddedImages: staged.embeddedImages,
    lastScrapedChapterUrl: staged.lastScrapedChapterUrl,
    bookSourceUrl: staged.sourceUrl
  });

  return {
    bookId: targetBookId,
    title: finalTitle,
    isNewBook: false,
    addedCount: merged.addedCount,
    updatedCount: merged.updatedCount,
    skippedCount: merged.skippedCount,
    totalChapters: merged.totalChapters
  };
}

export async function importBookOrPackageFile(
  file: File,
  options?: { isHidden?: boolean }
): Promise<ImportedPackageResult> {
  const staged = await parseFileToStagedImport(file);
  const committed = await commitStagedImportToLibrary({
    staged,
    targetBookId: null,
    bookTitle: staged.bookTitle,
    isHidden: Boolean(options?.isHidden)
  });
  return {
    bookId: committed.bookId,
    title: committed.title,
    chapterCount: committed.totalChapters
  };
}
