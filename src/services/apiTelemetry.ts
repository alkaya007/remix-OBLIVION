export type KeyTelemetryStatus = 'idle' | 'ok' | 'cooldown' | 'exhausted' | 'error';

export type KeyTelemetry = {
  keyRef: string;
  date: string;
  requestsToday: number;
  successToday: number;
  errorsToday: number;
  rateLimitHits: number;
  cooldownUntil: number;
  recentLatencies: number[];
  avgLatencyMs: number;
  estimatedTokens: number;
  lastModel: string;
  lastStatus: KeyTelemetryStatus;
  lastErrorText: string;
  updatedAt: number;
};

export interface RecordApiTelemetryInput {
  keyRef: string;
  ok: boolean;
  statusCode?: number;
  latencyMs?: number;
  model?: string;
  chars?: number;
  errorMessage?: string;
  cooldownMs?: number;
  forceExhausted?: boolean;
}

export const API_TELEMETRY_STORAGE_KEY = 'oblivion_api_telemetry_v1';
export const API_TELEMETRY_UPDATED_EVENT = 'oblivion-api-telemetry-updated';
export const DAILY_REFERENCE_REQUEST_LIMIT = 250;

const MAX_RECENT_LATENCIES = 15;
const MAX_ERROR_TEXT_LEN = 80;
const EXHAUSTED_RATE_LIMIT_THRESHOLD = 4;

type TelemetryStoreMap = Record<string, KeyTelemetry>;

export function getLocalDateKey(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Defensive guard ensuring raw API secrets are never written into telemetry storage.
 * Callers should pass safe key IDs (e.g. `lk_...`), and if a raw key string is ever
 * passed accidentally, it is hashed + reduced to a non-reversible masked ref.
 */
function sanitizeKeyRef(rawRef: string): string {
  const trimmed = typeof rawRef === 'string' ? rawRef.trim() : '';
  if (!trimmed) return '';
  if (trimmed.length >= 24 && /^(AIza|AQ\.)/.test(trimmed)) {
    let h = 0x811c9dc5;
    for (let i = 0; i < trimmed.length; i++) {
      h ^= trimmed.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `masked_${(h >>> 0).toString(36)}_${trimmed.slice(-4)}`;
  }
  return trimmed.slice(0, 64);
}

function createEmptyTelemetry(keyRef: string, date: string): KeyTelemetry {
  return {
    keyRef,
    date,
    requestsToday: 0,
    successToday: 0,
    errorsToday: 0,
    rateLimitHits: 0,
    cooldownUntil: 0,
    recentLatencies: [],
    avgLatencyMs: 0,
    estimatedTokens: 0,
    lastModel: '',
    lastStatus: 'idle',
    lastErrorText: '',
    updatedAt: 0
  };
}

function computeAvgLatency(latencies: number[]): number {
  if (latencies.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < latencies.length; i++) {
    sum += latencies[i];
  }
  return Math.round(sum / latencies.length);
}

function sanitizeErrorSummary(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (collapsed.length <= MAX_ERROR_TEXT_LEN) return collapsed;
  return `${collapsed.slice(0, MAX_ERROR_TEXT_LEN - 1).trimEnd()}…`;
}

function normalizeRecordForToday(
  raw: Partial<KeyTelemetry> | null | undefined,
  fallbackKeyRef: string,
  today: string,
  nowMs: number
): KeyTelemetry {
  const keyRef = sanitizeKeyRef(typeof raw?.keyRef === 'string' && raw.keyRef ? raw.keyRef : fallbackKeyRef);
  const rawCooldown =
    typeof raw?.cooldownUntil === 'number' && Number.isFinite(raw.cooldownUntil) && raw.cooldownUntil > nowMs
      ? raw.cooldownUntil
      : 0;

  if (!raw || raw.date !== today) {
    const fresh = createEmptyTelemetry(keyRef, today);
    if (rawCooldown > nowMs) {
      fresh.cooldownUntil = rawCooldown;
      fresh.lastStatus = 'cooldown';
    }
    return fresh;
  }

  const recentLatencies = Array.isArray(raw.recentLatencies)
    ? raw.recentLatencies
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
        .slice(-MAX_RECENT_LATENCIES)
        .map((v) => Math.round(v))
    : [];

  const requestsToday =
    typeof raw.requestsToday === 'number' && Number.isFinite(raw.requestsToday) && raw.requestsToday >= 0
      ? Math.floor(raw.requestsToday)
      : 0;
  const successToday =
    typeof raw.successToday === 'number' && Number.isFinite(raw.successToday) && raw.successToday >= 0
      ? Math.floor(raw.successToday)
      : 0;
  const errorsToday =
    typeof raw.errorsToday === 'number' && Number.isFinite(raw.errorsToday) && raw.errorsToday >= 0
      ? Math.floor(raw.errorsToday)
      : 0;
  const rateLimitHits =
    typeof raw.rateLimitHits === 'number' && Number.isFinite(raw.rateLimitHits) && raw.rateLimitHits >= 0
      ? Math.floor(raw.rateLimitHits)
      : 0;
  const estimatedTokens =
    typeof raw.estimatedTokens === 'number' && Number.isFinite(raw.estimatedTokens) && raw.estimatedTokens >= 0
      ? Math.floor(raw.estimatedTokens)
      : 0;

  let lastStatus: KeyTelemetryStatus =
    raw.lastStatus === 'ok' ||
    raw.lastStatus === 'cooldown' ||
    raw.lastStatus === 'exhausted' ||
    raw.lastStatus === 'error' ||
    raw.lastStatus === 'idle'
      ? raw.lastStatus
      : 'idle';

  if (lastStatus === 'cooldown' && rawCooldown === 0) {
    lastStatus = successToday > 0 ? 'ok' : 'idle';
  }

  return {
    keyRef,
    date: today,
    requestsToday,
    successToday,
    errorsToday,
    rateLimitHits,
    cooldownUntil: rawCooldown,
    recentLatencies,
    avgLatencyMs:
      recentLatencies.length > 0
        ? computeAvgLatency(recentLatencies)
        : typeof raw.avgLatencyMs === 'number' && Number.isFinite(raw.avgLatencyMs) && raw.avgLatencyMs >= 0
        ? Math.round(raw.avgLatencyMs)
        : 0,
    estimatedTokens,
    lastModel: typeof raw.lastModel === 'string' ? raw.lastModel.trim().slice(0, 64) : '',
    lastStatus,
    lastErrorText: sanitizeErrorSummary(raw.lastErrorText),
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
  };
}

function readRawStore(): TelemetryStoreMap {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return {};
  }
  try {
    const raw = localStorage.getItem(API_TELEMETRY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const today = getLocalDateKey();
    const nowMs = Date.now();
    const normalized: TelemetryStoreMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const safeRef = sanitizeKeyRef(k);
      if (!safeRef) continue;
      if (v && typeof v === 'object') {
        normalized[safeRef] = normalizeRecordForToday(
          v as Partial<KeyTelemetry>,
          safeRef,
          today,
          nowMs
        );
      }
    }
    return normalized;
  } catch {
    return {};
  }
}

function writeRawStore(store: TelemetryStoreMap): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return;
  }
  try {
    localStorage.setItem(API_TELEMETRY_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function emitTelemetryUpdated(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(API_TELEMETRY_UPDATED_EVENT));
  } catch {
    // Ignore dispatch errors
  }
}

export function recordApiTelemetry(input: RecordApiTelemetryInput): void {
  try {
    const keyRef = sanitizeKeyRef(input?.keyRef || '');
    if (!keyRef) return;

    const nowMs = Date.now();
    const today = getLocalDateKey(new Date(nowMs));
    const store = readRawStore();
    const current = normalizeRecordForToday(store[keyRef], keyRef, today, nowMs);

    current.requestsToday += 1;

    if (typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs) && input.latencyMs > 0) {
      current.recentLatencies = [...current.recentLatencies, Math.round(input.latencyMs)].slice(
        -MAX_RECENT_LATENCIES
      );
      current.avgLatencyMs = computeAvgLatency(current.recentLatencies);
    }

    if (typeof input.chars === 'number' && Number.isFinite(input.chars) && input.chars > 0) {
      current.estimatedTokens += Math.max(1, Math.round(input.chars / 4));
    }

    if (typeof input.model === 'string') {
      const cleanModel = input.model.trim();
      if (cleanModel && cleanModel !== 'auto') {
        current.lastModel = cleanModel.slice(0, 64);
      }
    }

    if (input.ok) {
      current.successToday += 1;
      current.cooldownUntil = 0;
      current.lastStatus = 'ok';
      current.lastErrorText = '';
    } else {
      current.errorsToday += 1;
      const errMsg = sanitizeErrorSummary(input.errorMessage);
      if (errMsg) {
        current.lastErrorText = errMsg;
      }

      const isRateLimit =
        input.statusCode === 429 ||
        Boolean(input.forceExhausted) ||
        /429|resource_exhausted|quota|kota|rate[\s_-]?limit/i.test(input.errorMessage || '');

      if (isRateLimit) {
        current.rateLimitHits += 1;
        const cooldownMs =
          typeof input.cooldownMs === 'number' && Number.isFinite(input.cooldownMs) && input.cooldownMs > 0
            ? Math.round(input.cooldownMs)
            : 60_000;

        if (input.forceExhausted || current.rateLimitHits >= EXHAUSTED_RATE_LIMIT_THRESHOLD) {
          current.lastStatus = 'exhausted';
          current.cooldownUntil = 0;
        } else {
          current.lastStatus = 'cooldown';
          current.cooldownUntil = nowMs + cooldownMs;
        }
      } else {
        current.lastStatus = 'error';
      }
    }

    current.updatedAt = nowMs;
    store[keyRef] = current;
    writeRawStore(store);
    emitTelemetryUpdated();
  } catch {
    // Passive telemetry must never throw or interrupt translation/API flows
  }
}

export function getAllKeyTelemetry(): Record<string, KeyTelemetry> {
  try {
    return readRawStore();
  } catch {
    return {};
  }
}

export function getKeyTelemetry(keyRef: string): KeyTelemetry | null {
  try {
    const safeRef = sanitizeKeyRef(keyRef);
    if (!safeRef) return null;
    const store = readRawStore();
    return store[safeRef] || null;
  } catch {
    return null;
  }
}

export function clearTelemetryStatuses(): void {
  try {
    const store = readRawStore();
    let mutated = false;
    const nowMs = Date.now();
    for (const rec of Object.values(store)) {
      if (!rec) continue;
      const nextStatus: KeyTelemetryStatus = rec.successToday > 0 ? 'ok' : 'idle';
      if (rec.cooldownUntil !== 0 || rec.lastStatus !== nextStatus) {
        rec.cooldownUntil = 0;
        rec.lastStatus = nextStatus;
        rec.updatedAt = nowMs;
        mutated = true;
      }
    }
    if (mutated) {
      writeRawStore(store);
      emitTelemetryUpdated();
    }
  } catch {
    // Ignore clear errors
  }
}

export function resetDailyTelemetry(): void {
  try {
    writeRawStore({});
    emitTelemetryUpdated();
  } catch {
    // Ignore reset errors
  }
}

export function subscribeApiTelemetry(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = () => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === API_TELEMETRY_STORAGE_KEY || e.key === null) {
      onCustom();
    }
  };
  window.addEventListener(API_TELEMETRY_UPDATED_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(API_TELEMETRY_UPDATED_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}
