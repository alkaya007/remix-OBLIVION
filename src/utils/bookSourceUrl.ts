import type { Book } from '../types';

const NOVEL_ROOT_SECTION_RE =
  /^\/(novel|novels|book|books|series|serie|roman|kitap|manga|manhwa|webtoon|fiction|story|stories|read)\/([^/]+)\/.+$/i;

const CHAPTER_SLUG_SEGMENT_RE =
  /^(?:bolum|bölüm|chapter|ch|ep|episode|part|blm|cilt|kisim|kısım)[-_]?\d+/i;

/**
 * Validates and normalizes an external URL, strictly allowing only http: and https: protocols.
 * Rejects javascript:, data:, file:, or malformed URLs.
 */
export function sanitizeHttpUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Given a valid http(s) chapter URL, derives the parent novel/series landing URL when the path
 * follows a standard novel subpath (e.g. /novel/slug/bolum-824 -> /novel/slug).
 * Falls back to the original chapter URL when no standard novel root pattern matches.
 */
export function deriveNovelRootUrl(validUrl: string): string {
  const clean = sanitizeHttpUrl(validUrl);
  if (!clean) return validUrl;
  try {
    const parsed = new URL(clean);
    const trimmedPath = parsed.pathname.replace(/\/+$/, '');

    const sectionMatch = trimmedPath.match(NOVEL_ROOT_SECTION_RE);
    if (sectionMatch && sectionMatch[1] && sectionMatch[2]) {
      return `${parsed.origin}/${sectionMatch[1]}/${sectionMatch[2]}`;
    }

    const segments = trimmedPath.split('/').filter(Boolean);
    if (segments.length >= 2) {
      const lastSegment = decodeURIComponent(segments[segments.length - 1] || '');
      const prevSegment = segments[segments.length - 2] || '';
      if (
        CHAPTER_SLUG_SEGMENT_RE.test(lastSegment) &&
        prevSegment.length >= 2 &&
        !/^(chapter|chapters|bolum|bolumler|read|oku)$/i.test(prevSegment)
      ) {
        return `${parsed.origin}/${segments.slice(0, -1).join('/')}`;
      }
    }

    return parsed.href;
  } catch {
    return clean;
  }
}

/**
 * Resolves the clickable source URL for a book using strict priority:
 * 1. Explicit `book.sourceUrl` (if valid http/https)
 * 2. Last-to-first scan of `chapters` (or `book.lastScrapedChapterUrl`) -> derives novel root if standard subpath,
 *    otherwise returns that chapter URL directly.
 * 3. Strictly allows only http:// and https:// URLs.
 */
export function resolveBookSourceUrl(
  book: Pick<Book, 'sourceUrl' | 'lastScrapedChapterUrl'> & {
    chapters?: Array<{ sourceUrl?: string | null }>;
  },
  chaptersMeta?: Array<{ sourceUrl?: string | null }>
): string | null {
  const direct = sanitizeHttpUrl(book.sourceUrl);
  if (direct) return direct;

  const list =
    chaptersMeta && chaptersMeta.length > 0
      ? chaptersMeta
      : Array.isArray(book.chapters)
      ? book.chapters
      : [];

  for (let i = list.length - 1; i >= 0; i--) {
    const candidate = sanitizeHttpUrl(list[i]?.sourceUrl);
    if (candidate) {
      return deriveNovelRootUrl(candidate);
    }
  }

  const lastScraped = sanitizeHttpUrl(book.lastScrapedChapterUrl);
  if (lastScraped) {
    return deriveNovelRootUrl(lastScraped);
  }

  return null;
}

/**
 * Extracts a compact display domain (without leading www.) for a valid http(s) URL.
 */
export function formatSourceDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}
