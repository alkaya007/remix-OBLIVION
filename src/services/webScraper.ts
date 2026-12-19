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
  sourceOrder?: number;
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

export function normalizeChapterUrlForCompare(url: string): string {
  const cleaned = url.trim().replace(/\s+/g, '');
  if (!cleaned) return '';
  try {
    const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    const u = new URL(withScheme);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const pathname = u.pathname.replace(/\/+$/, '').toLowerCase();
    const search = u.search ? u.search.toLowerCase() : '';
    return `${host}${pathname}${search}`;
  } catch {
    return cleaned
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

export function normalizeChapterTitleForCompare(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\u2018\u2019'`"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractChapterNumberFromUrlOrTitle(
  url?: string | null,
  title?: string | null
): number | null {
  if (title) {
    const fromTitle = extractChapterNumberFromTitle(title);
    if (fromTitle !== null && Number.isFinite(fromTitle)) {
      return fromTitle;
    }
  }
  if (url) {
    const cleaned = url.trim();
    const explicitMatch = cleaned.match(
      /(?:chapter|bolum|bölüm|ch|ep|episode|part|bol)[-_/.=](\d{1,6})(?:[/?#.\-_]|$)/i
    );
    if (explicitMatch) {
      return Number(explicitMatch[1]);
    }
    try {
      const parsed = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const lastSeg = (segments[segments.length - 1] || '').replace(/\.(html?|php|aspx?)$/i, '');
      const trailingNum = lastSeg.match(/(?:^|[-_])c?(\d{1,6})$/i);
      if (trailingNum) {
        return Number(trailingNum[1]);
      }
    } catch {
      // Ignore invalid URL fallback
    }
  }
  return null;
}

export interface MissingChapterDetectionResult {
  candidateLinks: DiscoveredLink[];
  newLinks: DiscoveredLink[];
  missingMiddleCount: number;
  newTailCount: number;
  emptyCount: number;
  matchedBy: 'toc_diff' | 'count' | 'none';
}

const GENERIC_CHAPTER_TITLES = new Set([
  'bölüm',
  'bolum',
  'chapter',
  'part',
  'kısım',
  'kisim',
  'episode'
]);

export function detectMissingChaptersAgainstToc(
  inspectData: InspectResult,
  existingChapters: ChapterMeta[],
  options?: {
    emptyChapterIndices?: Set<number>;
  }
): MissingChapterDetectionResult {
  const ordered = inspectData.suggestedReverse
    ? [...inspectData.links].reverse()
    : inspectData.links;
  const likely = ordered.filter((l) => l.isLikelyChapter);
  const rawCandidates = likely.length > 0 ? likely : ordered;

  // Deduplicate identical normalized URLs while preserving exact TOC order
  const seenRemoteUrls = new Set<string>();
  const candidateLinks: DiscoveredLink[] = [];
  for (const link of rawCandidates) {
    const normUrl = normalizeChapterUrlForCompare(link.url);
    if (normUrl && seenRemoteUrls.has(normUrl)) continue;
    if (normUrl) seenRemoteUrls.add(normUrl);
    candidateLinks.push({
      ...link,
      chapterNumber:
        link.chapterNumber ?? extractChapterNumberFromUrlOrTitle(link.url, link.title),
      sourceOrder: candidateLinks.length
    });
  }

  if (candidateLinks.length === 0) {
    return {
      candidateLinks: [],
      newLinks: [],
      missingMiddleCount: 0,
      newTailCount: 0,
      emptyCount: 0,
      matchedBy: 'none'
    };
  }

  const emptySet = options?.emptyChapterIndices ?? new Set<number>();

  // Count how many remote TOC entries share each chapter number so we know when number matching is unambiguous
  const remoteNumberCounts = new Map<number, number>();
  for (const link of candidateLinks) {
    if (link.chapterNumber !== null) {
      remoteNumberCounts.set(link.chapterNumber, (remoteNumberCounts.get(link.chapterNumber) || 0) + 1);
    }
  }

  const healthyUrls = new Set<string>();
  const emptyUrls = new Set<string>();
  const healthySourceOrders = new Set<number>();
  const emptySourceOrders = new Set<number>();
  const healthyByNumber = new Map<number, ChapterMeta[]>();
  const emptyNumbers = new Set<number>();
  const healthyTitles = new Set<string>();
  const emptyTitles = new Set<string>();

  for (const ch of existingChapters) {
    const isEmpty = emptySet.has(ch.index) || (typeof ch.wordCount === 'number' && ch.wordCount === 0);
    const normUrl = ch.sourceUrl ? normalizeChapterUrlForCompare(ch.sourceUrl) : '';
    const normTitle = normalizeChapterTitleForCompare(ch.title || '');
    const chNum = extractChapterNumberFromUrlOrTitle(ch.sourceUrl, ch.title);

    if (isEmpty) {
      if (normUrl) emptyUrls.add(normUrl);
      if (typeof ch.sourceOrder === 'number') emptySourceOrders.add(ch.sourceOrder);
      if (chNum !== null) emptyNumbers.add(chNum);
      if (normTitle.length >= 4 && !GENERIC_CHAPTER_TITLES.has(normTitle)) {
        emptyTitles.add(normTitle);
      }
      continue;
    }

    if (normUrl) healthyUrls.add(normUrl);
    if (typeof ch.sourceOrder === 'number') healthySourceOrders.add(ch.sourceOrder);
    if (chNum !== null) {
      const bucket = healthyByNumber.get(chNum) || [];
      bucket.push(ch);
      healthyByNumber.set(chNum, bucket);
    }
    if (normTitle.length >= 4 && !GENERIC_CHAPTER_TITLES.has(normTitle)) {
      healthyTitles.add(normTitle);
    }
  }

  const matchedHealthyFlags = new Array<boolean>(candidateLinks.length).fill(false);
  const matchedEmptyFlags = new Array<boolean>(candidateLinks.length).fill(false);
  let totalHealthyMatches = 0;

  for (let tocIdx = 0; tocIdx < candidateLinks.length; tocIdx++) {
    const link = candidateLinks[tocIdx];
    const normUrl = normalizeChapterUrlForCompare(link.url);
    const normTitle = normalizeChapterTitleForCompare(link.title || '');
    const remoteNum = link.chapterNumber;

    // 1. Primary: exact normalized sourceUrl match
    if (normUrl && healthyUrls.has(normUrl)) {
      matchedHealthyFlags[tocIdx] = true;
      totalHealthyMatches++;
      continue;
    }
    if (normUrl && emptyUrls.has(normUrl)) {
      matchedEmptyFlags[tocIdx] = true;
      continue;
    }

    // 2. Stored sourceOrder match (for previously synced chapters)
    if (healthySourceOrders.has(tocIdx)) {
      matchedHealthyFlags[tocIdx] = true;
      totalHealthyMatches++;
      continue;
    }
    if (emptySourceOrders.has(tocIdx)) {
      matchedEmptyFlags[tocIdx] = true;
      continue;
    }

    // 3. Fallback: normalized chapter number match (works even when titles were translated)
    if (remoteNum !== null) {
      const matchingHealthy = healthyByNumber.get(remoteNum);
      if (matchingHealthy && matchingHealthy.length > 0) {
        const isUniqueInToc = (remoteNumberCounts.get(remoteNum) || 0) === 1;
        const hasTitleMatch =
          normTitle.length >= 4 &&
          matchingHealthy.some((m) => normalizeChapterTitleForCompare(m.title || '') === normTitle);
        if (isUniqueInToc || hasTitleMatch) {
          matchedHealthyFlags[tocIdx] = true;
          totalHealthyMatches++;
          continue;
        }
      }
      if (emptyNumbers.has(remoteNum) && (remoteNumberCounts.get(remoteNum) || 0) === 1) {
        matchedEmptyFlags[tocIdx] = true;
        continue;
      }
    }

    // 4. Fallback: normalized title match
    if (normTitle.length >= 4 && !GENERIC_CHAPTER_TITLES.has(normTitle)) {
      if (healthyTitles.has(normTitle)) {
        matchedHealthyFlags[tocIdx] = true;
        totalHealthyMatches++;
        continue;
      }
      if (emptyTitles.has(normTitle)) {
        matchedEmptyFlags[tocIdx] = true;
        continue;
      }
    }
  }

  // Legacy safeguard: if existingChapters has healthy chapters but ZERO could be matched by URL/order/number/title
  // (e.g. completely unnumbered translated titles), match positionally up to existingChapters.length
  if (existingChapters.length > 0 && totalHealthyMatches === 0 && !matchedEmptyFlags.some(Boolean)) {
    const newLinks: DiscoveredLink[] = [];
    let emptyCount = 0;
    let missingMiddleCount = 0;
    let newTailCount = 0;
    for (let tocIdx = 0; tocIdx < candidateLinks.length; tocIdx++) {
      if (tocIdx < existingChapters.length) {
        const ch = existingChapters[tocIdx];
        const isEmpty = emptySet.has(ch.index) || (typeof ch.wordCount === 'number' && ch.wordCount === 0);
        if (isEmpty) {
          newLinks.push(candidateLinks[tocIdx]);
          emptyCount++;
          missingMiddleCount++;
        }
      } else {
        newLinks.push(candidateLinks[tocIdx]);
        newTailCount++;
      }
    }
    return {
      candidateLinks,
      newLinks,
      missingMiddleCount,
      newTailCount,
      emptyCount,
      matchedBy: 'count'
    };
  }

  let highestMatchedTocIdx = -1;
  for (let i = 0; i < matchedHealthyFlags.length; i++) {
    if (matchedHealthyFlags[i]) highestMatchedTocIdx = i;
  }

  const missingLinks: DiscoveredLink[] = [];
  let missingMiddleCount = 0;
  let newTailCount = 0;
  let emptyCount = 0;

  for (let tocIdx = 0; tocIdx < candidateLinks.length; tocIdx++) {
    if (matchedHealthyFlags[tocIdx]) continue;
    missingLinks.push(candidateLinks[tocIdx]);
    if (matchedEmptyFlags[tocIdx]) {
      emptyCount++;
    }
    if (highestMatchedTocIdx >= 0 && tocIdx < highestMatchedTocIdx) {
      missingMiddleCount++;
    } else {
      newTailCount++;
    }
  }

  return {
    candidateLinks,
    newLinks: missingLinks,
    missingMiddleCount,
    newTailCount,
    emptyCount,
    matchedBy: 'toc_diff'
  };
}

export function detectNewChaptersAfterExisting(
  inspectData: InspectResult,
  _book: Book,
  existingChapters: ChapterMeta[],
  options?: {
    emptyChapterIndices?: Set<number>;
  }
): MissingChapterDetectionResult {
  return detectMissingChaptersAgainstToc(inspectData, existingChapters, options);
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
