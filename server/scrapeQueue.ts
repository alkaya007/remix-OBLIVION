import crypto from 'node:crypto';
import { assertSafeExternalUrl, fetchChapterContent, ScraperError } from './scraper.ts';

export interface ServerScrapeTarget {
  index: number;
  url: string;
  title: string;
  isGeneratedPlaceholder?: boolean;
}

export interface ServerScrapeUpdate {
  seq: number;
  index: number;
  status: 'saved' | 'failed';
  title?: string;
  contentHtml?: string;
  sourceUrl?: string;
  error?: string;
}

export type ServerScrapeJobStatus = 'queued' | 'running' | 'completed' | 'stopped' | 'error';

export interface ServerScrapeJob {
  id: string;
  host: string;
  bookId: string | null;
  sourceUrl: string | null;
  sourcePrefix: string | null;
  bookTitle: string;
  status: ServerScrapeJobStatus;
  targets: ServerScrapeTarget[];
  done: number;
  savedCount: number;
  failedCount: number;
  usedRelay: boolean;
  blockedByCloudflare: boolean;
  currentTitle: string;
  nextSeq: number;
  updates: ServerScrapeUpdate[];
  ackedSeq: number;
  aborted: boolean;
  createdAt: number;
  updatedAt: number;
  lastActivityAt: number;
  lastPolledAt: number;
  finishedAt: number | null;
  errorMessage: string | null;
}

const MAX_PARALLEL_DISTINCT_HOSTS = 3;
const MAX_TARGETS_PER_JOB = 4000;
const JOB_TTL_AFTER_FINISH_MS = 2 * 60 * 60_000;
const JOB_TTL_STALE_MS = 6 * 60 * 60_000;
const ZOMBIE_ACTIVITY_TIMEOUT_MS = 90_000;
const ZOMBIE_POLL_TIMEOUT_MS = 60_000;
const WATCHDOG_INTERVAL_MS = 30_000;
const WATCHDOG_STALE_ACTIVITY_MS = 120_000;
const WATCHDOG_STALE_POLL_MS = 180_000;
const CHAPTER_FETCH_TIMEOUT_MS = 25_000;

const jobs = new Map<string, ServerScrapeJob>();
const jobAbortControllers = new Map<string, AbortController>();
const pendingQueue: string[] = [];
const runningByHost = new Map<string, string>(); // host -> jobId

function normalizeHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase() || 'unknown';
  } catch {
    return 'unknown';
  }
}

function extractSourcePrefix(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length >= 2) {
      return `${host}/${segments.slice(0, -1).join('/').toLowerCase()}`;
    }
    if (segments.length === 1) {
      return `${host}/${segments[0].toLowerCase()}`;
    }
    return null;
  } catch {
    return null;
  }
}

function evictJobLock(job: ServerScrapeJob, reason: string): void {
  abortJob(job);
  const now = Date.now();
  if (job.status === 'queued' || job.status === 'running') {
    job.status = 'stopped';
    job.finishedAt = now;
    job.updatedAt = now;
    job.errorMessage = reason;
  }
  jobAbortControllers.delete(job.id);
  const qIdx = pendingQueue.indexOf(job.id);
  if (qIdx >= 0) {
    pendingQueue.splice(qIdx, 1);
  }
  if (runningByHost.get(job.host) === job.id) {
    runningByHost.delete(job.host);
  }
}

function abortJob(job: ServerScrapeJob): void {
  job.aborted = true;
  const controller = jobAbortControllers.get(job.id);
  if (controller && !controller.signal.aborted) {
    controller.abort();
  }
}

function sleep(ms: number, job: ServerScrapeJob): Promise<void> {
  if (job.aborted || ms <= 0) {
    return Promise.resolve();
  }
  const signal = jobAbortControllers.get(job.id)?.signal;
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    };
    const onAbort = () => cleanup();
    const timer = setTimeout(cleanup, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function scheduleQueue(): void {
  // Clean up any stale or aborted host locks so a new job for the same host is never stuck at 0
  for (const [host, activeJobId] of Array.from(runningByHost.entries())) {
    const activeJob = jobs.get(activeJobId);
    if (!activeJob || activeJob.aborted || activeJob.status !== 'running') {
      runningByHost.delete(host);
    }
  }

  for (let i = pendingQueue.length - 1; i >= 0; i--) {
    const queuedJob = jobs.get(pendingQueue[i]);
    if (!queuedJob || queuedJob.aborted || queuedJob.status !== 'queued') {
      pendingQueue.splice(i, 1);
    }
  }

  while (runningByHost.size < MAX_PARALLEL_DISTINCT_HOSTS) {
    let pickedQueueIdx = -1;
    for (let i = 0; i < pendingQueue.length; i++) {
      const candidateId = pendingQueue[i];
      const job = jobs.get(candidateId);
      if (!job || job.aborted || job.status !== 'queued') {
        continue;
      }
      if (!runningByHost.has(job.host)) {
        pickedQueueIdx = i;
        break;
      }
    }

    if (pickedQueueIdx === -1) break;

    const [jobId] = pendingQueue.splice(pickedQueueIdx, 1);
    const job = jobs.get(jobId);
    if (!job || job.aborted) continue;

    const now = Date.now();
    runningByHost.set(job.host, job.id);
    job.status = 'running';
    job.updatedAt = now;
    job.lastActivityAt = now;
    void executeServerJob(job);
  }
}

function withFetchTimeoutAndAbort<T>(
  promise: Promise<T>,
  job: ServerScrapeJob,
  timeoutMs: number
): Promise<T> {
  const signal = jobAbortControllers.get(job.id)?.signal;
  if (job.aborted || signal?.aborted) {
    promise.catch(() => {});
    return Promise.reject(new Error('İndirme durduruldu.'));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('İndirme durduruldu.'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ScraperError('Bölüm indirme isteği zaman aşımına uğradı (25 sn).', 504));
    }, timeoutMs);

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

async function fetchOneTargetWithRetry(
  targetUrl: string,
  job: ServerScrapeJob
): Promise<{
  title: string;
  contentHtml: string;
  usedRelay?: boolean;
}> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (job.aborted) {
      throw new Error('İndirme durduruldu.');
    }
    try {
      const result = await withFetchTimeoutAndAbort(
        fetchChapterContent(targetUrl, { maxRetries: 0 }),
        job,
        CHAPTER_FETCH_TIMEOUT_MS
      );
      if (result.usedRelay && !job.usedRelay) {
        job.usedRelay = true;
      }
      return result;
    } catch (err) {
      if (err instanceof ScraperError && err.isCloudflareBlocked) {
        throw err;
      }
      const status = err instanceof ScraperError ? err.statusCode : 500;
      const shouldRetry =
        attempt < 2 &&
        !job.aborted &&
        (status === 429 || status === 503 || status === 504 || status >= 500 || status === 408);
      if (shouldRetry) {
        await sleep(500, job);
        continue;
      }
      throw err;
    }
  }
  throw new Error('[Bölüm alınamadı]');
}

async function executeServerJob(job: ServerScrapeJob): Promise<void> {
  let cursor = 0;
  let consecutiveCfBlocks = 0;
  const startedAt = Date.now();
  let relayLockPromise: Promise<void> = Promise.resolve();

  const acquireRelayTurn = async (): Promise<() => void> => {
    let release!: () => void;
    const prev = relayLockPromise;
    relayLockPromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    return release;
  };

  const worker = async () => {
    while (!job.aborted) {
      while (!job.aborted && job.updates.length >= 80) {
        await sleep(250, job);
      }
      if (job.aborted) break;

      let releaseRelayLock: (() => void) | null = null;
      if (job.usedRelay) {
        releaseRelayLock = await acquireRelayTurn();
        if (job.aborted) {
          releaseRelayLock();
          break;
        }
        while (!job.aborted && job.updates.length >= 80) {
          await sleep(250, job);
        }
        if (job.aborted) {
          releaseRelayLock();
          break;
        }
      }

      try {
        const idx = cursor++;
        if (idx >= job.targets.length) break;

        if (job.usedRelay && idx > 0) {
          await sleep(3100, job);
          if (job.aborted) break;
        }

        const target = job.targets[idx];
        job.currentTitle = target.title || `Bölüm ${target.index + 1}`;
        job.updatedAt = Date.now();

        try {
          const data = await fetchOneTargetWithRetry(target.url, job);
          if (job.aborted) break;

          consecutiveCfBlocks = 0;
          const resolvedTitle = target.isGeneratedPlaceholder
            ? data.title || target.title || `Bölüm ${target.index + 1}`
            : target.title || data.title || `Bölüm ${target.index + 1}`;

          job.done += 1;
          job.savedCount += 1;
          const savedAt = Date.now();
          job.updatedAt = savedAt;
          job.lastActivityAt = savedAt;
          job.updates.push({
            seq: ++job.nextSeq,
            index: target.index,
            status: 'saved',
            title: resolvedTitle,
            contentHtml: data.contentHtml,
            sourceUrl: target.url
          });
        } catch (err) {
          if (job.aborted) break;
          const isCfBlocked =
            err instanceof ScraperError &&
            (err.isCloudflareBlocked || err.statusCode === 403);
          const safeMsg =
            err instanceof ScraperError
              ? err.message
              : 'Bölüm indirilemedi.';

          job.done += 1;
          job.failedCount += 1;
          const failedAt = Date.now();
          job.updatedAt = failedAt;
          job.lastActivityAt = failedAt;
          job.updates.push({
            seq: ++job.nextSeq,
            index: target.index,
            status: 'failed',
            title: target.title || `Bölüm ${target.index + 1}`,
            contentHtml: '<p>[Bölüm alınamadı]</p>',
            sourceUrl: target.url,
            error: isCfBlocked ? safeMsg : '[Bölüm alınamadı]'
          });

          if (isCfBlocked) {
            consecutiveCfBlocks += 1;
            if (
              job.savedCount === 0 ||
              consecutiveCfBlocks >= 2 ||
              Date.now() - startedAt >= 9000
            ) {
              job.blockedByCloudflare = true;
              job.errorMessage =
                safeMsg ||
                'Cloudflare (403/503) engeli algılandı. İndirme duraklatıldı; Tarayıcı Yer İmi (Bookmarklet) ile devam edebilirsiniz.';
              abortJob(job);
              break;
            }
          } else {
            consecutiveCfBlocks = 0;
          }
        }
      } finally {
        releaseRelayLock?.();
      }
    }
  };

  try {
    // Run 1 worker at a time when polite/relay pacing applies; otherwise 3 concurrent workers
    const workerCount = job.usedRelay ? 1 : Math.min(3, job.targets.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (job.blockedByCloudflare) {
      job.status = 'error';
      job.errorMessage =
        job.errorMessage ||
        'Cloudflare (403/503) engeli algılandı. İndirme duraklatıldı; Tarayıcı Yer İmi (Bookmarklet) ile devam edebilirsiniz.';
    } else if (job.aborted) {
      job.status = 'stopped';
    } else if (job.savedCount === 0 && job.failedCount > 0) {
      job.status = 'error';
      job.errorMessage = 'Seçilen bağlantılardan bölüm içeriği indirilemedi.';
    } else {
      job.status = 'completed';
    }
  } catch {
    job.status = job.aborted && !job.blockedByCloudflare ? 'stopped' : 'error';
    job.errorMessage =
      job.aborted && !job.blockedByCloudflare
        ? 'İndirme durduruldu.'
        : 'Sunucu indirme kuyruğunda beklenmeyen bir hata oluştu.';
  } finally {
    const finishedAt = job.finishedAt ?? Date.now();
    job.finishedAt = finishedAt;
    job.updatedAt = Date.now();
    jobAbortControllers.delete(job.id);
    if (runningByHost.get(job.host) === job.id) {
      runningByHost.delete(job.host);
    }
    scheduleQueue();
  }
}

export async function createServerScrapeJob(params: {
  bookTitle: string;
  bookId?: string | null;
  sourceUrl?: string | null;
  replaceSameBook?: boolean;
  initialUsedRelay?: boolean;
  targets: ServerScrapeTarget[];
}): Promise<ServerScrapeJob> {
  if (!Array.isArray(params.targets) || params.targets.length === 0) {
    throw new ScraperError('İndirilecek bölüm bağlantısı bulunamadı.', 400);
  }
  if (params.targets.length > MAX_TARGETS_PER_JOB) {
    throw new ScraperError(`Tek seferde en fazla ${MAX_TARGETS_PER_JOB} bölüm kuyruğa alınabilir.`, 400);
  }

  const sanitizedTargets: ServerScrapeTarget[] = [];
  const verifiedHosts = new Map<string, boolean>();

  for (let i = 0; i < params.targets.length; i++) {
    const raw = params.targets[i];
    if (!raw || typeof raw.url !== 'string') {
      throw new ScraperError('Geçersiz bölüm bağlantısı.', 400);
    }
    const cleanUrl = raw.url.trim();
    const parsedHost = normalizeHost(cleanUrl);
    if (!verifiedHosts.has(parsedHost)) {
      await assertSafeExternalUrl(cleanUrl);
      verifiedHosts.set(parsedHost, true);
    } else {
      let parsed: URL;
      try {
        parsed = new URL(cleanUrl);
      } catch {
        throw new ScraperError('Geçersiz URL biçimi.', 400);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new ScraperError('Yalnızca http:// ve https:// bağlantıları desteklenir.', 400);
      }
    }

    sanitizedTargets.push({
      index: Number.isInteger(raw.index) && raw.index >= 0 ? raw.index : i,
      url: cleanUrl,
      title:
        typeof raw.title === 'string' && raw.title.trim()
          ? raw.title.trim().slice(0, 220)
          : `Bölüm ${i + 1}`,
      isGeneratedPlaceholder: Boolean(raw.isGeneratedPlaceholder)
    });
  }

  const host = normalizeHost(sanitizedTargets[0].url);
  const now = Date.now();
  const id = `sjob_${crypto.randomUUID().replace(/-/g, '')}`;
  const cleanBookTitle = (params.bookTitle || 'Web Romanı').trim().slice(0, 220);
  const cleanBookId =
    typeof params.bookId === 'string' && params.bookId.trim()
      ? params.bookId.trim().slice(0, 120)
      : null;
  const cleanSourceUrl =
    typeof params.sourceUrl === 'string' && params.sourceUrl.trim()
      ? params.sourceUrl.trim().slice(0, 600)
      : null;
  const sourcePrefix =
    extractSourcePrefix(cleanSourceUrl) || extractSourcePrefix(sanitizedTargets[0].url);
  const incomingUrlSample = new Set(sanitizedTargets.slice(0, 40).map((t) => t.url));

  const isSameBookJob = (existing: ServerScrapeJob): boolean => {
    if (cleanBookId && existing.bookId && cleanBookId === existing.bookId) {
      return true;
    }
    if (cleanSourceUrl && existing.sourceUrl && cleanSourceUrl === existing.sourceUrl) {
      return true;
    }
    if (sourcePrefix && existing.sourcePrefix && sourcePrefix === existing.sourcePrefix) {
      return true;
    }
    if (existing.targets.some((t) => incomingUrlSample.has(t.url))) {
      return true;
    }
    if (
      cleanBookTitle &&
      cleanBookTitle !== 'Web Romanı' &&
      existing.host === host &&
      existing.bookTitle.toLowerCase() === cleanBookTitle.toLowerCase()
    ) {
      return true;
    }
    return false;
  };

  // Zombie-lock eviction: if runningByHost holds a same-book or stale lock, abort & free it immediately
  const activeHostJobId = runningByHost.get(host);
  if (activeHostJobId) {
    const activeJob = jobs.get(activeHostJobId);
    if (!activeJob || activeJob.aborted || activeJob.status !== 'running') {
      runningByHost.delete(host);
    } else {
      const sameBook = isSameBookJob(activeJob);
      const activityStale = now - activeJob.lastActivityAt > ZOMBIE_ACTIVITY_TIMEOUT_MS;
      const pollStale = now - activeJob.lastPolledAt > ZOMBIE_POLL_TIMEOUT_MS;
      if (sameBook || activityStale || pollStale) {
        evictJobLock(
          activeJob,
          sameBook
            ? 'Aynı kitap için yeni indirme başlatıldığı için önceki iş durduruldu.'
            : 'Bayat sunucu kilidi otomatik olarak serbest bırakıldı.'
        );
      }
    }
  }

  // Also evict any duplicate queued jobs for the same book so the fresh job starts right away
  for (let i = pendingQueue.length - 1; i >= 0; i--) {
    const queuedJob = jobs.get(pendingQueue[i]);
    if (!queuedJob) {
      pendingQueue.splice(i, 1);
      continue;
    }
    if (queuedJob.host === host && isSameBookJob(queuedJob)) {
      evictJobLock(
        queuedJob,
        'Aynı kitap için yeni indirme başlatıldığı için önceki kuyruk kaydı kaldırıldı.'
      );
    }
  }

  const job: ServerScrapeJob = {
    id,
    host,
    bookId: cleanBookId,
    sourceUrl: cleanSourceUrl,
    sourcePrefix,
    bookTitle: cleanBookTitle,
    status: 'queued',
    targets: sanitizedTargets,
    done: 0,
    savedCount: 0,
    failedCount: 0,
    usedRelay: Boolean(params.initialUsedRelay),
    blockedByCloudflare: false,
    currentTitle: sanitizedTargets[0].title,
    nextSeq: 0,
    updates: [],
    ackedSeq: 0,
    aborted: false,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastPolledAt: now,
    finishedAt: null,
    errorMessage: null
  };

  jobs.set(id, job);
  jobAbortControllers.set(id, new AbortController());
  pendingQueue.push(id);
  scheduleQueue();

  return job;
}

export function pollServerScrapeJob(
  jobId: string,
  sinceSeq = 0,
  limit = 20
): {
  id: string;
  host: string;
  status: ServerScrapeJobStatus;
  queuePosition: number | null;
  total: number;
  done: number;
  savedCount: number;
  failedCount: number;
  usedRelay: boolean;
  blockedByCloudflare: boolean;
  currentTitle: string;
  latestSeq: number;
  hasMore: boolean;
  updates: ServerScrapeUpdate[];
  errorMessage: string | null;
  lastActivityAt: number;
} | null {
  const job = jobs.get(jobId);
  if (!job) return null;
  job.lastPolledAt = Date.now();

  if (job.status === 'queued') {
    scheduleQueue();
  }

  const safeSince = Number.isFinite(sinceSeq) && sinceSeq >= 0 ? sinceSeq : 0;
  const safeLimit = Math.max(1, Math.min(40, Number.isFinite(limit) ? limit : 20));
  const pending = job.updates.filter((u) => u.seq > safeSince);
  const slice = pending.slice(0, safeLimit);
  const queueIdx = job.status === 'queued' ? pendingQueue.indexOf(job.id) : -1;
  const queuePosition = queueIdx >= 0 ? queueIdx + 1 : null;

  return {
    id: job.id,
    host: job.host,
    status: job.status,
    queuePosition,
    total: job.targets.length,
    done: job.done,
    savedCount: job.savedCount,
    failedCount: job.failedCount,
    usedRelay: job.usedRelay,
    blockedByCloudflare: job.blockedByCloudflare,
    currentTitle: job.currentTitle,
    latestSeq: job.nextSeq,
    hasMore: pending.length > slice.length,
    updates: slice,
    errorMessage: job.errorMessage,
    lastActivityAt: job.lastActivityAt
  };
}

export function acknowledgeServerScrapeJob(jobId: string, upToSeq: number): boolean {
  const job = jobs.get(jobId);
  if (!job) return false;
  job.lastPolledAt = Date.now();
  if (Number.isFinite(upToSeq) && upToSeq > job.ackedSeq) {
    job.ackedSeq = upToSeq;
    job.updates = job.updates.filter((u) => u.seq > job.ackedSeq);
  }
  return true;
}

export function stopServerScrapeJob(jobId: string): boolean {
  const job = jobs.get(jobId);
  if (!job) return false;
  evictJobLock(job, 'İndirme durduruldu.');
  scheduleQueue();
  return true;
}

export function forceClearScrapeQueue(options?: {
  host?: string;
  bookId?: string;
}): number {
  const targetHost =
    typeof options?.host === 'string' && options.host.trim()
      ? options.host.trim().replace(/^www\./i, '').toLowerCase().slice(0, 120)
      : null;
  const targetBookId =
    typeof options?.bookId === 'string' && options.bookId.trim()
      ? options.bookId.trim().slice(0, 120)
      : null;

  let cleared = 0;

  for (const job of jobs.values()) {
    if (job.status !== 'running' && job.status !== 'queued') {
      continue;
    }
    const matchesFilter =
      (!targetHost && !targetBookId) ||
      (targetHost !== null && job.host === targetHost) ||
      (targetBookId !== null && job.bookId !== null && job.bookId === targetBookId);

    if (matchesFilter) {
      evictJobLock(job, 'İndirme kuyruğu sıfırlandı.');
      cleared++;
    }
  }

  for (const [host, jobId] of Array.from(runningByHost.entries())) {
    const matchesHost = !targetHost || host === targetHost;
    const job = jobs.get(jobId);
    if (!job || job.aborted || job.status !== 'running' || (matchesHost && !targetBookId)) {
      if (runningByHost.delete(host) && (!job || (job.status !== 'running' && job.status !== 'queued'))) {
        cleared++;
      }
    }
  }

  scheduleQueue();
  return cleared;
}

// Lightweight 30s watchdog: clears stale running/queued jobs that haven't progressed (120s) or been polled (180s)
setInterval(() => {
  const now = Date.now();
  let freedAny = false;

  for (const job of jobs.values()) {
    if (job.status !== 'running' && job.status !== 'queued') continue;
    const activityExpired = now - job.lastActivityAt > WATCHDOG_STALE_ACTIVITY_MS;
    const pollExpired = now - job.lastPolledAt > WATCHDOG_STALE_POLL_MS;
    if (activityExpired || pollExpired) {
      evictJobLock(job, 'Zaman aşımı nedeniyle bayat indirme işi otomatik olarak kapatıldı.');
      freedAny = true;
    }
  }

  for (const [host, jobId] of Array.from(runningByHost.entries())) {
    const activeJob = jobs.get(jobId);
    if (!activeJob || activeJob.aborted || activeJob.status !== 'running') {
      runningByHost.delete(host);
      freedAny = true;
    }
  }

  if (freedAny) {
    scheduleQueue();
  }
}, WATCHDOG_INTERVAL_MS).unref();

setInterval(() => {
  const now = Date.now();
  let removedAny = false;
  for (const [id, job] of jobs.entries()) {
    const finishedExpired =
      job.finishedAt !== null && now - job.lastPolledAt > JOB_TTL_AFTER_FINISH_MS;
    const staleExpired = now - job.updatedAt > JOB_TTL_STALE_MS;
    if (finishedExpired || staleExpired) {
      abortJob(job);
      jobs.delete(id);
      jobAbortControllers.delete(id);
      if (runningByHost.get(job.host) === id) {
        runningByHost.delete(job.host);
      }
      const qIdx = pendingQueue.indexOf(id);
      if (qIdx >= 0) pendingQueue.splice(qIdx, 1);
      removedAny = true;
    }
  }
  if (removedAny) {
    scheduleQueue();
  }
}, 10 * 60_000).unref();
