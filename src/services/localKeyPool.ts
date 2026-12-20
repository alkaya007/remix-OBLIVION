import { recordApiTelemetry } from './apiTelemetry';

export const MAX_LOCAL_GEMINI_KEYS = 15;
const LOCAL_KEYS_STORAGE_KEY = 'oblivion_local_gemini_keys_v1';
const RPM_COOLDOWN_DEFAULT_SEC = 65;

export type LocalKeyStatus =
  | 'active'
  | 'cooldown'
  | 'daily_exhausted'
  | 'invalid';

export interface LocalGeminiKeyRecord {
  id: string;
  key: string;
  masked: string;
  addedAt: number;
  cooldownUntil: number;
  dailyResetAt: number;
  invalidReason?: string;
  lastErrorAt?: number;
  recent429Count: number;
  lastUsedAt?: number;
}

export interface LocalGeminiKeyView {
  id: string;
  masked: string;
  status: LocalKeyStatus;
  isPrimary: boolean;
  cooldownRemainingSec: number;
  dailyResetAt: number;
  dailyResetLabel: string;
  invalidReason?: string;
  addedAt: number;
}

export interface LocalKeyPoolSnapshot {
  totalKeys: number;
  readyCount: number;
  cooldownCount: number;
  dailyExhaustedCount: number;
  invalidCount: number;
  nextResetAt: number | null;
  keys: LocalGeminiKeyView[];
}

export interface ServerKeyEvent {
  index: number;
  status: 'active' | 'cooldown' | 'daily_exhausted' | 'invalid';
  retryAfterSec?: number;
  reason?: string;
}

let cachedRecords: LocalGeminiKeyRecord[] | null = null;
let primaryKeyId: string | null = null;
const listeners = new Set<() => void>();
const keyAddedListeners = new Set<(readyCount: number) => void>();

// TRT is fixed UTC+3 year-round -> 11:00 TRT === 08:00:00.000 UTC
export function getNextTrtResetAt(nowMs = Date.now()): number {
  const d = new Date(nowMs);
  const todayResetUtc = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    8,
    0,
    0,
    0
  );
  return nowMs >= todayResetUtc ? todayResetUtc + 24 * 60 * 60 * 1000 : todayResetUtc;
}

export function formatTrtTime(timestampMs: number): string {
  try {
    return new Intl.DateTimeFormat('tr-TR', {
      timeZone: 'Europe/Istanbul',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(timestampMs));
  } catch {
    return '11:00';
  }
}

export function maskGeminiKey(rawKey: string): string {
  const k = rawKey.trim();
  if (k.length <= 10) {
    return `${k.slice(0, 2)}••••${k.slice(-2)}`;
  }
  return `${k.slice(0, 6)}••••••${k.slice(-4)}`;
}

function makeStableKeyId(key: string): string {
  // Deterministic non-cryptographic 64-bit FNV-1a ID (never contains raw key)
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    const ch = key.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i * 31);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `lk_${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

function stripInvisibleCharacters(raw: string): string {
  return raw
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00AD\u00A0]/g, '')
    .replace(/\r\n?/g, '\n');
}

function sanitizeCandidateKey(raw: string): string {
  return stripInvisibleCharacters(raw)
    .trim()
    .replace(/^["'`<\s]+|["'`>,;\s]+$/g, '');
}

const GEMINI_KEY_RE = /^[A-Za-z0-9._-]{25,512}$/;

export function isValidGeminiKeyFormat(candidate: string): boolean {
  const cleaned = sanitizeCandidateKey(candidate);
  if (!cleaned) return false;
  return GEMINI_KEY_RE.test(cleaned);
}

export function parseBulkGeminiKeysInput(
  rawInput: string,
  options?: { allowLegacy?: boolean }
): {
  validKeys: string[];
  invalidEntries: string[];
} {
  void options;
  const cleanedInput = stripInvisibleCharacters(rawInput || '').trim();
  if (!cleanedInput) {
    return { validKeys: [], invalidEntries: [] };
  }

  const validKeys: string[] = [];
  const invalidEntries: string[] = [];
  const seen = new Set<string>();

  const addUnique = (key: string) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    validKeys.push(key);
  };

  // Split by lines, commas, semicolons, whitespace, quotes, brackets, and '='
  const tokens = cleanedInput
    .split(/[\r\n,\s;'"`<>()[\]{}=|]+/)
    .map((t) => sanitizeCandidateKey(t))
    .filter(Boolean);

  for (const token of tokens) {
    if (GEMINI_KEY_RE.test(token)) {
      addUnique(token);
    }
  }

  if (validKeys.length === 0) {
    invalidEntries.push(cleanedInput.slice(0, 32));
  }

  return {
    validKeys,
    invalidEntries
  };
}

function loadRecordsFromStorage(): LocalGeminiKeyRecord[] {
  if (cachedRecords) return cachedRecords;
  try {
    const raw = localStorage.getItem(LOCAL_KEYS_STORAGE_KEY);
    if (!raw) {
      cachedRecords = [];
      return cachedRecords;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      cachedRecords = [];
      return cachedRecords;
    }
    const now = Date.now();
    const cleaned: LocalGeminiKeyRecord[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<LocalGeminiKeyRecord>;
      const key = typeof rec.key === 'string' ? sanitizeCandidateKey(rec.key) : '';
      if (!key || !isValidGeminiKeyFormat(key) || seen.has(key)) continue;
      seen.add(key);

      const dailyResetAt =
        typeof rec.dailyResetAt === 'number' && rec.dailyResetAt > now ? rec.dailyResetAt : 0;
      const cooldownUntil =
        typeof rec.cooldownUntil === 'number' && rec.cooldownUntil > now ? rec.cooldownUntil : 0;

      cleaned.push({
        id: typeof rec.id === 'string' && rec.id ? rec.id : makeStableKeyId(key),
        key,
        masked: maskGeminiKey(key),
        addedAt: typeof rec.addedAt === 'number' ? rec.addedAt : now,
        cooldownUntil,
        dailyResetAt,
        invalidReason: typeof rec.invalidReason === 'string' ? rec.invalidReason : undefined,
        lastErrorAt: typeof rec.lastErrorAt === 'number' ? rec.lastErrorAt : undefined,
        recent429Count: typeof rec.recent429Count === 'number' ? rec.recent429Count : 0,
        lastUsedAt: typeof rec.lastUsedAt === 'number' ? rec.lastUsedAt : undefined
      });
      if (cleaned.length >= MAX_LOCAL_GEMINI_KEYS) break;
    }
    cachedRecords = cleaned;
    return cachedRecords;
  } catch {
    cachedRecords = [];
    return cachedRecords;
  }
}

function persistRecords(records: LocalGeminiKeyRecord[]): void {
  cachedRecords = records;
  try {
    localStorage.setItem(LOCAL_KEYS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota issues
  }
}

function normalizeRecordExpirations(records: LocalGeminiKeyRecord[], now = Date.now()): boolean {
  let changed = false;
  for (const rec of records) {
    if (rec.dailyResetAt > 0 && now >= rec.dailyResetAt) {
      rec.dailyResetAt = 0;
      rec.recent429Count = 0;
      changed = true;
    }
    if (rec.cooldownUntil > 0 && now >= rec.cooldownUntil) {
      rec.cooldownUntil = 0;
      changed = true;
    }
  }
  return changed;
}

function resolveKeyStatus(rec: LocalGeminiKeyRecord, now = Date.now()): LocalKeyStatus {
  if (rec.invalidReason) return 'invalid';
  if (rec.dailyResetAt > now) return 'daily_exhausted';
  if (rec.cooldownUntil > now) return 'cooldown';
  return 'active';
}

function emitPoolChange(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  });
}

function emitKeysBecameReady(readyCount: number): void {
  if (readyCount <= 0) return;
  keyAddedListeners.forEach((fn) => {
    try {
      fn(readyCount);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function subscribeLocalKeyPool(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeLocalKeysReady(listener: (readyCount: number) => void): () => void {
  keyAddedListeners.add(listener);
  return () => {
    keyAddedListeners.delete(listener);
  };
}

export function getLocalKeyPoolSnapshot(): LocalKeyPoolSnapshot {
  const records = loadRecordsFromStorage();
  const now = Date.now();
  if (normalizeRecordExpirations(records, now)) {
    persistRecords(records);
  }

  let readyCount = 0;
  let cooldownCount = 0;
  let dailyExhaustedCount = 0;
  let invalidCount = 0;
  let nextResetAt: number | null = null;

  const readyIds: string[] = [];
  for (const rec of records) {
    const st = resolveKeyStatus(rec, now);
    if (st === 'active') {
      readyCount++;
      readyIds.push(rec.id);
    } else if (st === 'cooldown') {
      cooldownCount++;
      if (nextResetAt === null || rec.cooldownUntil < nextResetAt) {
        nextResetAt = rec.cooldownUntil;
      }
    } else if (st === 'daily_exhausted') {
      dailyExhaustedCount++;
      if (nextResetAt === null || rec.dailyResetAt < nextResetAt) {
        nextResetAt = rec.dailyResetAt;
      }
    } else {
      invalidCount++;
    }
  }

  if (!primaryKeyId || !readyIds.includes(primaryKeyId)) {
    primaryKeyId = readyIds[0] || null;
  }

  const keys: LocalGeminiKeyView[] = records.map((rec) => {
    const status = resolveKeyStatus(rec, now);
    const cooldownRemainingSec =
      status === 'cooldown' ? Math.max(1, Math.ceil((rec.cooldownUntil - now) / 1000)) : 0;
    const resetTarget = rec.dailyResetAt > now ? rec.dailyResetAt : getNextTrtResetAt(now);
    return {
      id: rec.id,
      masked: rec.masked,
      status,
      isPrimary: status === 'active' && rec.id === primaryKeyId,
      cooldownRemainingSec,
      dailyResetAt: rec.dailyResetAt,
      dailyResetLabel: `${formatTrtTime(resetTarget)} TRT`,
      invalidReason: rec.invalidReason,
      addedAt: rec.addedAt
    };
  });

  return {
    totalKeys: records.length,
    readyCount,
    cooldownCount,
    dailyExhaustedCount,
    invalidCount,
    nextResetAt,
    keys
  };
}

export function hasConfiguredLocalKeys(): boolean {
  return loadRecordsFromStorage().length > 0;
}

export function getLocalGeminiRawKeys(): string[] {
  return loadRecordsFromStorage().map((r) => r.key);
}

/**
 * Returns ONLY ready keys (excluding invalid, active cooldown, and daily 429 locked keys until 11:00 TRT),
 * ordered with current primary key first so rotation works smoothly across calls.
 */
export function getReadyLocalKeysForRequest(): string[] {
  const records = loadRecordsFromStorage();
  const now = Date.now();
  if (normalizeRecordExpirations(records, now)) {
    persistRecords(records);
  }

  const ready = records.filter((rec) => resolveKeyStatus(rec, now) === 'active');
  if (ready.length === 0) return [];

  if (primaryKeyId) {
    const primaryIdx = ready.findIndex((r) => r.id === primaryKeyId);
    if (primaryIdx > 0) {
      return [...ready.slice(primaryIdx), ...ready.slice(0, primaryIdx)].map((r) => r.key);
    }
  }

  primaryKeyId = ready[0].id;
  return ready.map((r) => r.key);
}

export function getEarliestCooldownWaitMs(): number | null {
  const records = loadRecordsFromStorage();
  const now = Date.now();
  normalizeRecordExpirations(records, now);
  if (records.some((r) => resolveKeyStatus(r, now) === 'active')) return 0;

  let earliest: number | null = null;
  for (const r of records) {
    if (r.invalidReason) continue;
    if (r.dailyResetAt > now) continue;
    if (r.cooldownUntil > now) {
      const diff = r.cooldownUntil - now;
      if (earliest === null || diff < earliest) earliest = diff;
    }
  }
  return earliest;
}

export interface OrderedLocalKeyEntry {
  id: string;
  key: string;
  keyNumber: number;
  masked: string;
}

export function getTotalConfiguredLocalKeyCount(): number {
  return loadRecordsFromStorage().length;
}

export function getOrderedReadyLocalKeyEntries(): OrderedLocalKeyEntry[] {
  const records = loadRecordsFromStorage();
  const now = Date.now();
  if (normalizeRecordExpirations(records, now)) {
    persistRecords(records);
  }

  const numbered: Array<OrderedLocalKeyEntry & { rec: LocalGeminiKeyRecord }> = [];
  records.forEach((rec, idx) => {
    if (resolveKeyStatus(rec, now) === 'active') {
      numbered.push({
        id: rec.id,
        key: rec.key,
        keyNumber: idx + 1,
        masked: rec.masked,
        rec
      });
    }
  });

  if (numbered.length === 0) return [];

  if (primaryKeyId) {
    const primaryIdx = numbered.findIndex((item) => item.id === primaryKeyId);
    if (primaryIdx > 0) {
      return [...numbered.slice(primaryIdx), ...numbered.slice(0, primaryIdx)].map(
        ({ id, key, keyNumber, masked }) => ({ id, key, keyNumber, masked })
      );
    }
  }

  primaryKeyId = numbered[0].id;
  return numbered.map(({ id, key, keyNumber, masked }) => ({ id, key, keyNumber, masked }));
}

export function markLocalKeyActive(id: string): void {
  const records = loadRecordsFromStorage();
  const rec = records.find((r) => r.id === id);
  if (!rec) return;
  rec.cooldownUntil = 0;
  rec.recent429Count = 0;
  rec.lastUsedAt = Date.now();
  primaryKeyId = rec.id;
  persistRecords(records);
  emitPoolChange();
}

export function markLocalKeyCooldown(id: string, cooldownSec = 60): void {
  const records = loadRecordsFromStorage();
  const rec = records.find((r) => r.id === id);
  if (!rec) return;
  const clamped = Math.max(5, Math.min(300, Math.ceil(cooldownSec)));
  rec.cooldownUntil = Date.now() + clamped * 1000;
  rec.lastErrorAt = Date.now();
  if (primaryKeyId === rec.id) primaryKeyId = null;
  persistRecords(records);
  emitPoolChange();
}

export function markLocalKeyDailyExhausted(id: string): void {
  const records = loadRecordsFromStorage();
  const rec = records.find((r) => r.id === id);
  if (!rec) return;
  const now = Date.now();
  rec.cooldownUntil = 0;
  rec.dailyResetAt = getNextTrtResetAt(now);
  rec.lastErrorAt = now;
  if (primaryKeyId === rec.id) primaryKeyId = null;
  persistRecords(records);
  emitPoolChange();
}

export function markLocalKeyInvalid(id: string, reason = 'Geçersiz veya yetkisiz API anahtarı'): void {
  const records = loadRecordsFromStorage();
  const rec = records.find((r) => r.id === id);
  if (!rec) return;
  rec.invalidReason = reason;
  rec.cooldownUntil = 0;
  rec.dailyResetAt = 0;
  if (primaryKeyId === rec.id) primaryKeyId = null;
  persistRecords(records);
  emitPoolChange();
}

export function addLocalGeminiKeys(
  rawInput: string,
  options?: { allowLegacy?: boolean }
): {
  addedCount: number;
  duplicateCount: number;
  skippedLimitCount: number;
  invalidCount: number;
  totalKeys: number;
} {
  const records = [...loadRecordsFromStorage()];
  const { validKeys, invalidEntries } = parseBulkGeminiKeysInput(rawInput, options);
  const existingKeys = new Set(records.map((r) => r.key));

  let addedCount = 0;
  let duplicateCount = 0;
  let skippedLimitCount = 0;
  const now = Date.now();

  for (const key of validKeys) {
    if (existingKeys.has(key)) {
      duplicateCount++;
      continue;
    }
    if (records.length >= MAX_LOCAL_GEMINI_KEYS) {
      skippedLimitCount++;
      continue;
    }
    existingKeys.add(key);
    records.push({
      id: makeStableKeyId(key),
      key,
      masked: maskGeminiKey(key),
      addedAt: now,
      cooldownUntil: 0,
      dailyResetAt: 0,
      recent429Count: 0
    });
    addedCount++;
  }

  if (addedCount > 0) {
    persistRecords(records);
    const snap = getLocalKeyPoolSnapshot();
    emitPoolChange();
    emitKeysBecameReady(snap.readyCount);
  }

  return {
    addedCount,
    duplicateCount,
    skippedLimitCount,
    invalidCount: invalidEntries.length,
    totalKeys: records.length
  };
}

export function removeLocalGeminiKey(id: string): void {
  const records = loadRecordsFromStorage().filter((r) => r.id !== id);
  if (primaryKeyId === id) {
    primaryKeyId = null;
  }
  persistRecords(records);
  emitPoolChange();
}

export function clearAllLocalGeminiKeys(): void {
  primaryKeyId = null;
  persistRecords([]);
  emitPoolChange();
}

export function resetLocalGeminiKeyStatuses(): number {
  const records = [...loadRecordsFromStorage()];
  for (const rec of records) {
    rec.cooldownUntil = 0;
    rec.dailyResetAt = 0;
    rec.invalidReason = undefined;
    rec.recent429Count = 0;
  }
  persistRecords(records);
  const snap = getLocalKeyPoolSnapshot();
  emitPoolChange();
  emitKeysBecameReady(snap.readyCount);
  return snap.readyCount;
}

export function importLocalGeminiKeysFromBackup(keys: string[]): number {
  if (!Array.isArray(keys) || keys.length === 0) return 0;
  const res = addLocalGeminiKeys(keys.join('\n'), { allowLegacy: true });
  return res.addedCount;
}

export interface GeminiKeyTestResult {
  id: string;
  ok: boolean;
  status: LocalKeyStatus;
  label: string;
  detail?: string;
}

export async function testLocalGeminiKeyConnection(id: string): Promise<GeminiKeyTestResult> {
  const records = loadRecordsFromStorage();
  const rec = records.find((r) => r.id === id);
  if (!rec) {
    return {
      id,
      ok: false,
      status: 'invalid',
      label: 'Geçersiz Anahtar',
      detail: 'Anahtar havuzda bulunamadı.'
    };
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 10_000);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
      rec.key
    )}`;
    const res = await fetch(endpoint, {
      method: 'GET',
      signal: controller.signal
    });
    const elapsedMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
    );

    if (res.ok) {
      try {
        recordApiTelemetry({
          keyRef: rec.id,
          ok: true,
          statusCode: res.status,
          latencyMs: elapsedMs,
          model: 'gemini-check'
        });
      } catch {
        // Passive telemetry must never affect key test
      }
      rec.invalidReason = undefined;
      rec.cooldownUntil = 0;
      rec.dailyResetAt = 0;
      rec.recent429Count = 0;
      persistRecords(records);
      const snap = getLocalKeyPoolSnapshot();
      emitPoolChange();
      emitKeysBecameReady(snap.readyCount);
      return {
        id: rec.id,
        ok: true,
        status: 'active',
        label: 'Aktif'
      };
    }

    let apiErrMessage = '';
    try {
      const errBody = (await res.json()) as { error?: { message?: string } };
      apiErrMessage = errBody?.error?.message || '';
    } catch {
      apiErrMessage = '';
    }

    const now = Date.now();
    if (res.status === 429) {
      try {
        recordApiTelemetry({
          keyRef: rec.id,
          ok: false,
          statusCode: 429,
          latencyMs: elapsedMs,
          errorMessage: apiErrMessage || 'Kota limiti aşıldı (HTTP 429).',
          forceExhausted: true
        });
      } catch {
        // Passive telemetry must never affect key test
      }
      rec.invalidReason = undefined;
      rec.cooldownUntil = 0;
      rec.dailyResetAt = getNextTrtResetAt(now);
      rec.lastErrorAt = now;
      rec.recent429Count = (rec.recent429Count || 0) + 1;
      if (primaryKeyId === rec.id) primaryKeyId = null;
      persistRecords(records);
      emitPoolChange();
      return {
        id: rec.id,
        ok: false,
        status: 'daily_exhausted',
        label: 'Kota Dolu',
        detail: apiErrMessage || 'Kota limiti aşıldı (HTTP 429).'
      };
    }

    const isInvalidAuth = res.status === 400 || res.status === 401 || res.status === 403;
    if (isInvalidAuth) {
      try {
        recordApiTelemetry({
          keyRef: rec.id,
          ok: false,
          statusCode: res.status,
          latencyMs: elapsedMs,
          errorMessage: apiErrMessage || `Geçersiz anahtar (HTTP ${res.status})`
        });
      } catch {
        // Passive telemetry must never affect key test
      }
      rec.invalidReason = 'Geçersiz Anahtar';
      rec.cooldownUntil = 0;
      rec.dailyResetAt = 0;
      if (primaryKeyId === rec.id) primaryKeyId = null;
      persistRecords(records);
      emitPoolChange();
      return {
        id: rec.id,
        ok: false,
        status: 'invalid',
        label: 'Geçersiz Anahtar',
        detail: apiErrMessage || `HTTP ${res.status}`
      };
    }

    try {
      recordApiTelemetry({
        keyRef: rec.id,
        ok: false,
        statusCode: res.status,
        latencyMs: elapsedMs,
        errorMessage: apiErrMessage || `Google API yanıt kodu: ${res.status}`
      });
    } catch {
      // Passive telemetry must never affect key test
    }

    return {
      id: rec.id,
      ok: false,
      status: resolveKeyStatus(rec, now),
      label: `Hata (${res.status})`,
      detail: apiErrMessage || `Google API yanıt kodu: ${res.status}`
    };
  } catch (err) {
    const isTimeout = err instanceof DOMException && err.name === 'AbortError';
    const elapsedMs = Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
    );
    try {
      recordApiTelemetry({
        keyRef: rec.id,
        ok: false,
        statusCode: isTimeout ? 504 : 0,
        latencyMs: elapsedMs,
        errorMessage: isTimeout
          ? 'Google Gemini API yanıt vermedi.'
          : 'Ağ bağlantısı kurulamadı.'
      });
    } catch {
      // Passive telemetry must never affect key test
    }
    return {
      id: rec.id,
      ok: false,
      status: resolveKeyStatus(rec),
      label: isTimeout ? 'Zaman Aşımı' : 'Bağlantı Hatası',
      detail: isTimeout
        ? 'Google Gemini API yanıt vermedi.'
        : 'Ağ bağlantısı kurulamadı.'
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

/**
 * Updates live per-key status based on server response events from X-Oblivion-Key-Events.
 * Maps index back strictly against the exact ordered `sentKeys` list used in that HTTP request.
 */
export function applyServerKeyEvents(sentKeys: string[], events: ServerKeyEvent[]): void {
  if (!sentKeys.length || !Array.isArray(events) || events.length === 0) return;

  const records = loadRecordsFromStorage();
  const byKey = new Map<string, LocalGeminiKeyRecord>();
  for (const r of records) {
    byKey.set(r.key, r);
  }

  const now = Date.now();
  let mutated = false;

  for (const ev of events) {
    if (!ev || typeof ev.index !== 'number') continue;
    const rawKey = sentKeys[ev.index];
    if (!rawKey) continue;
    const rec = byKey.get(rawKey);
    if (!rec) continue;

    mutated = true;
    if (ev.status === 'active') {
      rec.cooldownUntil = 0;
      rec.recent429Count = 0;
      rec.lastUsedAt = now;
      primaryKeyId = rec.id;
      try {
        recordApiTelemetry({ keyRef: rec.id, ok: true, statusCode: 200 });
      } catch {
        // Ignore telemetry error
      }
    } else if (ev.status === 'daily_exhausted') {
      rec.cooldownUntil = 0;
      rec.dailyResetAt = getNextTrtResetAt(now);
      rec.lastErrorAt = now;
      rec.recent429Count = (rec.recent429Count || 0) + 1;
      if (primaryKeyId === rec.id) primaryKeyId = null;
      try {
        recordApiTelemetry({
          keyRef: rec.id,
          ok: false,
          statusCode: 429,
          errorMessage: ev.reason || 'Günlük kota doldu (429)',
          forceExhausted: true
        });
      } catch {
        // Ignore telemetry error
      }
    } else if (ev.status === 'cooldown') {
      const isRepeatedWithinWindow =
        typeof rec.lastErrorAt === 'number' && now - rec.lastErrorAt <= 3 * 60_000;
      rec.recent429Count = isRepeatedWithinWindow ? (rec.recent429Count || 0) + 1 : 1;
      rec.lastErrorAt = now;

      // Second quick 429 on the same key indicates exhausted daily RPD rather than short RPM burst
      const waitSec =
        typeof ev.retryAfterSec === 'number' && ev.retryAfterSec >= 10 && ev.retryAfterSec <= 300
          ? Math.ceil(ev.retryAfterSec)
          : RPM_COOLDOWN_DEFAULT_SEC;
      if (rec.recent429Count >= 2) {
        rec.cooldownUntil = 0;
        rec.dailyResetAt = getNextTrtResetAt(now);
      } else {
        rec.cooldownUntil = now + waitSec * 1000;
      }
      if (primaryKeyId === rec.id) primaryKeyId = null;
      try {
        recordApiTelemetry({
          keyRef: rec.id,
          ok: false,
          statusCode: 429,
          errorMessage: ev.reason || 'Kota soğuması (429)',
          cooldownMs: waitSec * 1000,
          forceExhausted: rec.recent429Count >= 2
        });
      } catch {
        // Ignore telemetry error
      }
    } else if (ev.status === 'invalid') {
      rec.invalidReason = ev.reason || 'Geçersiz veya yetkisiz API anahtarı';
      rec.cooldownUntil = 0;
      rec.dailyResetAt = 0;
      if (primaryKeyId === rec.id) primaryKeyId = null;
      try {
        recordApiTelemetry({
          keyRef: rec.id,
          ok: false,
          statusCode: 401,
          errorMessage: rec.invalidReason
        });
      } catch {
        // Ignore telemetry error
      }
    }
  }

  if (mutated) {
    persistRecords(records);
    emitPoolChange();
  }
}
