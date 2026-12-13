import DOMPurify from 'dompurify';

const ALLOWED_CHAPTER_TAGS = [
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'sub',
  'sup',
  'span',
  'div',
  'ul',
  'ol',
  'li',
  'pre',
  'code',
  'ruby',
  'rt',
  'rp',
  'img',
  'figure',
  'figcaption',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td'
];

const ALLOWED_CHAPTER_ATTRS = ['src', 'alt', 'title'];

const FORBIDDEN_CHAPTER_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'link',
  'meta',
  'base',
  'noscript',
  'template',
  'audio',
  'video',
  'source',
  'track',
  'a',
  'picture',
  'canvas'
];

const FORBIDDEN_CHAPTER_ATTRS = [
  'style',
  'class',
  'id',
  'srcset',
  'href',
  'xlink:href',
  'formaction',
  'poster',
  'background',
  'action',
  'ping'
];

const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|x-png|jpeg|pjpeg|jpg|gif|webp|avif|bmp)(?:;[a-z0-9.+-]+=[a-z0-9._+-]+)*;base64,[a-zA-Z0-9+/=\s]+$/i;
const INTERNAL_IMAGE_URI_RE = /^oblivion-img:\/\/[a-zA-Z0-9_-]+$/i;

export interface SanitizeChapterHtmlOptions {
  allowInternalImageRefs?: boolean;
  allowLocalBlobUrls?: boolean;
  allowedBlobUrls?: ReadonlySet<string>;
}

function isAllowedImageSrc(src: string, options: SanitizeChapterHtmlOptions): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;

  if (SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) {
    return true;
  }

  if (options.allowInternalImageRefs !== false && INTERNAL_IMAGE_URI_RE.test(trimmed)) {
    return true;
  }

  if (options.allowLocalBlobUrls && trimmed.startsWith('blob:')) {
    if (options.allowedBlobUrls) {
      return options.allowedBlobUrls.has(trimmed);
    }
    if (typeof window !== 'undefined' && window.location?.origin) {
      return trimmed.startsWith(`blob:${window.location.origin}/`);
    }
  }

  return false;
}

export function sanitizeChapterHtml(
  rawHtml: string,
  options: SanitizeChapterHtmlOptions = {}
): string {
  const input = typeof rawHtml === 'string' ? rawHtml.trim() : '';
  if (!input) return '<p></p>';

  if (typeof window === 'undefined' || typeof DOMPurify?.sanitize !== 'function') {
    return input;
  }

  const allowInternal = options.allowInternalImageRefs !== false;
  const allowBlob = Boolean(options.allowLocalBlobUrls);

  const allowedUriRegexp = allowBlob
    ? allowInternal
      ? /^(?:data:image\/(?:png|x-png|jpeg|pjpeg|jpg|gif|webp|avif|bmp)(?:;[a-z0-9.+-]+=[a-z0-9._+-]+)*;base64,[a-zA-Z0-9+/=\s]+|oblivion-img:\/\/[a-zA-Z0-9_-]+|blob:https?:\/\/[^\s"'<>]+)$/i
      : /^(?:data:image\/(?:png|x-png|jpeg|pjpeg|jpg|gif|webp|avif|bmp)(?:;[a-z0-9.+-]+=[a-z0-9._+-]+)*;base64,[a-zA-Z0-9+/=\s]+|blob:https?:\/\/[^\s"'<>]+)$/i
    : allowInternal
    ? /^(?:data:image\/(?:png|x-png|jpeg|pjpeg|jpg|gif|webp|avif|bmp)(?:;[a-z0-9.+-]+=[a-z0-9._+-]+)*;base64,[a-zA-Z0-9+/=\s]+|oblivion-img:\/\/[a-zA-Z0-9_-]+)$/i
    : SAFE_RASTER_DATA_IMAGE_RE;

  DOMPurify.removeAllHooks();
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    const tagName = (node.nodeName || '').toLowerCase();
    if (tagName === 'img') {
      const src = node.getAttribute('src') || '';
      if (!isAllowedImageSrc(src, options)) {
        node.removeAttribute('src');
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      }
    } else if (node.hasAttribute && node.hasAttribute('src')) {
      node.removeAttribute('src');
    }
  });

  try {
    const cleaned = DOMPurify.sanitize(input, {
      ALLOWED_TAGS: ALLOWED_CHAPTER_TAGS,
      ALLOWED_ATTR: ALLOWED_CHAPTER_ATTRS,
      FORBID_TAGS: FORBIDDEN_CHAPTER_TAGS,
      FORBID_ATTR: FORBIDDEN_CHAPTER_ATTRS,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      ALLOWED_URI_REGEXP: allowedUriRegexp,
      KEEP_CONTENT: true
    });
    return typeof cleaned === 'string' && cleaned.trim() ? cleaned.trim() : '<p></p>';
  } finally {
    DOMPurify.removeAllHooks();
  }
}

export function sanitizeCoverImageReference(rawCover: unknown): string | null {
  if (typeof rawCover !== 'string') return null;
  const trimmed = rawCover.trim();
  if (!trimmed) return null;

  if (SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Reject invalid or relative untrusted URIs
  }

  return null;
}
