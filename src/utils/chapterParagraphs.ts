import { extractParagraphPlainTexts } from '../services/bookSearch';
import { sanitizeChapterHtml } from './htmlSanitizer';

/**
 * Extracts paragraph strings from raw chapter HTML using the exact same block
 * selector and nesting rules as ReaderScreen's DOM collector so paragraph
 * indices match 1:1 even when ReaderScreen is unmounted.
 */
export function extractParagraphsFromChapterHtml(rawHtml: string): string[] {
  const sanitized = sanitizeChapterHtml(rawHtml, {
    allowInternalImageRefs: true,
    allowLocalBlobUrls: false
  });

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(`<div>${sanitized}</div>`, 'text/html');
      const container = doc.body.firstElementChild as HTMLElement | null;
      if (container) {
        const candidates = Array.from(
          container.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, blockquote')
        ).filter((node) => {
          if (node.parentElement?.closest('blockquote, li') && node.tagName === 'P') {
            return false;
          }
          return (node.textContent || '').trim().length > 0;
        });

        if (candidates.length > 0) {
          return candidates.map((node) => (node.textContent || '').trim());
        }

        const fallback = (container.textContent || '').trim();
        return fallback ? [fallback] : [];
      }
    } catch {
      // Fallback below
    }
  }

  return extractParagraphPlainTexts(sanitized);
}
