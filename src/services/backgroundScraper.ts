import * as FenrirDB from './db';
import { syncDownloadNotifications } from './downloadNotifications';
import {
  buildEpubBlob,
  sanitizeEpubFilename,
  triggerEpubDownload,
  type EpubInputChapter
} from './epubBuilder';
import { DEFAULT_TRANSLATION_STYLE } from './translationStyles';
import { clearBookPendingUpdates, setCachedNewChaptersForBook } from './updateRadar';
import {
  normalizeChapterUrlForCompare,
  readApiJson,
  type DiscoveredLink,
  type InspectResult
} from './webScraper';
import type {
  Book,
  BookTermRule,
  ChapterMeta,
  DownloadJobChapterItem,
  DownloadJobRecord,
  TranslationStyleId
} from '../types';
import { apiFetch } from '../utils/apiAuth';
import { applyTermDictionaryToChapter } from '../utils/chapterEditorUtils';
import { setDownloadWakeLockActive, sleepAbortableOrVisible } from '../utils/wakeLock';

export type BackgroundJobStatus =
  | 'idle'
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'error';

export interface BackgroundDownloadJob {
  id: string;
  mode: 'new' | 'append' | 'retry';
  isHidden?: boolean;
  bookId: string | null;
  bookTitle: string;
  bookAuthor: string;
  sourceUrl: string | null;
  coverDataUrl: string | null;
  host: string;
  status: BackgroundJobStatus;
  queueReason: 'same_host' | 'max_slots' | null;
  done: number;
  total: number;
  savedCount: number;
  failedCount: number;
  pendingCount: number;
  currentTitle: string;
  serverQueued?: boolean;
  serverQueuePosition?: number | null;
  serverQueuedSince?: number | null;
  cooldownUntil?: number | null;
  usedRelay: boolean;
  blockedByCloudflare?: boolean;
  alsoDownloadEpub: boolean;
  epubDownloaded: boolean;
  autoTranslate: boolean;
  autoDownloadTranslatedEpub: boolean;
  translationStyle: TranslationStyleId;
  errorMessage: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface ChapterSavedEvent {
  bookId: string;
  addedMetas: ChapterMeta[];
  totalChapters: number;
  created: boolean;
  reordered?: boolean;
  remappedCurrentChapterIndex?: number;
}

export interface ScraperInspectorDraft {
  inputMode: 'url' | 'pattern' | 'html';
  urlInput: string;
  patternSuffix: string;
  patternStart: string;
  patternEnd: string;
  patternBookTitle: string;
  htmlInput: string;
  inspectResult: InspectResult | null;
  bookTitle: string;
  bookAuthor: string;
  linksList: DiscoveredLink[];
  selectedUrls: Set<string>;
  linkScope: 'chapters' | 'all';
  linkSearch: string;
  rangeStart: string;
  rangeEnd: string;
  displayLimit: number;
  alsoDownloadEpub: boolean;
  autoTranslate: boolean;
  autoDownloadTranslatedEpub: boolean;
  translationStyle: TranslationStyleId;
}

interface ServerJobUpdate {
  seq: number;
  index: number;
  status: 'saved' | 'failed';
  title?: string;
  contentHtml?: string;
  sourceUrl?: string;
  error?: string;
}

interface ServerJobPollResponse {
  id: string;
  host: string;
  status: 'queued' | 'running' | 'completed' | 'stopped' | 'error';
  queuePosition?: number | null;
  total: number;
  done: number;
  savedCount: number;
  failedCount: number;
  usedRelay: boolean;
  blockedByCloudflare?: boolean;
  currentTitle: string;
  latestSeq: number;
  hasMore: boolean;
  updates: ServerJobUpdate[];
  errorMessage: string | null;
  lastActivityAt?: number;
}

const MAX_PARALLEL_DISTINCT_HOSTS = 3;
const CLEANUP_COMPLETED_OLDER_THAN_MS = 24 * 60 * 60_000;
const SERVER_STOP_TIMEOUT_MS = 3_000;
const REATTACH_ACTIVE_WINDOW_MS = 30_000;
const REATTACH_PROBE_TIMEOUT_MS = 8_000;

const CF_COOLDOWN_BACKOFF_MS = [12_000, 25_000, 45_000, 75_000] as const;
const CF_COOLDOWN_JITTER_MIN_MS = 1_000;
const CF_COOLDOWN_JITTER_MAX_MS = 3_000;
const PACED_DELAY_STEPS_MS = [2_200, 2_700, 4_300, 5_800] as const;
const PACED_RELAX_EVERY_CLEAN_SAVES = 10;

class ScraperRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScraperRateLimitError';
  }
}

function isCloudflareOrRateLimitError(msg?: string | null): boolean {
  if (!msg) return false;
  return /cloudflare|captcha|\b403\b|\b429\b|too many requests|rate\s*limit|istek sınırı|hız sınırı|koruma duvarı|doğrulama duvarı/i.test(
    msg
  );
}

function randomIntInclusive(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const onDone = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = window.setTimeout(onDone, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const recordsById = new Map<string, DownloadJobRecord>();
const currentTitleById = new Map<string, string>();
const serverQueuedById = new Map<
  string,
  { queued: boolean; queuePosition: number | null; queuedSince: number }
>();
const cooldownUntilById = new Map<string, number>();
const pendingReattachIds = new Set<string>();
const restartingJobIds = new Set<string>();
const runningControllers = new Map<string, AbortController>();
const runningByHost = new Map<string, string>();
const pendingServerStopPromises = new Map<string, Promise<void>>();
const pendingStopsByBookId = new Map<string, Set<Promise<void>>>();
const pendingStopsByHost = new Map<string, Set<Promise<void>>>();
const dismissedBannerIds = new Set<string>();
const deletedBookIds = new Set<string>();
const tocOrderHintsByJobId = new Map<
  string,
  {
    tocOrderByUrl: Record<string, number>;
    tocOrderByNumber: Record<number, number>;
  }
>();

let initPromise: Promise<void> | null = null;
let cachedAllJobsSnapshot: BackgroundDownloadJob[] = [];
let cachedPrimaryJobSnapshot: BackgroundDownloadJob | null = null;
let cachedInterruptedSnapshot: DownloadJobRecord[] = [];

function createEmptyInspectorDraft(): ScraperInspectorDraft {
  return {
    inputMode: 'url',
    urlInput: '',
    patternSuffix: 'bolum-{n}',
    patternStart: '1',
    patternEnd: '100',
    patternBookTitle: '',
    htmlInput: '',
    inspectResult: null,
    bookTitle: '',
    bookAuthor: '',
    linksList: [],
    selectedUrls: new Set(),
    linkScope: 'chapters',
    linkSearch: '',
    rangeStart: '1',
    rangeEnd: '50',
    displayLimit: 150,
    alsoDownloadEpub: true,
    autoTranslate: false,
    autoDownloadTranslatedEpub: false,
    translationStyle: DEFAULT_TRANSLATION_STYLE
  };
}

let inspectorDraft: ScraperInspectorDraft = createEmptyInspectorDraft();
let secretInspectorDraft: ScraperInspectorDraft = createEmptyInspectorDraft();

const jobListeners = new Set<() => void>();
const chapterListeners = new Set<(event: ChapterSavedEvent) => void>();
const completionListeners = new Set<(job: BackgroundDownloadJob) => void>();

function normalizeHost(rawUrl: string | null | undefined): string {
  if (!rawUrl) return 'unknown';
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase() || 'unknown';
  } catch {
    return 'unknown';
  }
}

function cloneJobRecord(record: DownloadJobRecord): DownloadJobRecord {
  return {
    ...record,
    chapters: record.chapters.map((ch) => ({ ...ch })),
    termDictionary: record.termDictionary ? [...record.termDictionary] : undefined
  };
}

function computeCounts(record: DownloadJobRecord) {
  let savedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  for (const ch of record.chapters) {
    if (ch.status === 'saved') savedCount++;
    else if (ch.status === 'failed') failedCount++;
    else pendingCount++;
  }
  return {
    savedCount,
    failedCount,
    pendingCount,
    done: savedCount + failedCount,
    total: record.chapters.length
  };
}

function toBackgroundDownloadJob(record: DownloadJobRecord): BackgroundDownloadJob {
  const counts = computeCounts(record);
  const nextPending = record.chapters.find(
    (c) => c.status === 'fetching' || c.status === 'pending'
  );
  const fallbackTitle = nextPending?.title || record.chapters[record.chapters.length - 1]?.title || '';
  const serverQueueInfo = serverQueuedById.get(record.id);
  const rawCooldownUntil = cooldownUntilById.get(record.id) ?? null;
  const activeCooldownUntil =
    rawCooldownUntil && rawCooldownUntil > Date.now() ? rawCooldownUntil : null;
  const liveTitle = currentTitleById.get(record.id) || fallbackTitle;
  const hideUncreatedBookId =
    record.mode === 'new' &&
    counts.savedCount === 0 &&
    (record.status === 'stopped' || record.status === 'error');

  return {
    id: record.id,
    mode: record.mode,
    isHidden: Boolean(record.isHidden),
    bookId: hideUncreatedBookId ? null : record.bookId,
    bookTitle: record.bookTitle,
    bookAuthor: record.bookAuthor,
    sourceUrl: record.sourceUrl,
    coverDataUrl: record.coverDataUrl,
    host: record.host,
    status: record.status,
    queueReason: record.queueReason || null,
    done: counts.done,
    total: counts.total,
    savedCount: counts.savedCount,
    failedCount: counts.failedCount,
    pendingCount: counts.pendingCount,
    currentTitle: liveTitle,
    serverQueued: Boolean(serverQueueInfo?.queued),
    serverQueuePosition: serverQueueInfo?.queuePosition ?? null,
    serverQueuedSince: serverQueueInfo?.queued ? serverQueueInfo.queuedSince : null,
    cooldownUntil: activeCooldownUntil,
    usedRelay: record.usedRelay,
    blockedByCloudflare: Boolean(record.blockedByCloudflare),
    alsoDownloadEpub: record.alsoDownloadEpub,
    epubDownloaded: record.epubDownloaded,
    autoTranslate: record.autoTranslate,
    autoDownloadTranslatedEpub: record.autoDownloadTranslatedEpub,
    translationStyle: record.translationStyle,
    errorMessage: record.errorMessage,
    startedAt: record.createdAt,
    finishedAt: record.finishedAt
  };
}

function rebuildSnapshots(): void {
  const allActiveAndBanners: BackgroundDownloadJob[] = [];
  const interrupted: DownloadJobRecord[] = [];

  for (const rec of recordsById.values()) {
    const counts = computeCounts(rec);
    if (rec.status === 'paused' && counts.pendingCount + counts.failedCount > 0) {
      interrupted.push(cloneJobRecord(rec));
      continue;
    }
    if (
      (rec.status === 'completed' || rec.status === 'stopped' || rec.status === 'error') &&
      dismissedBannerIds.has(rec.id)
    ) {
      continue;
    }
    allActiveAndBanners.push(toBackgroundDownloadJob(rec));
  }

  const statusOrder: Record<BackgroundJobStatus, number> = {
    running: 0,
    queued: 1,
    paused: 2,
    error: 3,
    stopped: 4,
    completed: 5,
    idle: 6
  };

  allActiveAndBanners.sort((a, b) => {
    const diff = statusOrder[a.status] - statusOrder[b.status];
    if (diff !== 0) return diff;
    return b.startedAt - a.startedAt;
  });

  interrupted.sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));

  cachedAllJobsSnapshot = allActiveAndBanners;
  cachedPrimaryJobSnapshot = allActiveAndBanners[0] || null;
  cachedInterruptedSnapshot = interrupted;
}

function emitJobChange(): void {
  rebuildSnapshots();
  setDownloadWakeLockActive(runningControllers.size > 0);
  const pausedBlocked = cachedInterruptedSnapshot
    .filter((rec) => rec.blockedByCloudflare && !rec.isHidden)
    .map(toBackgroundDownloadJob);
  const publicJobsForNotifications = cachedAllJobsSnapshot.filter((j) => !j.isHidden);
  void syncDownloadNotifications(
    pausedBlocked.length > 0
      ? [...publicJobsForNotifications, ...pausedBlocked]
      : publicJobsForNotifications
  );
  jobListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber error
    }
  });
}

function emitChaptersSaved(event: ChapterSavedEvent): void {
  chapterListeners.forEach((fn) => {
    try {
      fn(event);
    } catch {
      // Ignore subscriber error
    }
  });
}

function emitJobFinished(job: BackgroundDownloadJob): void {
  completionListeners.forEach((fn) => {
    try {
      fn(job);
    } catch {
      // Ignore subscriber error
    }
  });
}

async function persistRecord(record: DownloadJobRecord): Promise<void> {
  try {
    await FenrirDB.saveDownloadJob(cloneJobRecord(record));
  } catch {
    // Best effort persistence
  }
}

export function getBackgroundJobSnapshot(): BackgroundDownloadJob | null {
  return cachedPrimaryJobSnapshot;
}

export function getAllBackgroundJobsSnapshot(): BackgroundDownloadJob[] {
  return cachedAllJobsSnapshot;
}

export function getInterruptedDownloadJobsSnapshot(): DownloadJobRecord[] {
  return cachedInterruptedSnapshot;
}

export function subscribeBackgroundJob(listener: () => void): () => void {
  jobListeners.add(listener);
  return () => {
    jobListeners.delete(listener);
  };
}

export function subscribeBackgroundChapters(
  listener: (event: ChapterSavedEvent) => void
): () => void {
  chapterListeners.add(listener);
  return () => {
    chapterListeners.delete(listener);
  };
}

export function subscribeBackgroundCompletion(
  listener: (job: BackgroundDownloadJob) => void
): () => void {
  completionListeners.add(listener);
  return () => {
    completionListeners.delete(listener);
  };
}

export function getInspectorDraft(): ScraperInspectorDraft {
  return inspectorDraft;
}

export function updateInspectorDraft(partial: Partial<ScraperInspectorDraft>) {
  inspectorDraft = {
    ...inspectorDraft,
    ...partial
  };
}

export function getSecretInspectorDraft(): ScraperInspectorDraft {
  return secretInspectorDraft;
}

export function updateSecretInspectorDraft(partial: Partial<ScraperInspectorDraft>) {
  secretInspectorDraft = {
    ...secretInspectorDraft,
    ...partial
  };
}

export function clearSecretInspectorDraft(): void {
  secretInspectorDraft = createEmptyInspectorDraft();
}

function trackPendingStop(
  map: Map<string, Set<Promise<void>>>,
  key: string | null | undefined,
  promise: Promise<void>
): void {
  if (!key) return;
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(promise);
  void promise.finally(() => {
    const current = map.get(key);
    if (current) {
      current.delete(promise);
      if (current.size === 0) map.delete(key);
    }
  });
}

function stopServerJobOnServer(
  serverJobId: string | null | undefined,
  bookId?: string | null,
  host?: string | null
): Promise<void> {
  if (!serverJobId) return Promise.resolve();
  const existing = pendingServerStopPromises.get(serverJobId);
  if (existing) {
    trackPendingStop(pendingStopsByBookId, bookId, existing);
    trackPendingStop(pendingStopsByHost, host, existing);
    return existing;
  }

  const p = (async () => {
    const stopController = new AbortController();
    const timeoutId =
      typeof window !== 'undefined'
        ? window.setTimeout(() => stopController.abort(), SERVER_STOP_TIMEOUT_MS)
        : null;
    try {
      await apiFetch(`/api/scraper/jobs/${encodeURIComponent(serverJobId)}/stop`, {
        method: 'POST',
        signal: stopController.signal
      });
    } catch {
      // Best-effort stop with 3s timeout
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
      pendingServerStopPromises.delete(serverJobId);
    }
  })();

  pendingServerStopPromises.set(serverJobId, p);
  trackPendingStop(pendingStopsByBookId, bookId, p);
  trackPendingStop(pendingStopsByHost, host, p);
  return p;
}

export async function stopDownloadJobById(jobId: string): Promise<void> {
  const record = recordsById.get(jobId);
  if (!record) return;

  const serverJobIdToStop = record.serverJobId;
  const controller = runningControllers.get(jobId);
  if (controller) {
    if (serverJobIdToStop) {
      record.serverJobId = null;
    }
    controller.abort();
    if (serverJobIdToStop) {
      await stopServerJobOnServer(serverJobIdToStop, record.bookId, record.host);
    }
    return;
  }

  if (record.status === 'queued' || record.status === 'paused') {
    for (const ch of record.chapters) {
      if (ch.status === 'fetching') ch.status = 'pending';
    }
    record.status = 'stopped';
    record.queueReason = null;
    record.finishedAt = Date.now();
    record.updatedAt = record.finishedAt;
    record.errorMessage = 'İndirme durduruldu.';
    if (serverJobIdToStop) {
      record.serverJobId = null;
    }
    void persistRecord(record);
    emitJobChange();
    emitJobFinished(toBackgroundDownloadJob(record));
    scheduleClientQueue();
    if (serverJobIdToStop) {
      await stopServerJobOnServer(serverJobIdToStop, record.bookId, record.host);
    }
  }
}

export function stopBackgroundDownload(options?: { isHidden?: boolean }): void {
  const scope =
    typeof options?.isHidden === 'boolean'
      ? cachedAllJobsSnapshot.filter((j) => Boolean(j.isHidden) === options.isHidden)
      : cachedAllJobsSnapshot;
  const target =
    scope.find((j) => j.status === 'running') ||
    scope.find((j) => j.status === 'queued') ||
    scope[0] ||
    null;
  if (target) {
    void stopDownloadJobById(target.id);
  }
}

export async function forceClearAndRestartDownloadJob(jobId: string): Promise<void> {
  const record = recordsById.get(jobId);
  if (!record) return;

  const clearController = new AbortController();
  const clearTimer =
    typeof window !== 'undefined'
      ? window.setTimeout(() => clearController.abort(), REATTACH_PROBE_TIMEOUT_MS)
      : null;

  try {
    const res = await apiFetch('/api/scrape/force-clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: record.host,
        bookId: record.bookId
      }),
      signal: clearController.signal
    });
    if (!res.ok) {
      const errData = await readApiJson<Record<string, unknown>>(res).catch(
        (): Record<string, unknown> => ({})
      );
      throw new Error(
        typeof errData.error === 'string'
          ? errData.error
          : `Sunucu kuyruğu sıfırlanamadı (HTTP ${res.status}).`
      );
    }
  } finally {
    if (clearTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(clearTimer);
    }
  }

  pendingReattachIds.delete(jobId);
  serverQueuedById.delete(jobId);
  cooldownUntilById.delete(jobId);
  currentTitleById.delete(jobId);

  const runningCtrl = runningControllers.get(jobId);
  if (runningCtrl) {
    restartingJobIds.add(jobId);
    record.serverJobId = null;
    record.serverCursor = 0;
    runningCtrl.abort();
    return;
  }

  for (const ch of record.chapters) {
    if (ch.status === 'fetching') ch.status = 'pending';
  }
  record.serverJobId = null;
  record.serverCursor = 0;
  record.status = 'queued';
  record.queueReason = null;
  record.errorMessage = null;
  record.finishedAt = null;
  record.updatedAt = Date.now();
  await persistRecord(record);
  scheduleClientQueue();
}

export function dismissBackgroundJobById(jobId: string): void {
  const record = recordsById.get(jobId);
  if (!record) return;
  if (record.status === 'running' || record.status === 'queued') return;
  dismissedBannerIds.add(jobId);
  emitJobChange();
}

export function dismissBackgroundJobBanner(options?: { isHidden?: boolean }): void {
  for (const rec of recordsById.values()) {
    if (
      typeof options?.isHidden === 'boolean' &&
      Boolean(rec.isHidden) !== options.isHidden
    ) {
      continue;
    }
    if (rec.status !== 'running' && rec.status !== 'queued' && rec.status !== 'paused') {
      dismissedBannerIds.add(rec.id);
    }
  }
  emitJobChange();
}

export function cancelDownloadIfBookMatches(bookId: string): void {
  deletedBookIds.add(bookId);
  for (const [jobId, rec] of Array.from(recordsById.entries())) {
    if (rec.bookId !== bookId) continue;
    const ctrl = runningControllers.get(jobId);
    if (ctrl) {
      ctrl.abort();
    }
    if (runningByHost.get(rec.host) === jobId) {
      runningByHost.delete(rec.host);
    }
    if (rec.serverJobId) {
      void stopServerJobOnServer(rec.serverJobId, rec.bookId, rec.host);
    }
    recordsById.delete(jobId);
    serverQueuedById.delete(jobId);
    cooldownUntilById.delete(jobId);
    dismissedBannerIds.delete(jobId);
    void FenrirDB.deleteDownloadJob(jobId).catch(() => {});
  }
  emitJobChange();
  scheduleClientQueue();
}

export async function dismissInterruptedDownloadJob(jobId: string): Promise<void> {
  const rec = recordsById.get(jobId);
  if (rec) {
    if (rec.serverJobId) {
      await stopServerJobOnServer(rec.serverJobId, rec.bookId, rec.host);
    }
    recordsById.delete(jobId);
    serverQueuedById.delete(jobId);
    cooldownUntilById.delete(jobId);
    dismissedBannerIds.delete(jobId);
  }
  await FenrirDB.deleteDownloadJob(jobId).catch(() => {});
  emitJobChange();
}

export async function initializeDownloadQueue(): Promise<void> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const persisted = await FenrirDB.getAllDownloadJobs();
      const now = Date.now();

      for (const job of persisted) {
        const counts = computeCounts(job);

        // Clean up very old jobs that finished cleanly with zero missing chapters
        if (
          (job.status === 'completed' || job.status === 'stopped') &&
          counts.failedCount === 0 &&
          counts.pendingCount === 0 &&
          now - (job.finishedAt || job.updatedAt || job.createdAt) > CLEANUP_COMPLETED_OLDER_THAN_MS
        ) {
          void FenrirDB.deleteDownloadJob(job.id).catch(() => {});
          continue;
        }

        if (job.status === 'running' || job.status === 'queued') {
          for (const ch of job.chapters) {
            if (ch.status === 'fetching') ch.status = 'pending';
          }
          job.status = 'paused';
          job.queueReason = null;
          job.updatedAt = now;
          job.errorMessage =
            counts.pendingCount > 0
              ? 'Uygulama kapandığı için indirme duraklatıldı.'
              : job.errorMessage;
          await persistRecord(job);
        } else if (
          job.status === 'completed' ||
          job.status === 'stopped' ||
          job.status === 'error'
        ) {
          // Do not flood the banner with stale historical finishes on fresh app start
          dismissedBannerIds.add(job.id);
        }

        recordsById.set(job.id, job);
      }

      emitJobChange();
    } catch {
      // Ignore init read errors
    }
  })();

  return initPromise;
}

export async function buildAndDownloadBookEpub(bookId: string): Promise<string> {
  const [book, chaptersMeta] = await Promise.all([
    FenrirDB.getBook(bookId),
    FenrirDB.getBookChaptersList(bookId)
  ]);

  if (!book || chaptersMeta.length === 0) {
    throw new Error('EPUB oluşturmak için kitap bölümleri bulunamadı.');
  }

  const coverDataUrl = await FenrirDB.resolveBookCoverDataUrl(book);
  const epubChapters: EpubInputChapter[] = [];
  for (const meta of chaptersMeta) {
    const ch = await FenrirDB.getChapter(bookId, meta.index);
    if (!ch) continue;
    epubChapters.push({
      title: ch.title,
      contentHtml: await FenrirDB.inlineBookImagesAsDataUrls(ch.content)
    });
  }

  if (epubChapters.length === 0) {
    throw new Error('EPUB oluşturmak için kitap bölümleri bulunamadı.');
  }

  const epubBlob = await buildEpubBlob({
    title: book.title,
    author: book.author || 'Web Kaynağı',
    coverDataUrl,
    chapters: epubChapters
  });

  const filename = sanitizeEpubFilename(book.title);
  triggerEpubDownload(epubBlob, filename);
  return filename;
}

function scheduleClientQueue(): void {
  // Clean finished controllers
  for (const [jobId, ctrl] of Array.from(runningControllers.entries())) {
    const rec = recordsById.get(jobId);
    if (!rec || rec.status !== 'running' || ctrl.signal.aborted) {
      if (!rec || rec.status !== 'running') {
        runningControllers.delete(jobId);
      }
    }
  }
  for (const [host, jobId] of Array.from(runningByHost.entries())) {
    const rec = recordsById.get(jobId);
    if (!rec || rec.status !== 'running') {
      runningByHost.delete(host);
    }
  }

  const queuedCandidates = Array.from(recordsById.values())
    .filter((rec) => rec.status === 'queued')
    .sort((a, b) => a.createdAt - b.createdAt);

  for (const candidate of queuedCandidates) {
    if (runningControllers.size >= MAX_PARALLEL_DISTINCT_HOSTS) {
      break;
    }
    if (runningByHost.has(candidate.host)) {
      continue;
    }

    const controller = new AbortController();
    runningControllers.set(candidate.id, controller);
    runningByHost.set(candidate.host, candidate.id);
    candidate.status = 'running';
    candidate.queueReason = null;
    candidate.errorMessage = null;
    candidate.updatedAt = Date.now();
    void persistRecord(candidate);
    void executeServerBackedJob(candidate, controller);
  }

  // Update queueReason for remaining queued jobs
  for (const rec of recordsById.values()) {
    if (rec.status !== 'queued') {
      if (rec.queueReason) rec.queueReason = null;
      continue;
    }
    rec.queueReason = runningByHost.has(rec.host)
      ? 'same_host'
      : runningControllers.size >= MAX_PARALLEL_DISTINCT_HOSTS
      ? 'max_slots'
      : null;
  }

  emitJobChange();
}

function buildEnsureBookPayload(record: DownloadJobRecord): Book | undefined {
  if (record.mode !== 'new') return undefined;
  return {
    id: record.bookId,
    title: record.bookTitle,
    author: record.bookAuthor,
    format: 'epub',
    cover: record.coverDataUrl,
    coverImage: record.coverDataUrl,
    rating: 0,
    notes: record.sourceUrl ? `Kaynak: ${record.sourceUrl}` : '',
    totalChapters: 1,
    currentChapterIndex: 0,
    scrollProgress: 0,
    readChapters: [],
    lastReadTime: record.createdAt,
    addedAt: record.createdAt,
    lastActivityAt: record.createdAt,
    createdAt: record.createdAt,
    sourceUrl: record.sourceUrl,
    lastScrapedChapterUrl: null,
    autoTranslateNewChapters: record.autoTranslate,
    autoDownloadTranslatedEpub: record.autoDownloadTranslatedEpub,
    termDictionary: record.termDictionary || [],
    translationStyle: record.translationStyle,
    ...(record.isHidden ? { isHidden: true } : {})
  };
}

async function ensurePreviousServerJobsStopped(
  record: DownloadJobRecord,
  signal: AbortSignal
): Promise<void> {
  const waitList: Promise<void>[] = [];

  for (const other of recordsById.values()) {
    if (other.id === record.id || !other.serverJobId) continue;
    if (other.bookId === record.bookId) {
      const oldServerId = other.serverJobId;
      other.serverJobId = null;
      waitList.push(stopServerJobOnServer(oldServerId, other.bookId, other.host));
    }
  }

  const bookPending = pendingStopsByBookId.get(record.bookId);
  if (bookPending) {
    for (const p of bookPending) {
      waitList.push(p);
    }
  }
  const hostPending = pendingStopsByHost.get(record.host);
  if (hostPending) {
    for (const p of hostPending) {
      waitList.push(p);
    }
  }

  if (waitList.length === 0 || signal.aborted) return;

  await Promise.race([
    Promise.allSettled(waitList).then(() => undefined),
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => resolve(), { once: true });
    })
  ]);
}

async function createServerJobForPending(
  record: DownloadJobRecord,
  signal: AbortSignal,
  options?: { maxTargets?: number }
): Promise<string> {
  await ensurePreviousServerJobsStopped(record, signal);
  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const allPendingChapters = record.chapters.filter(
    (ch) => ch.status === 'pending' || ch.status === 'fetching'
  );
  const selectedChapters =
    typeof options?.maxTargets === 'number' && options.maxTargets > 0
      ? allPendingChapters.slice(0, options.maxTargets)
      : allPendingChapters;

  const pendingTargets = selectedChapters.map((ch) => ({
    index: ch.index,
    url: ch.url,
    title: ch.title,
    isGeneratedPlaceholder: ch.isGeneratedPlaceholder
  }));

  if (pendingTargets.length === 0) {
    throw new Error('İndirilecek bekleyen bölüm bulunamadı.');
  }

  const res = await apiFetch('/api/scraper/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bookTitle: record.bookTitle,
      bookId: record.bookId,
      sourceUrl: record.sourceUrl,
      initialUsedRelay: record.usedRelay,
      targets: pendingTargets
    }),
    signal
  });

  const data = await readApiJson<{
    serverJobId?: string;
    jobId?: string;
    host?: string;
    status?: 'queued' | 'running' | 'completed' | 'stopped' | 'error';
    usedRelay?: boolean;
  }>(res);
  const resolvedJobId = data.serverJobId || data.jobId;
  if (!res.ok || !resolvedJobId) {
    const errMsg =
      data.error || `Sunucu indirme kuyruğu başlatılamadı (HTTP ${res.status}).`;
    if (res.status === 429) {
      throw new ScraperRateLimitError(errMsg);
    }
    throw new Error(errMsg);
  }

  record.serverJobId = resolvedJobId;
  record.serverCursor = 0;
  if (data.host) record.host = data.host;
  if (data.status === 'queued') {
    const existingQueue = serverQueuedById.get(record.id);
    serverQueuedById.set(record.id, {
      queued: true,
      queuePosition: null,
      queuedSince: existingQueue?.queued ? existingQueue.queuedSince : Date.now()
    });
    currentTitleById.set(record.id, 'Sunucu kuyruğunda sıra bekleniyor...');
  } else {
    serverQueuedById.delete(record.id);
  }
  const selectedIndices = new Set(selectedChapters.map((ch) => ch.index));
  for (const ch of record.chapters) {
    if (selectedIndices.has(ch.index) && ch.status === 'pending') {
      ch.status = 'fetching';
    }
  }
  record.updatedAt = Date.now();
  await persistRecord(record);
  return resolvedJobId;
}

async function executeServerBackedJob(
  record: DownloadJobRecord,
  controller: AbortController
): Promise<void> {
  const { signal } = controller;
  const BATCH_PERSIST_SIZE = 5;
  const POLL_TIMEOUT_MS = 25_000;
  const chapterByIndex = new Map<number, DownloadJobChapterItem>(
    record.chapters.map((c) => [c.index, c])
  );

  const bufferedChapters: Array<{
    item: DownloadJobChapterItem;
    chapterIndex: number;
    sourceOrder?: number;
    title: string;
    content: string;
    sourceUrl?: string | null;
    isPlaceholder?: boolean;
    errorMessage?: string;
  }> = [];
  const bufferedIndices = new Set<number>();
  let lastFlushFailed = false;

  let consecutiveCfHits = 0;
  let pacedMode = false;
  let pacedStepIndex = 1;
  let cleanSavesSinceCf = 0;

  const onRealChaptersPersisted = (count: number) => {
    if (count <= 0) return;
    consecutiveCfHits = 0;
    if (pacedMode) {
      cleanSavesSinceCf += count;
      while (cleanSavesSinceCf >= PACED_RELAX_EVERY_CLEAN_SAVES) {
        pacedStepIndex = Math.max(0, pacedStepIndex - 1);
        cleanSavesSinceCf -= PACED_RELAX_EVERY_CLEAN_SAVES;
      }
    }
  };

  const flushBufferedChapters = async (options?: { finalFlush?: boolean }): Promise<boolean> => {
    lastFlushFailed = false;
    if (bufferedChapters.length === 0) {
      return false;
    }
    if (deletedBookIds.has(record.bookId)) {
      bufferedChapters.length = 0;
      bufferedIndices.clear();
      return false;
    }

    const toSave = [...bufferedChapters];
    const hasAnyRealChapterAlready = record.chapters.some((c) => c.status === 'saved');
    const hasRealInBatch = toSave.some((c) => !c.isPlaceholder);

    const commitBufferedStatuses = () => {
      const now = Date.now();
      let newlySavedReal = 0;
      for (const entry of toSave) {
        if (entry.isPlaceholder) {
          entry.item.status = 'failed';
          entry.item.error = entry.errorMessage || '[Bölüm alınamadı]';
          entry.item.attempts = (entry.item.attempts || 0) + 1;
          entry.item.updatedAt = now;
        } else {
          entry.item.title = entry.title;
          entry.item.status = 'saved';
          entry.item.error = undefined;
          entry.item.updatedAt = now;
          newlySavedReal++;
        }
        bufferedIndices.delete(entry.item.index);
      }
      bufferedChapters.splice(0, toSave.length);
      if (newlySavedReal > 0) {
        onRealChaptersPersisted(newlySavedReal);
      }
    };

    // Avoid creating an empty book containing only failed placeholders if nothing real succeeded yet.
    // Keep placeholders buffered while downloading so no index gaps appear once a real chapter lands;
    // only finalize them as failed on finalFlush.
    if (!hasAnyRealChapterAlready && !hasRealInBatch) {
      if (!options?.finalFlush) {
        return false;
      }
      commitBufferedStatuses();
      return false;
    }

    try {
      if (record.mode === 'append') {
        // Never write broken placeholders into IndexedDB for missing-chapter scans; keep failed ones cleanly retryable
        const realOnly = toSave.filter((c) => !c.isPlaceholder);
        if (realOnly.length === 0) {
          commitBufferedStatuses();
          return false;
        }

        const tocHints = tocOrderHintsByJobId.get(record.id);
        const batchRes = await FenrirDB.upsertOrderedMissingChaptersBatch({
          bookId: record.bookId,
          chapters: realOnly.map((entry) => ({
            title: entry.title,
            content: entry.content,
            sourceUrl: entry.sourceUrl,
            sourceOrder: entry.sourceOrder
          })),
          tocOrderByUrl: tocHints?.tocOrderByUrl,
          tocOrderByNumber: tocHints?.tocOrderByNumber
        });

        commitBufferedStatuses();

        if (batchRes && !deletedBookIds.has(record.bookId)) {
          emitChaptersSaved({
            bookId: record.bookId,
            addedMetas: batchRes.addedMetas,
            totalChapters: batchRes.totalChapters,
            created: batchRes.created,
            reordered: batchRes.reordered,
            remappedCurrentChapterIndex: batchRes.remappedCurrentChapterIndex
          });
        }
        return true;
      }

      const batchRes = await FenrirDB.upsertScrapedChaptersBatch({
        bookId: record.bookId,
        chapters: toSave.map((entry) => ({
          chapterIndex: entry.chapterIndex,
          sourceOrder: entry.sourceOrder,
          title: entry.title,
          content: entry.content,
          sourceUrl: entry.sourceUrl
        })),
        ensureBook: buildEnsureBookPayload(record)
      });

      commitBufferedStatuses();

      if (batchRes && !deletedBookIds.has(record.bookId)) {
        emitChaptersSaved({
          bookId: record.bookId,
          addedMetas: batchRes.addedMetas,
          totalChapters: batchRes.totalChapters,
          created: batchRes.created
        });
      }
      return true;
    } catch (writeErr) {
      lastFlushFailed = true;
      throw writeErr;
    }
  };

  try {
    let serverRecreates = 0;
    let transientErrors = 0;
    let blockedByCloudflare = false;
    let roundCfHit = false;
    let roundCfErrorMessage: string | null = null;
    let bookInitializedInDb =
      record.mode !== 'new' || record.chapters.some((c) => c.status === 'saved');
    let cachedActiveTerms: BookTermRule[] = record.termDictionary || [];
    let termsFetchedFromBook = false;

    const handleAutomaticCloudflareCooldown = async (
      cfErrorMsg: string | null
    ): Promise<'retry' | 'blocked' | 'done'> => {
      for (let i = bufferedChapters.length - 1; i >= 0; i--) {
        const entry = bufferedChapters[i];
        if (entry.isPlaceholder && isCloudflareOrRateLimitError(entry.errorMessage)) {
          entry.item.status = 'pending';
          entry.item.error = undefined;
          bufferedIndices.delete(entry.item.index);
          bufferedChapters.splice(i, 1);
        }
      }

      if (bufferedChapters.length > 0) {
        const flushed = await flushBufferedChapters();
        if (flushed) bookInitializedInDb = true;
      }

      for (const ch of record.chapters) {
        if (ch.status === 'fetching') {
          ch.status = 'pending';
        }
      }

      record.serverJobId = null;
      record.serverCursor = 0;
      serverQueuedById.delete(record.id);

      const hasMorePending = record.chapters.some((ch) => ch.status === 'pending');
      if (!hasMorePending) {
        return 'done';
      }

      consecutiveCfHits += 1;
      if (consecutiveCfHits > CF_COOLDOWN_BACKOFF_MS.length) {
        if (cfErrorMsg) {
          record.errorMessage = cfErrorMsg;
        }
        return 'blocked';
      }

      if (!pacedMode) {
        pacedMode = true;
        pacedStepIndex = 1;
      } else if (consecutiveCfHits === 1) {
        pacedStepIndex = Math.min(PACED_DELAY_STEPS_MS.length - 1, pacedStepIndex + 1);
      }
      cleanSavesSinceCf = 0;

      const baseBackoffMs = CF_COOLDOWN_BACKOFF_MS[consecutiveCfHits - 1];
      const jitterMs = randomIntInclusive(CF_COOLDOWN_JITTER_MIN_MS, CF_COOLDOWN_JITTER_MAX_MS);
      const cooldownMs = baseBackoffMs + jitterMs;
      const cooldownUntil = Date.now() + cooldownMs;
      const initialSec = Math.max(1, Math.ceil(cooldownMs / 1000));

      cooldownUntilById.set(record.id, cooldownUntil);
      currentTitleById.set(
        record.id,
        `Site hız sınırı — ${initialSec} sn sonra otomatik devam ediyor...`
      );
      record.errorMessage = null;
      record.updatedAt = Date.now();
      await persistRecord(record);
      emitJobChange();

      try {
        await sleepAbortable(cooldownMs, signal);
      } finally {
        cooldownUntilById.delete(record.id);
      }

      if (signal.aborted || deletedBookIds.has(record.bookId)) {
        return 'done';
      }

      const nextPending = record.chapters.find(
        (c) => c.status === 'pending' || c.status === 'fetching'
      );
      if (nextPending?.title) {
        currentTitleById.set(record.id, nextPending.title);
      } else {
        currentTitleById.delete(record.id);
      }
      emitJobChange();
      return 'retry';
    };

    // If resuming after a page refresh (F5), check if the previous serverJobId is still actively running (<30s)
    if (pendingReattachIds.delete(record.id) && record.serverJobId && !signal.aborted) {
      const candidateServerId = record.serverJobId;
      let canReattach = false;
      const probeCtrl = new AbortController();
      const onParentAbort = () => probeCtrl.abort();
      signal.addEventListener('abort', onParentAbort, { once: true });
      const probeTimer = window.setTimeout(() => probeCtrl.abort(), REATTACH_PROBE_TIMEOUT_MS);

      try {
        const probeRes = await apiFetch(
          `/api/scraper/jobs/${encodeURIComponent(candidateServerId)}?since=${record.serverCursor}&limit=1`,
          { signal: probeCtrl.signal }
        );
        if (probeRes.ok) {
          const probeSnap = await readApiJson<ServerJobPollResponse>(probeRes);
          const recentlyActive =
            typeof probeSnap.lastActivityAt === 'number' &&
            Date.now() - probeSnap.lastActivityAt <= REATTACH_ACTIVE_WINDOW_MS;
          if (probeSnap.status === 'running' && recentlyActive) {
            canReattach = true;
          }
        }
      } catch {
        canReattach = false;
      } finally {
        window.clearTimeout(probeTimer);
        signal.removeEventListener('abort', onParentAbort);
      }

      if (!canReattach && !signal.aborted) {
        void stopServerJobOnServer(candidateServerId, record.bookId, record.host);
        record.serverJobId = null;
        record.serverCursor = 0;
        for (const ch of record.chapters) {
          if (ch.status === 'fetching') ch.status = 'pending';
        }
        await persistRecord(record);
      }
    }

    while (!signal.aborted && !deletedBookIds.has(record.bookId)) {
      const remaining = record.chapters.filter(
        (ch) => ch.status === 'pending' || ch.status === 'fetching'
      );
      if (remaining.length === 0) {
        break;
      }

      if (!record.serverJobId) {
        roundCfHit = false;
        roundCfErrorMessage = null;
        try {
          await createServerJobForPending(
            record,
            signal,
            pacedMode ? { maxTargets: 1 } : undefined
          );
          emitJobChange();
        } catch (createErr) {
          if (createErr instanceof ScraperRateLimitError && !signal.aborted) {
            const action = await handleAutomaticCloudflareCooldown(createErr.message);
            if (action === 'retry') continue;
            if (action === 'blocked') {
              blockedByCloudflare = true;
            }
            break;
          }
          throw createErr;
        }
      }

      const serverJobId = record.serverJobId!;
      let pollRes: Response;
      const pollController = new AbortController();
      const onParentAbort = () => pollController.abort();
      if (signal.aborted) {
        pollController.abort();
      } else {
        signal.addEventListener('abort', onParentAbort, { once: true });
      }
      const pollTimeoutId = window.setTimeout(() => {
        pollController.abort();
      }, POLL_TIMEOUT_MS);

      try {
        pollRes = await apiFetch(
          `/api/scraper/jobs/${encodeURIComponent(serverJobId)}?since=${record.serverCursor}&limit=20`,
          { signal: pollController.signal }
        );
      } catch (err) {
        if (signal.aborted) break;
        transientErrors++;
        if (transientErrors >= 4) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            throw new Error('İndirme sunucusu yanıt vermedi (zaman aşımı).');
          }
          throw err;
        }
        await sleepAbortableOrVisible(2200, signal);
        continue;
      } finally {
        window.clearTimeout(pollTimeoutId);
        signal.removeEventListener('abort', onParentAbort);
      }

      if (pollRes.status === 404) {
        // Server memory queue restarted or expired; recreate seamlessly
        record.serverJobId = null;
        record.serverCursor = 0;
        for (const ch of record.chapters) {
          if (ch.status === 'fetching') ch.status = 'pending';
        }
        await persistRecord(record);
        serverRecreates++;
        if (serverRecreates > 3) {
          throw new Error('Sunucu indirme oturumu yeniden başlatılamadı.');
        }
        continue;
      }

      if (pollRes.status === 429) {
        await sleepAbortable(randomIntInclusive(3_500, 5_500), signal);
        continue;
      }

      if (!pollRes.ok) {
        transientErrors++;
        const errPayload = await readApiJson<Record<string, unknown>>(pollRes).catch(
          () => ({ error: `Sunucu hatası (HTTP ${pollRes.status})` })
        );
        if (pollRes.status < 500 || transientErrors >= 4) {
          throw new Error(
            typeof errPayload.error === 'string'
              ? errPayload.error
              : `İndirme kuyruğu hatası (HTTP ${pollRes.status})`
          );
        }
        await sleepAbortableOrVisible(2500, signal);
        continue;
      }

      transientErrors = 0;
      const snapshot = await readApiJson<ServerJobPollResponse>(pollRes);

      const prevUsedRelay = record.usedRelay;
      const prevCurrentTitle = currentTitleById.get(record.id) || '';
      const prevServerQueue = serverQueuedById.get(record.id);
      const prevServerQueued = Boolean(prevServerQueue?.queued);
      const prevServerQueuePos = prevServerQueue?.queuePosition ?? null;

      if (snapshot.usedRelay && !record.usedRelay) {
        record.usedRelay = true;
      }

      if (snapshot.status === 'queued') {
        const nextPos =
          typeof snapshot.queuePosition === 'number' && snapshot.queuePosition > 0
            ? snapshot.queuePosition
            : null;
        serverQueuedById.set(record.id, {
          queued: true,
          queuePosition: nextPos,
          queuedSince: prevServerQueue?.queued ? prevServerQueue.queuedSince : Date.now()
        });
        currentTitleById.set(
          record.id,
          nextPos && nextPos > 1
            ? `Sunucu kuyruğunda sıra bekleniyor... (#${nextPos})`
            : 'Sunucu kuyruğunda sıra bekleniyor...'
        );
      } else {
        serverQueuedById.delete(record.id);
        if (snapshot.currentTitle) {
          currentTitleById.set(record.id, snapshot.currentTitle);
        }
      }

      const nextServerQueue = serverQueuedById.get(record.id);
      const metaChanged =
        record.usedRelay !== prevUsedRelay ||
        (currentTitleById.get(record.id) || '') !== prevCurrentTitle ||
        Boolean(nextServerQueue?.queued) !== prevServerQueued ||
        (nextServerQueue?.queuePosition ?? null) !== prevServerQueuePos;

      const updates = Array.isArray(snapshot.updates)
        ? [...snapshot.updates].sort((a, b) => a.seq - b.seq)
        : [];

      if (updates.length > 0 && !deletedBookIds.has(record.bookId)) {
        if (!termsFetchedFromBook) {
          const existingBook = await FenrirDB.getBook(record.bookId).catch(() => undefined);
          if (existingBook?.termDictionary && existingBook.termDictionary.length > 0) {
            cachedActiveTerms = existingBook.termDictionary;
          }
          if (existingBook) {
            bookInitializedInDb = true;
          }
          termsFetchedFromBook = true;
        }

        let maxSeq = record.serverCursor;

        for (const upd of updates) {
          if (upd.seq > maxSeq) maxSeq = upd.seq;
          const item = chapterByIndex.get(upd.index);
          if (!item || item.status === 'saved' || bufferedIndices.has(item.index)) continue;

          if (upd.status === 'saved' && upd.contentHtml) {
            const rawTitle = upd.title || item.title || `Bölüm ${item.bookChapterIndex + 1}`;
            const applied = applyTermDictionaryToChapter(
              rawTitle,
              upd.contentHtml,
              cachedActiveTerms
            );

            // Keep item non-'saved' until IndexedDB write completes in flushBufferedChapters
            bufferedIndices.add(item.index);
            bufferedChapters.push({
              item,
              chapterIndex: item.bookChapterIndex,
              sourceOrder: item.sourceOrder,
              title: applied.title,
              content: applied.content,
              sourceUrl: upd.sourceUrl || item.url,
              isPlaceholder: false
            });

            // Flush immediately once the first chapter (index 0, or earliest available if 0 already finished) lands so "Şimdi Oku" activates right away
            const hasPendingEarlierChapter = record.chapters.some(
              (c) =>
                c.index < item.index &&
                !bufferedIndices.has(c.index) &&
                (c.status === 'pending' || c.status === 'fetching')
            );
            if (!bookInitializedInDb && (!hasPendingEarlierChapter || bufferedChapters.length >= BATCH_PERSIST_SIZE)) {
              const flushed = await flushBufferedChapters();
              if (flushed) bookInitializedInDb = true;
            } else if (bookInitializedInDb && bufferedChapters.length >= BATCH_PERSIST_SIZE) {
              await flushBufferedChapters();
            }
          } else {
            const errMsg = upd.error || '[Bölüm alınamadı]';
            const isCfOrRateLimit =
              Boolean(snapshot.blockedByCloudflare) || isCloudflareOrRateLimitError(errMsg);

            if (isCfOrRateLimit) {
              roundCfHit = true;
              if (!roundCfErrorMessage && errMsg !== '[Bölüm alınamadı]') {
                roundCfErrorMessage = errMsg;
              }
              // Keep chapter pending so automatic cooldown retries it cleanly without writing broken placeholders
              item.status = 'pending';
              item.error = undefined;
              item.updatedAt = Date.now();
            } else if (record.mode !== 'append' && !snapshot.blockedByCloudflare && upd.contentHtml) {
              // In missing/append mode, do NOT write broken placeholder HTML so failed chapters remain genuinely missing & retryable
              bufferedIndices.add(item.index);
              bufferedChapters.push({
                item,
                chapterIndex: item.bookChapterIndex,
                sourceOrder: item.sourceOrder,
                title: upd.title || item.title || `Bölüm ${item.bookChapterIndex + 1}`,
                content: upd.contentHtml,
                sourceUrl: upd.sourceUrl || item.url,
                isPlaceholder: true,
                errorMessage: errMsg
              });
              if (bookInitializedInDb && bufferedChapters.length >= BATCH_PERSIST_SIZE) {
                await flushBufferedChapters();
              }
            } else {
              item.status = 'failed';
              item.error = errMsg;
              item.attempts = (item.attempts || 0) + 1;
              item.updatedAt = Date.now();
            }
          }
        }

        record.serverCursor = maxSeq;
        record.updatedAt = Date.now();
        await persistRecord(record);
        emitJobChange();

        if (maxSeq > 0) {
          void apiFetch(`/api/scraper/jobs/${encodeURIComponent(serverJobId)}/ack`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ upToSeq: maxSeq })
          }).catch(() => {});
        }
      } else if (metaChanged) {
        emitJobChange();
      }

      if (snapshot.blockedByCloudflare || isCloudflareOrRateLimitError(snapshot.errorMessage)) {
        roundCfHit = true;
        if (snapshot.errorMessage) {
          roundCfErrorMessage = snapshot.errorMessage;
        }
      }

      if (
        (snapshot.status === 'completed' ||
          snapshot.status === 'stopped' ||
          snapshot.status === 'error') &&
        !snapshot.hasMore
      ) {
        if (roundCfHit) {
          const action = await handleAutomaticCloudflareCooldown(
            roundCfErrorMessage || snapshot.errorMessage || null
          );
          if (action === 'retry') {
            continue;
          }
          if (action === 'blocked') {
            blockedByCloudflare = true;
          }
          break;
        }

        if (pacedMode) {
          if (bufferedChapters.length > 0) {
            const flushed = await flushBufferedChapters();
            if (flushed) bookInitializedInDb = true;
          }
          for (const ch of record.chapters) {
            if (ch.status === 'fetching') ch.status = 'pending';
          }
          record.serverJobId = null;
          record.serverCursor = 0;
          record.updatedAt = Date.now();
          await persistRecord(record);
          emitJobChange();

          const hasMorePending = record.chapters.some((ch) => ch.status === 'pending');
          if (!hasMorePending) {
            break;
          }

          const baseDelayMs = PACED_DELAY_STEPS_MS[pacedStepIndex] ?? 2_700;
          const pacingJitterMs = randomIntInclusive(200, 900);
          await sleepAbortable(baseDelayMs + pacingJitterMs, signal);
          continue;
        }

        if (snapshot.status === 'error' && snapshot.errorMessage) {
          record.errorMessage = snapshot.errorMessage;
        }
        break;
      }

      await sleepAbortableOrVisible(snapshot.hasMore ? 120 : 650, signal);
    }

    await flushBufferedChapters({ finalFlush: true });

    if (deletedBookIds.has(record.bookId)) {
      return;
    }

    if (signal.aborted) {
      if (restartingJobIds.has(record.id)) {
        return;
      }
      if (record.serverJobId) {
        const toStop = record.serverJobId;
        record.serverJobId = null;
        await stopServerJobOnServer(toStop, record.bookId, record.host);
      }
      for (const ch of record.chapters) {
        if (ch.status === 'fetching') ch.status = 'pending';
      }
      record.status = 'stopped';
      record.finishedAt = Date.now();
      record.updatedAt = record.finishedAt;
      const counts = computeCounts(record);
      record.errorMessage =
        counts.savedCount === 0 ? 'İndirme iptal edildi.' : null;
      await persistRecord(record);
      emitJobChange();
      emitJobFinished(toBackgroundDownloadJob(record));
      return;
    }

    for (const ch of record.chapters) {
      if (ch.status === 'fetching') ch.status = 'pending';
    }

    if (blockedByCloudflare) {
      record.blockedByCloudflare = true;
      record.status = 'paused';
      record.serverJobId = null;
      record.serverCursor = 0;
      record.errorMessage =
        record.errorMessage ||
        'Cloudflare (403/503) koruması algılandı. İndirme duraklatıldı; Tarayıcı Yer İmi (Bookmarklet) ile devam edebilirsiniz.';
      record.updatedAt = Date.now();
      await persistRecord(record);
      emitJobChange();
      emitJobFinished(toBackgroundDownloadJob(record));
      return;
    }

    const counts = computeCounts(record);
    if (counts.savedCount === 0 && counts.failedCount > 0) {
      if (record.mode === 'append') {
        setCachedNewChaptersForBook(record.bookId, null);
        await FenrirDB.updateBookPartial(record.bookId, {
          pendingNewCount: counts.failedCount
        }).catch(() => {});
      }
      record.status = 'error';
      record.errorMessage =
        record.mode === 'append'
          ? `${counts.failedCount} bölüm indirilemedi, tekrar dene.`
          : record.errorMessage || 'Seçilen bağlantılardan okunabilir bölüm içeriği çıkarılamadı.';
      record.finishedAt = Date.now();
      record.updatedAt = record.finishedAt;
      await persistRecord(record);
      emitJobChange();
      emitJobFinished(toBackgroundDownloadJob(record));
      return;
    }

    if (record.mode === 'append') {
      if (counts.failedCount > 0) {
        setCachedNewChaptersForBook(record.bookId, null);
        await FenrirDB.updateBookPartial(record.bookId, {
          pendingNewCount: counts.failedCount
        }).catch(() => {});
      } else if (counts.savedCount > 0) {
        await clearBookPendingUpdates(record.bookId).catch(() => {});
      }
    }

    if (record.alsoDownloadEpub && !record.epubDownloaded && counts.savedCount > 0) {
      try {
        await buildAndDownloadBookEpub(record.bookId);
        record.epubDownloaded = true;
      } catch {
        // Book is still saved safely in library
      }
    }

    if (counts.pendingCount > 0) {
      // Never mark job completed while unsaved/pending chapters still remain
      record.status = 'paused';
      record.serverJobId = null;
      record.serverCursor = 0;
      record.errorMessage =
        record.errorMessage ||
        `${counts.pendingCount} bölüm veritabanına kaydedilemedi; devam ederek tekrar deneyin.`;
      record.updatedAt = Date.now();
      await persistRecord(record);
      emitJobChange();
      return;
    }

    record.status = 'completed';
    record.errorMessage =
      counts.failedCount > 0
        ? `${counts.failedCount} bölüm indirilemedi, tekrar dene.`
        : null;
    record.finishedAt = Date.now();
    record.updatedAt = record.finishedAt;
    await persistRecord(record);
    emitJobChange();
    emitJobFinished(toBackgroundDownloadJob(record));
  } catch (err) {
    let flushError: unknown = null;
    if (bufferedChapters.length > 0 && !lastFlushFailed) {
      try {
        await flushBufferedChapters({ finalFlush: true });
      } catch (fErr) {
        flushError = fErr;
      }
    }

    // Any chapter still left in bufferedChapters failed to persist to IndexedDB; never leave it marked 'saved'
    const hadUnflushedChapters = bufferedChapters.length > 0;
    if (hadUnflushedChapters) {
      const now = Date.now();
      for (const entry of bufferedChapters) {
        if (entry.isPlaceholder) {
          entry.item.status = 'failed';
          entry.item.error = entry.errorMessage || '[Bölüm alınamadı]';
          entry.item.attempts = (entry.item.attempts || 0) + 1;
          entry.item.updatedAt = now;
        } else {
          entry.item.status = 'pending';
          entry.item.updatedAt = now;
        }
      }
      bufferedChapters.length = 0;
      bufferedIndices.clear();
      // Reset server cursor so resume re-fetches and persists any chapters that weren't saved locally
      record.serverJobId = null;
      record.serverCursor = 0;
    }

    if (deletedBookIds.has(record.bookId)) {
      return;
    }

    if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      if (restartingJobIds.has(record.id)) {
        return;
      }
      if (record.serverJobId) {
        const toStop = record.serverJobId;
        record.serverJobId = null;
        await stopServerJobOnServer(toStop, record.bookId, record.host);
      }
      for (const ch of record.chapters) {
        if (ch.status === 'fetching') ch.status = 'pending';
      }
      record.status = 'stopped';
      if (flushError) {
        record.errorMessage =
          flushError instanceof Error
            ? `Bazı bölümler kaydedilemedi: ${flushError.message}`
            : 'Bazı bölümler veritabanına kaydedilemedi.';
      }
      record.finishedAt = Date.now();
      record.updatedAt = record.finishedAt;
      await persistRecord(record);
      emitJobChange();
      emitJobFinished(toBackgroundDownloadJob(record));
      return;
    }

    // Preserve progress cleanly as paused/error so user can resume from exact unsaved point
    for (const ch of record.chapters) {
      if (ch.status === 'fetching') ch.status = 'pending';
    }
    const counts = computeCounts(record);
    const effectiveErr = flushError || err;
    const msg =
      effectiveErr instanceof Error
        ? effectiveErr.message
        : 'Bağlantı kesildi, indirme duraklatıldı.';
    record.status = counts.pendingCount > 0 ? 'paused' : 'error';
    record.errorMessage = msg;
    record.updatedAt = Date.now();
    if (record.status === 'error') {
      record.finishedAt = record.updatedAt;
    }
    await persistRecord(record);
    emitJobChange();
    if (record.status === 'error') {
      emitJobFinished(toBackgroundDownloadJob(record));
    }
  } finally {
    runningControllers.delete(record.id);
    if (runningByHost.get(record.host) === record.id) {
      runningByHost.delete(record.host);
    }
    currentTitleById.delete(record.id);
    serverQueuedById.delete(record.id);
    cooldownUntilById.delete(record.id);
    if (record.status === 'completed' || record.status === 'stopped' || record.status === 'error') {
      tocOrderHintsByJobId.delete(record.id);
    }
    if (restartingJobIds.delete(record.id)) {
      for (const ch of record.chapters) {
        if (ch.status === 'fetching') ch.status = 'pending';
      }
      record.serverJobId = null;
      record.serverCursor = 0;
      record.status = 'queued';
      record.queueReason = null;
      record.errorMessage = null;
      record.finishedAt = null;
      record.updatedAt = Date.now();
      void persistRecord(record);
    }
    scheduleClientQueue();
  }
}

function hasActiveJobForBook(bookId: string): boolean {
  for (const rec of recordsById.values()) {
    if (rec.bookId === bookId && (rec.status === 'running' || rec.status === 'queued')) {
      return true;
    }
  }
  return false;
}

export async function clearStaleDownloadJobsForBook(bookId: string): Promise<void> {
  const staleIds: string[] = [];
  for (const [id, rec] of recordsById.entries()) {
    if (rec.bookId === bookId && rec.status !== 'running' && rec.status !== 'queued') {
      staleIds.push(id);
    }
  }
  for (const id of staleIds) {
    recordsById.delete(id);
    dismissedBannerIds.delete(id);
    currentTitleById.delete(id);
    serverQueuedById.delete(id);
    cooldownUntilById.delete(id);
    pendingReattachIds.delete(id);
    tocOrderHintsByJobId.delete(id);
    await FenrirDB.deleteDownloadJob(id).catch(() => {});
  }

  // Also sweep any non-active persisted jobs in IndexedDB that weren't loaded into memory
  const dbJobs = await FenrirDB.getDownloadJobsByBookId(bookId).catch(() => []);
  for (const job of dbJobs) {
    if (job.status !== 'running' && job.status !== 'queued') {
      recordsById.delete(job.id);
      dismissedBannerIds.delete(job.id);
      tocOrderHintsByJobId.delete(job.id);
      await FenrirDB.deleteDownloadJob(job.id).catch(() => {});
    }
  }

  emitJobChange();
}

function buildTocOrderHints(tocLinks?: DiscoveredLink[]): {
  tocOrderByUrl: Record<string, number>;
  tocOrderByNumber: Record<number, number>;
} | null {
  if (!tocLinks || tocLinks.length === 0) return null;
  const tocOrderByUrl: Record<string, number> = {};
  const numberCounts = new Map<number, number>();
  const numberOrder = new Map<number, number>();

  tocLinks.forEach((link, idx) => {
    const order = typeof link.sourceOrder === 'number' ? link.sourceOrder : idx;
    const normUrl = normalizeChapterUrlForCompare(link.url);
    if (normUrl && tocOrderByUrl[normUrl] === undefined) {
      tocOrderByUrl[normUrl] = order;
    }
    if (typeof link.chapterNumber === 'number' && Number.isFinite(link.chapterNumber)) {
      numberCounts.set(link.chapterNumber, (numberCounts.get(link.chapterNumber) || 0) + 1);
      numberOrder.set(link.chapterNumber, order);
    }
  });

  const tocOrderByNumber: Record<number, number> = {};
  for (const [num, count] of numberCounts.entries()) {
    if (count === 1) {
      const order = numberOrder.get(num);
      if (order !== undefined) tocOrderByNumber[num] = order;
    }
  }

  return { tocOrderByUrl, tocOrderByNumber };
}

export async function startBackgroundNovelDownload(params: {
  targets: DiscoveredLink[];
  bookTitle: string;
  bookAuthor: string;
  sourceUrl: string | null;
  coverDataUrl: string | null;
  initialUsedRelay: boolean;
  alsoDownloadEpub: boolean;
  autoTranslate?: boolean;
  autoDownloadTranslatedEpub?: boolean;
  translationStyle?: TranslationStyleId;
  isHidden?: boolean;
}): Promise<void> {
  if (!params.targets.length) {
    throw new Error('Lütfen en az bir bölüm bağlantısı seçin.');
  }

  const now = Date.now();
  const jobId = `job_${now}_${Math.random().toString(36).slice(2, 6)}`;
  const targetBookId = `book_${now}_${Math.random().toString(36).slice(2, 8)}`;
  deletedBookIds.delete(targetBookId);

  const finalTitle = params.bookTitle.trim() || 'Web Romanı';
  const finalAuthor = params.bookAuthor.trim() || 'Web Kaynağı';
  const chosenStyle: TranslationStyleId = params.translationStyle || DEFAULT_TRANSLATION_STYLE;
  const host = normalizeHost(params.targets[0]?.url || params.sourceUrl);

  const chapters: DownloadJobChapterItem[] = params.targets.map((target, idx) => ({
    index: idx,
    bookChapterIndex: idx,
    sourceOrder: typeof target.sourceOrder === 'number' ? target.sourceOrder : idx,
    url: target.url,
    title: target.title || `Bölüm ${idx + 1}`,
    isGeneratedPlaceholder: Boolean(target.isGeneratedPlaceholder),
    status: 'pending',
    attempts: 0
  }));

  const record: DownloadJobRecord = {
    id: jobId,
    mode: 'new',
    isHidden: Boolean(params.isHidden),
    bookId: targetBookId,
    bookTitle: finalTitle,
    bookAuthor: finalAuthor,
    sourceUrl: params.sourceUrl,
    coverDataUrl: params.coverDataUrl,
    host,
    status: 'queued',
    queueReason: null,
    serverJobId: null,
    serverCursor: 0,
    usedRelay: params.initialUsedRelay,
    alsoDownloadEpub: params.alsoDownloadEpub,
    epubDownloaded: false,
    autoTranslate: Boolean(params.autoTranslate),
    autoDownloadTranslatedEpub: Boolean(params.autoDownloadTranslatedEpub),
    translationStyle: chosenStyle,
    termDictionary: [],
    chapters,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null
  };

  recordsById.set(jobId, record);
  dismissedBannerIds.delete(jobId);
  await persistRecord(record);
  scheduleClientQueue();
}

export async function startBackgroundAppendDownload(params: {
  book: Book;
  newLinks: DiscoveredLink[];
  tocLinks?: DiscoveredLink[];
  initialUsedRelay: boolean;
}): Promise<void> {
  if (!params.newLinks.length) {
    throw new Error('Eklenecek eksik veya yeni bölüm bulunamadı.');
  }
  if (hasActiveJobForBook(params.book.id)) {
    throw new Error('Bu kitap için zaten devam eden veya sırada bekleyen bir indirme var.');
  }

  // Clear any stale paused/old jobs for this book so an outdated cursor can never override a fresh TOC scan
  await clearStaleDownloadJobsForBook(params.book.id);

  const orderedLinks = [...params.newLinks].sort((a, b) => {
    const ao = typeof a.sourceOrder === 'number' ? a.sourceOrder : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.sourceOrder === 'number' ? b.sourceOrder : Number.MAX_SAFE_INTEGER;
    return ao - bo;
  });

  const existingMetas = await FenrirDB.getBookChaptersList(params.book.id).catch(() => []);
  const maxExistingIndex = existingMetas.reduce((max, m) => Math.max(max, m.index), -1);
  const startBookIndex = Math.max(params.book.totalChapters || 0, maxExistingIndex + 1);

  const now = Date.now();
  const jobId = `job_${now}_${Math.random().toString(36).slice(2, 6)}`;
  deletedBookIds.delete(params.book.id);

  const tocHints = buildTocOrderHints(params.tocLinks);
  if (tocHints) {
    tocOrderHintsByJobId.set(jobId, tocHints);
  }

  const host = normalizeHost(orderedLinks[0]?.url || params.book.sourceUrl);
  const chapters: DownloadJobChapterItem[] = orderedLinks.map((link, idx) => ({
    index: idx,
    bookChapterIndex:
      typeof link.sourceOrder === 'number' ? link.sourceOrder : startBookIndex + idx,
    sourceOrder: typeof link.sourceOrder === 'number' ? link.sourceOrder : undefined,
    url: link.url,
    title: link.title || `Bölüm ${startBookIndex + idx + 1}`,
    isGeneratedPlaceholder: Boolean(link.isGeneratedPlaceholder),
    status: 'pending',
    attempts: 0
  }));

  const record: DownloadJobRecord = {
    id: jobId,
    mode: 'append',
    isHidden: Boolean(params.book.isHidden),
    bookId: params.book.id,
    bookTitle: params.book.title,
    bookAuthor: params.book.author || 'Web Kaynağı',
    sourceUrl: params.book.sourceUrl || null,
    coverDataUrl: params.book.coverImage || params.book.cover || null,
    host,
    status: 'queued',
    queueReason: null,
    serverJobId: null,
    serverCursor: 0,
    usedRelay: params.initialUsedRelay,
    alsoDownloadEpub: false,
    epubDownloaded: false,
    autoTranslate: false,
    autoDownloadTranslatedEpub: false,
    translationStyle: params.book.translationStyle || DEFAULT_TRANSLATION_STYLE,
    termDictionary: params.book.termDictionary || [],
    chapters,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null
  };

  recordsById.set(jobId, record);
  dismissedBannerIds.delete(jobId);
  await persistRecord(record);
  scheduleClientQueue();
}

export async function resumeInterruptedDownloadJob(jobId: string): Promise<void> {
  const existing =
    recordsById.get(jobId) || (await FenrirDB.getDownloadJob(jobId));
  if (!existing) {
    throw new Error('Devam ettirilecek indirme kaydı bulunamadı.');
  }
  if (existing.status === 'running' || existing.status === 'queued') {
    return;
  }
  if (hasActiveJobForBook(existing.bookId)) {
    throw new Error('Bu kitap için zaten devam eden bir indirme var.');
  }

  const wasCloudflareBlocked = Boolean(existing.blockedByCloudflare);
  let hasPendingOrFetching = false;
  for (const ch of existing.chapters) {
    if (ch.status === 'fetching' || (wasCloudflareBlocked && ch.status === 'failed')) {
      ch.status = 'pending';
      ch.error = undefined;
      hasPendingOrFetching = true;
    } else if (ch.status === 'pending') {
      hasPendingOrFetching = true;
    }
  }
  if (!hasPendingOrFetching) {
    for (const ch of existing.chapters) {
      if (ch.status === 'failed') {
        ch.status = 'pending';
        hasPendingOrFetching = true;
      }
    }
  }
  if (!hasPendingOrFetching) {
    await dismissInterruptedDownloadJob(jobId);
    return;
  }

  deletedBookIds.delete(existing.bookId);
  existing.blockedByCloudflare = false;
  if (!wasCloudflareBlocked && existing.serverJobId) {
    // Keep serverJobId so executeServerBackedJob can probe & re-attach if still actively running
    pendingReattachIds.add(existing.id);
  } else {
    if (existing.serverJobId) {
      void stopServerJobOnServer(existing.serverJobId, existing.bookId, existing.host);
    }
    existing.serverJobId = null;
    existing.serverCursor = 0;
  }
  existing.status = 'queued';
  existing.queueReason = null;
  existing.errorMessage = null;
  existing.finishedAt = null;
  existing.updatedAt = Date.now();
  recordsById.set(existing.id, existing);
  dismissedBannerIds.delete(existing.id);
  await persistRecord(existing);
  scheduleClientQueue();
}

export async function retryBookMissingChapters(bookId: string): Promise<number> {
  if (hasActiveJobForBook(bookId)) {
    throw new Error('Bu kitap için zaten devam eden bir indirme var.');
  }

  const [book, summary] = await Promise.all([
    FenrirDB.getBook(bookId),
    FenrirDB.getBookMissingDownloadSummary(bookId)
  ]);

  if (!book) {
    throw new Error('Kitap bulunamadı.');
  }
  if (summary.retryableChapters.length === 0) {
    throw new Error('Yeniden denenecek eksik bölüm bulunamadı.');
  }

  const now = Date.now();
  const jobId = `job_${now}_${Math.random().toString(36).slice(2, 6)}`;
  deletedBookIds.delete(bookId);

  const host = normalizeHost(summary.retryableChapters[0]?.url || book.sourceUrl);
  const chapters: DownloadJobChapterItem[] = summary.retryableChapters.map((item, idx) => ({
    index: idx,
    bookChapterIndex: item.bookChapterIndex,
    sourceOrder: item.sourceOrder,
    url: item.url,
    title: item.title || `Bölüm ${item.bookChapterIndex + 1}`,
    isGeneratedPlaceholder: item.isGeneratedPlaceholder,
    status: 'pending',
    attempts: 0
  }));

  const record: DownloadJobRecord = {
    id: jobId,
    mode: 'retry',
    isHidden: Boolean(book.isHidden),
    bookId: book.id,
    bookTitle: book.title,
    bookAuthor: book.author || 'Web Kaynağı',
    sourceUrl: book.sourceUrl || null,
    coverDataUrl: book.coverImage || book.cover || null,
    host,
    status: 'queued',
    queueReason: null,
    serverJobId: null,
    serverCursor: 0,
    usedRelay: false,
    alsoDownloadEpub: false,
    epubDownloaded: false,
    autoTranslate: false,
    autoDownloadTranslatedEpub: false,
    translationStyle: book.translationStyle || DEFAULT_TRANSLATION_STYLE,
    termDictionary: book.termDictionary || [],
    chapters,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null
  };

  recordsById.set(jobId, record);
  dismissedBannerIds.delete(jobId);
  await persistRecord(record);
  scheduleClientQueue();
  return chapters.length;
}
