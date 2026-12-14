import * as FenrirDB from './db';
import { parseEpubFile } from './parsers/epubParser';
import { parseTxtFile } from './parsers/txtParser';
import type { Book } from '../types';

export interface BookmarkletPackageChapter {
  title: string;
  content: string;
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
  'div'
]);

function sanitizeChapterHtmlClient(rawHtml: string): string {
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
      tag === 'form' ||
      tag === 'input' ||
      tag === 'button' ||
      tag === 'link' ||
      tag === 'meta'
    ) {
      return '';
    }

    if (tag === 'br') return '<br />';
    if (tag === 'hr') return '<hr />';

    const inner = Array.from(el.childNodes).map(sanitizeNode).join('');
    if (!ALLOWED_TAGS.has(tag)) {
      return inner;
    }
    return `<${tag}>${inner}</${tag}>`;
  };

  const cleaned = Array.from(root.childNodes).map(sanitizeNode).join('').trim();
  return cleaned || '<p></p>';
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
  if (!trimmed) return null;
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

export async function parseBookmarkletJsonPackage(
  file: File
): Promise<{
  book: Book;
  chapters: Array<{ index: number; title: string; content: string }>;
}> {
  const rawText = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Seçilen JSON dosyası okunamadı. Geçerli bir paket dosyası seçin.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Geçersiz paket dosyası formatı.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.type === 'fenrir-library-backup') {
    throw new Error(
      'Bu dosya bir kütüphane yedeği. Kütüphane ekranındaki "Yedekle / Geri Yükle" bölümünden içe aktarabilirsiniz.'
    );
  }

  const rawChapters = Array.isArray(obj.chapters) ? obj.chapters : null;
  if (!rawChapters || rawChapters.length === 0) {
    throw new Error('Paket dosyasında içe aktarılacak bölüm bulunamadı.');
  }

  const chapters: Array<{ index: number; title: string; content: string }> = [];
  let lastScrapedChapterUrl: string | null = sanitizeOptionalExternalUrl(obj.lastScrapedChapterUrl);

  rawChapters.forEach((entry, idx) => {
    if (!entry || typeof entry !== 'object') return;
    const item = entry as Record<string, unknown>;
    const rawTitle = typeof item.title === 'string' && item.title.trim()
      ? item.title.trim()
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

    chapters.push({
      index: idx,
      title: rawTitle,
      content: cleanHtml
    });
  });

  if (chapters.length === 0) {
    throw new Error('Paket dosyasından geçerli bölüm verisi çıkarılamadı.');
  }

  // Re-index sequentially from 0
  const normalizedChapters = chapters.map((ch, idx) => ({
    index: idx,
    title: ch.title,
    content: ch.content
  }));

  const now = Date.now();
  const bookId = `book_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const rawTitle =
    typeof obj.title === 'string' && obj.title.trim()
      ? obj.title.trim()
      : file.name.replace(/\.(fenrir\.)?json$/i, '') || 'Web Romanı';
  const rawAuthor =
    typeof obj.author === 'string' && obj.author.trim() ? obj.author.trim() : 'Web Kaynağı';
  const sourceUrl = sanitizeOptionalExternalUrl(obj.sourceUrl);
  const coverUrl = sanitizeOptionalCoverUrl(obj.coverUrl || obj.coverImage || obj.cover);

  const book: Book = {
    id: bookId,
    title: rawTitle,
    author: rawAuthor,
    format: 'epub',
    cover: coverUrl,
    rating: 0,
    notes: sourceUrl ? `Kaynak: ${sourceUrl}` : '',
    totalChapters: normalizedChapters.length,
    currentChapterIndex: 0,
    scrollProgress: 0,
    readChapters: [],
    lastReadTime: now,
    addedAt: now,
    lastActivityAt: now,
    createdAt: now,
    sourceUrl,
    lastScrapedChapterUrl,
    termDictionary: []
  };

  return { book, chapters: normalizedChapters };
}

export async function importBookOrPackageFile(file: File): Promise<ImportedPackageResult> {
  const lower = file.name.toLowerCase();
  let parsed: {
    book: Book;
    coverBlob?: Blob | null;
    embeddedImages?: Array<{ id: string; blob: Blob; mimeType: string }>;
    chapters: Array<{ index: number; title: string; content: string }>;
  };

  if (lower.endsWith('.json')) {
    parsed = await parseBookmarkletJsonPackage(file);
  } else if (lower.endsWith('.epub')) {
    parsed = await parseEpubFile(file);
  } else if (lower.endsWith('.txt')) {
    parsed = await parseTxtFile(file);
  } else {
    throw new Error('Desteklenmeyen dosya türü. Lütfen .json, .epub veya .txt dosyası seçin.');
  }

  await FenrirDB.saveBook(parsed.book, parsed.chapters, {
    coverBlob: parsed.coverBlob,
    embeddedImages: parsed.embeddedImages
  });
  return {
    bookId: parsed.book.id,
    title: parsed.book.title,
    chapterCount: parsed.chapters.length
  };
}
