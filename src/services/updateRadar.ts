import * as FenrirDB from './db';
import {
  detectMissingChaptersAgainstToc,
  inspectNovelUrl,
  type DiscoveredLink
} from './webScraper';
import type { Book } from '../types';

const AUTO_RADAR_STARTUP_KEY = 'oblivion_auto_radar_startup';
const RADAR_LINKS_CACHE_KEY = 'oblivion_radar_links_v1';
const CACHE_TTL_MS = 30 * 60 * 1000;

export interface RadarScanSnapshot {
  running: boolean;
  done: number;
  total: number;
  currentBookTitle: string;
  totalUpdatesFound: number;
  checkedBooksCount: number;
  lastCompletedAt: number | null;
}

export interface CachedNewChaptersEntry {
  newLinks: DiscoveredLink[];
  usedRelay: boolean;
  checkedAt: number;
}

let snapshot: RadarScanSnapshot = {
  running: false,
  done: 0,
  total: 0,
  currentBookTitle: '',
  totalUpdatesFound: 0,
  checkedBooksCount: 0,
  lastCompletedAt: null
};

const listeners = new Set<() => void>();

function emitSnapshot() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  });
}

function setSnapshot(updater: (prev: RadarScanSnapshot) => RadarScanSnapshot) {
  snapshot = updater(snapshot);
  emitSnapshot();
}

export function getRadarSnapshot(): RadarScanSnapshot {
  return snapshot;
}

export function subscribeRadarSnapshot(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function loadAutoRadarOnStartupEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_RADAR_STARTUP_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveAutoRadarOnStartupEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_RADAR_STARTUP_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

function readLinksCacheMap(): Record<string, CachedNewChaptersEntry> {
  try {
    const raw = localStorage.getItem(RADAR_LINKS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CachedNewChaptersEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLinksCacheMap(map: Record<string, CachedNewChaptersEntry>): void {
  try {
    localStorage.setItem(RADAR_LINKS_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota errors
  }
}

export function setCachedNewChaptersForBook(
  bookId: string,
  entry: CachedNewChaptersEntry | null
): void {
  const map = readLinksCacheMap();
  if (!entry || entry.newLinks.length === 0) {
    delete map[bookId];
  } else {
    map[bookId] = entry;
  }
  writeLinksCacheMap(map);
}

export function getCachedNewChaptersForBook(bookId: string): CachedNewChaptersEntry | null {
  const map = readLinksCacheMap();
  const entry = map[bookId];
  if (!entry || !Array.isArray(entry.newLinks) || entry.newLinks.length === 0) {
    return null;
  }
  if (Date.now() - entry.checkedAt > CACHE_TTL_MS) {
    return null;
  }
  return entry;
}

export async function clearBookPendingUpdates(bookId: string): Promise<void> {
  setCachedNewChaptersForBook(bookId, null);
  try {
    await FenrirDB.updateBookPartial(bookId, { pendingNewCount: 0 });
  } catch {
    // Ignore DB update error
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export async function checkSingleBookUpdates(book: Book): Promise<{
  newLinks: DiscoveredLink[];
  tocLinks: DiscoveredLink[];
  missingMiddleCount: number;
  newTailCount: number;
  emptyCount: number;
  usedRelay: boolean;
}> {
  if (!book.sourceUrl || !book.sourceUrl.trim()) {
    throw new Error('Bu kitap için kayıtlı web kaynak adresi yok.');
  }

  const [inspectData, audit] = await Promise.all([
    inspectNovelUrl(book.sourceUrl),
    FenrirDB.getBookChapterAuditList(book.id)
  ]);

  const detection = detectMissingChaptersAgainstToc(inspectData, audit.chapters, {
    emptyChapterIndices: audit.emptyIndices
  });
  const usedRelay = Boolean(inspectData.usedRelay);

  if (detection.newLinks.length > 0) {
    setCachedNewChaptersForBook(book.id, {
      newLinks: detection.newLinks,
      usedRelay,
      checkedAt: Date.now()
    });
  } else {
    setCachedNewChaptersForBook(book.id, null);
  }

  await FenrirDB.updateBookPartial(book.id, {
    pendingNewCount: detection.newLinks.length,
    lastUpdateCheckAt: Date.now()
  });

  return {
    newLinks: detection.newLinks,
    tocLinks: detection.candidateLinks,
    missingMiddleCount: detection.missingMiddleCount,
    newTailCount: detection.newTailCount,
    emptyCount: detection.emptyCount,
    usedRelay
  };
}

export async function resolveNewChaptersForBook(book: Book): Promise<{
  newLinks: DiscoveredLink[];
  tocLinks: DiscoveredLink[];
  missingMiddleCount: number;
  newTailCount: number;
  emptyCount: number;
  usedRelay: boolean;
}> {
  // Always diff fresh against live IndexedDB state + remote TOC so deleted or skipped chapters are never masked by stale cache
  return checkSingleBookUpdates(book);
}

export async function runUpdateRadarScan(options?: {
  books?: Book[];
  onBookUpdated?: () => void;
}): Promise<{
  eligibleCount: number;
  scannedCount: number;
  updatedBooksCount: number;
  totalNewChapters: number;
  failedCount: number;
}> {
  if (snapshot.running) {
    return {
      eligibleCount: snapshot.total,
      scannedCount: snapshot.done,
      updatedBooksCount: 0,
      totalNewChapters: snapshot.totalUpdatesFound,
      failedCount: 0
    };
  }

  const allBooks = options?.books ?? (await FenrirDB.getAllBooks());

  // Focus on visible (non-hidden) books with sourceUrl in "Okunuyor" or "Güncel Bekliyor" shelves
  const eligible = allBooks
    .filter((b) => {
      if (b.isHidden) return false;
      if (!b.sourceUrl || !b.sourceUrl.trim()) return false;
      const shelf = b.shelfStatus || 'reading';
      return shelf === 'reading' || shelf === 'awaiting_update';
    })
    .sort((a, b) => {
      const aAwait = (a.shelfStatus || 'reading') === 'awaiting_update' ? 1 : 0;
      const bAwait = (b.shelfStatus || 'reading') === 'awaiting_update' ? 1 : 0;
      if (aAwait !== bAwait) return bAwait - aAwait;
      return (b.lastReadTime || 0) - (a.lastReadTime || 0);
    });

  if (eligible.length === 0) {
    return {
      eligibleCount: 0,
      scannedCount: 0,
      updatedBooksCount: 0,
      totalNewChapters: 0,
      failedCount: 0
    };
  }

  setSnapshot(() => ({
    running: true,
    done: 0,
    total: eligible.length,
    currentBookTitle: eligible[0]?.title || '',
    totalUpdatesFound: 0,
    checkedBooksCount: 0,
    lastCompletedAt: null
  }));

  let scannedCount = 0;
  let updatedBooksCount = 0;
  let totalNewChapters = 0;
  let failedCount = 0;

  try {
    for (let i = 0; i < eligible.length; i++) {
      const book = eligible[i];
      setSnapshot((prev) => ({
        ...prev,
        currentBookTitle: book.title,
        done: i
      }));

      try {
        const res = await checkSingleBookUpdates(book);
        scannedCount++;
        if (res.newLinks.length > 0) {
          updatedBooksCount++;
          totalNewChapters += res.newLinks.length;
        }
        if (res.newLinks.length > 0 || (book.pendingNewCount || 0) !== res.newLinks.length) {
          options?.onBookUpdated?.();
        }
      } catch {
        failedCount++;
      }

      setSnapshot((prev) => ({
        ...prev,
        done: i + 1,
        checkedBooksCount: scannedCount,
        totalUpdatesFound: totalNewChapters
      }));

      if (i < eligible.length - 1) {
        await delayMs(750);
      }
    }
  } finally {
    setSnapshot((prev) => ({
      ...prev,
      running: false,
      done: eligible.length,
      currentBookTitle: '',
      lastCompletedAt: Date.now()
    }));
  }

  return {
    eligibleCount: eligible.length,
    scannedCount,
    updatedBooksCount,
    totalNewChapters,
    failedCount
  };
}
