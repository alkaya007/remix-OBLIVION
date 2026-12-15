import type { Book, BookTermRule, ChapterMeta } from '../types';
import { apiFetch } from '../utils/apiAuth';
import {
  applyTermDictionaryToChapter,
  extractChapterNumberFromTitle
} from '../utils/chapterEditorUtils';

export interface DiscoveredLink {
  url: string;
  title: string;
  isLikelyChapter: boolean;
  chapterNumber: number | null;
  isGeneratedPlaceholder?: boolean;
}

export interface InspectResult {
  sourceUrl: string;
  title: string;
  author: string;
  coverDataUrl: string | null;
  links: DiscoveredLink[];
  suggestedReverse: boolean;
  usedRelay?: boolean;
}

export interface ScrapedChapterItem {
  title: string;
  content: string;
  sourceUrl: string;
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function readApiJson<T>(res: Response): Promise<T & { error?: string }> {
  const rawText = await res.text();
  const trimmed = rawText.trimStart();
  if (!trimmed) {
    throw new Error(`Sunucudan boş yanıt döndü (HTTP ${res.status}).`);
  }
  if (trimmed.startsWith('<')) {
    if (res.status === 504 || res.status === 502 || res.status === 503) {
      throw new Error(
        `Site yanıt vermekte gecikti veya sunucu zaman aşımına uğradı (HTTP ${res.status}). Lütfen tekrar deneyin.`
      );
    }
    throw new Error(
      `Sunucu beklenmeyen bir sayfa döndürdü (HTTP ${res.status}). Bağlantıyı yenileyip tekrar deneyin.`
    );
  }
  try {
    return JSON.parse(rawText) as T & { error?: string };
  } catch {
    throw new Error(`Sunucu yanıtı okunamadı (HTTP ${res.status}).`);
  }
}

export class InspectApiError extends Error {
  statusCode: number;
  isBlocked: boolean;

  constructor(message: string, statusCode = 400, isBlocked = false) {
    super(message);
    this.name = 'InspectApiError';
    this.statusCode = statusCode;
    this.isBlocked = isBlocked;
  }
}

function isBlockedMessageOrStatus(status: number, message: string, flaggedBlocked?: boolean): boolean {
  if (flaggedBlocked || status === 403 || status === 429 || status === 503) return true;
  return /captcha|cloudflare|403|koruma|doğrulama|engellendi|erişilemedi/i.test(message);
}

export async function inspectNovelUrl(rawUrl: string): Promise<InspectResult> {
  const trimmed = rawUrl.trim();
  const normalizedUrl =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `https://${trimmed}`;

  const res = await apiFetch('/api/scraper/inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: normalizedUrl })
  });
  const data = await readApiJson<InspectResult & { blocked?: boolean }>(res);
  if (!res.ok || data.error) {
    const message = data.error || 'Sayfa taranamadı.';
    throw new InspectApiError(
      message,
      res.status,
      isBlockedMessageOrStatus(res.status, message, data.blocked)
    );
  }
  if (!data.links || data.links.length === 0) {
    throw new InspectApiError('Bu sayfada açılabilecek bağlantı bulunamadı.', 400, false);
  }
  return data;
}

export async function inspectNovelHtml(
  rawHtml: string,
  rawBaseUrl?: string
): Promise<InspectResult> {
  const res = await apiFetch('/api/scraper/inspect-html', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      html: rawHtml,
      baseUrl: rawBaseUrl?.trim() || ''
    })
  });
  const data = await readApiJson<InspectResult>(res);
  if (!res.ok || data.error) {
    throw new Error(data.error || 'HTML kaynağı ayrıştırılamadı.');
  }
  if (!data.links || data.links.length === 0) {
    throw new Error('Yapıştırılan HTML içinde bölüm bağlantısı bulunamadı.');
  }
  return data;
}

export async function fetchRawHtmlSource(
  rawUrl: string
): Promise<{ finalUrl: string; html: string }> {
  const trimmed = rawUrl.trim();
  const normalizedUrl =
    trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? trimmed
      : `https://${trimmed}`;

  const res = await apiFetch('/api/fetch-html', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: normalizedUrl })
  });
  const data = await readApiJson<{ finalUrl?: string; html?: string; blocked?: boolean }>(res);
  if (!res.ok || data.error || typeof data.html !== 'string') {
    const message = data.error || 'Sayfa HTML kaynağı getirilemedi.';
    throw new InspectApiError(
      message,
      res.status,
      isBlockedMessageOrStatus(res.status, message, data.blocked)
    );
  }
  return {
    finalUrl: data.finalUrl || normalizedUrl,
    html: data.html
  };
}

function normalizeUrlForCompare(url: string): string {
  try {
    const u = new URL(url.trim());
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return url.trim().replace(/\/+$/, '').toLowerCase();
  }
}

function normalizeTitleForCompare(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectNewChaptersAfterExisting(
  inspectData: InspectResult,
  book: Book,
  existingChapters: ChapterMeta[]
): {
  candidateLinks: DiscoveredLink[];
  newLinks: DiscoveredLink[];
  matchedBy: 'url' | 'number' | 'title' | 'count' | 'none';
} {
  const ordered = inspectData.suggestedReverse
    ? [...inspectData.links].reverse()
    : inspectData.links;
  const likely = ordered.filter((l) => l.isLikelyChapter);
  const candidateLinks = likely.length > 0 ? likely : ordered;

  if (candidateLinks.length === 0) {
    return { candidateLinks, newLinks: [], matchedBy: 'none' };
  }

  // Extract trailing existing chapter number before evaluating URL match
  let lastExistingNum: number | null = null;
  for (let i = existingChapters.length - 1; i >= Math.max(0, existingChapters.length - 5); i--) {
    const num = extractChapterNumberFromTitle(existingChapters[i].title || '');
    if (num !== null) {
      lastExistingNum = num;
      break;
    }
  }

  // 1. Exact/normalized URL match against book.lastScrapedChapterUrl (only if tail isn't truncated/missing)
  if (book.lastScrapedChapterUrl) {
    const targetNorm = normalizeUrlForCompare(book.lastScrapedChapterUrl);
    const matchIdx = candidateLinks.findIndex(
      (l) => normalizeUrlForCompare(l.url) === targetNorm
    );
    if (matchIdx >= 0) {
      const matchedCandidateNum = candidateLinks[matchIdx]?.chapterNumber ?? null;
      const urlMatchIsStale =
        existingChapters.length < matchIdx + 1 ||
        (lastExistingNum !== null &&
          matchedCandidateNum !== null &&
          lastExistingNum < matchedCandidateNum);
      if (!urlMatchIsStale) {
        return {
          candidateLinks,
          newLinks: candidateLinks.slice(matchIdx + 1),
          matchedBy: 'url'
        };
      }
    }
  }

  // 2. Chapter number detection from the tail of existingChapters

  if (lastExistingNum !== null) {
    let lastMatchIdx = -1;
    for (let i = 0; i < candidateLinks.length; i++) {
      if (candidateLinks[i].chapterNumber === lastExistingNum) {
        lastMatchIdx = i;
      }
    }
    if (lastMatchIdx >= 0) {
      return {
        candidateLinks,
        newLinks: candidateLinks.slice(lastMatchIdx + 1),
        matchedBy: 'number'
      };
    }

    const strictlyGreater = candidateLinks.filter(
      (l) => l.chapterNumber !== null && l.chapterNumber > lastExistingNum!
    );
    if (strictlyGreater.length > 0) {
      return {
        candidateLinks,
        newLinks: strictlyGreater,
        matchedBy: 'number'
      };
    }
  }

  // 3. Normalized title match against the last few existing chapters
  for (let i = existingChapters.length - 1; i >= Math.max(0, existingChapters.length - 3); i--) {
    const normExisting = normalizeTitleForCompare(existingChapters[i].title || '');
    if (!normExisting || normExisting.length < 4) continue;
    const matchIdx = candidateLinks.findIndex(
      (l) => normalizeTitleForCompare(l.title) === normExisting
    );
    if (matchIdx >= 0) {
      return {
        candidateLinks,
        newLinks: candidateLinks.slice(matchIdx + 1),
        matchedBy: 'title'
      };
    }
  }

  // 4. Fallback: compare total chapter counts
  if (candidateLinks.length > existingChapters.length) {
    return {
      candidateLinks,
      newLinks: candidateLinks.slice(existingChapters.length),
      matchedBy: 'count'
    };
  }

  return { candidateLinks, newLinks: [], matchedBy: 'none' };
}

export async function scrapeChaptersWithPacing(
  targets: DiscoveredLink[],
  options: {
    initialPolitePacing?: boolean;
    signal: AbortSignal;
    termDictionary?: BookTermRule[];
    skipResultArray?: boolean;
    onPoliteModeEnabled?: () => void;
    onChaptersBatchReady?: (chapters: ScrapedChapterItem[]) => Promise<void> | void;
    onProgress?: (progress: {
      done: number;
      total: number;
      currentTitle: string;
      failedCount: number;
    }) => void;
  }
): Promise<{
  chapters: ScrapedChapterItem[];
  savedCount: number;
  lastSourceUrl: string | null;
  failedCount: number;
  usedRelay: boolean;
}> {
  let usePolitePacing = Boolean(options.initialPolitePacing);
  if (usePolitePacing) {
    options.onPoliteModeEnabled?.();
  }

  const fetched: Array<ScrapedChapterItem | null> = options.skipResultArray
    ? []
    : new Array(targets.length).fill(null);
  const pendingFlush = new Map<
    number,
    { ok: true; chapter: ScrapedChapterItem } | { ok: false }
  >();
  let nextFlushIdx = 0;
  let flushChain: Promise<void> = Promise.resolve();
  let savedCount = 0;
  let lastSourceUrl: string | null = null;
  let doneCount = 0;
  let failedCount = 0;
  let cursor = 0;

  const enqueueBatch = (batch: ScrapedChapterItem[]) => {
    if (batch.length === 0) return;
    savedCount += batch.length;
    lastSourceUrl = batch[batch.length - 1].sourceUrl || lastSourceUrl;
    if (!options.onChaptersBatchReady) return;
    flushChain = flushChain.then(async () => {
      await options.onChaptersBatchReady!(batch);
    });
  };

  const triggerOrderedFlush = () => {
    const ready: ScrapedChapterItem[] = [];
    while (pendingFlush.has(nextFlushIdx)) {
      const entry = pendingFlush.get(nextFlushIdx)!;
      pendingFlush.delete(nextFlushIdx);
      nextFlushIdx++;
      if (entry.ok) {
        ready.push(entry.chapter);
      }
    }
    enqueueBatch(ready);
  };

  const concurrency = usePolitePacing ? 1 : 3;

  const fetchOneChapterWithRetry = async (targetUrl: string) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await apiFetch('/api/scraper/chapter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: targetUrl }),
        signal: options.signal
      });
      const data = await readApiJson<{
        title?: string;
        contentHtml?: string;
        usedRelay?: boolean;
        error?: string;
      }>(res);

      if (data.usedRelay && !usePolitePacing) {
        usePolitePacing = true;
        options.onPoliteModeEnabled?.();
      }

      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleepAbortable(500, options.signal);
        continue;
      }

      if (!res.ok || !data.contentHtml) {
        throw new Error(data.error || 'İçerik alınamadı.');
      }

      return data;
    }
    throw new Error('İçerik alınamadı.');
  };

  const worker = async () => {
    while (!options.signal.aborted) {
      const idx = cursor++;
      if (idx >= targets.length) break;

      if (usePolitePacing && idx > 0) {
        await sleepAbortable(3200, options.signal);
      }

      const target = targets[idx];
      options.onProgress?.({
        done: doneCount,
        total: targets.length,
        currentTitle: target.title,
        failedCount
      });

      let wasAborted = false;
      try {
        const data = await fetchOneChapterWithRetry(target.url);
        const resolvedTitle = target.isGeneratedPlaceholder
          ? data.title || target.title || `Bölüm ${idx + 1}`
          : target.title || data.title || `Bölüm ${idx + 1}`;

        const applied = applyTermDictionaryToChapter(
          resolvedTitle,
          data.contentHtml!,
          options.termDictionary || []
        );

        const chapterItem: ScrapedChapterItem = {
          title: applied.title,
          content: applied.content,
          sourceUrl: target.url
        };

        if (!options.skipResultArray) {
          fetched[idx] = chapterItem;
        }
        pendingFlush.set(idx, { ok: true, chapter: chapterItem });
        triggerOrderedFlush();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          wasAborted = true;
          break;
        }
        failedCount++;
        pendingFlush.set(idx, { ok: false });
        triggerOrderedFlush();
      } finally {
        if (!wasAborted) {
          doneCount++;
          options.onProgress?.({
            done: doneCount,
            total: targets.length,
            currentTitle: target.title,
            failedCount
          });
        }
      }
    }
  };

  let wakeLock: { release: () => Promise<void> } | null = null;
  try {
    const navWithWakeLock = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (navWithWakeLock.wakeLock) {
      wakeLock = await navWithWakeLock.wakeLock.request('screen').catch(() => null);
    }

    await Promise.all(
      Array.from({ length: Math.min(concurrency, targets.length) }, () => worker())
    );

    // Flush any remaining completed chapters (e.g. if stopped while a lower index was in-flight)
    if (pendingFlush.size > 0) {
      const remainingKeys = Array.from(pendingFlush.keys()).sort((a, b) => a - b);
      const tailBatch: ScrapedChapterItem[] = [];
      for (const k of remainingKeys) {
        const entry = pendingFlush.get(k);
        if (entry?.ok) {
          tailBatch.push(entry.chapter);
        }
      }
      pendingFlush.clear();
      enqueueBatch(tailBatch);
    }

    await flushChain;
  } finally {
    if (wakeLock) {
      await wakeLock.release().catch(() => {});
    }
  }

  return {
    chapters: fetched.filter((ch): ch is ScrapedChapterItem => ch !== null),
    savedCount,
    lastSourceUrl,
    failedCount,
    usedRelay: usePolitePacing
  };
}
