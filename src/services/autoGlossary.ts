import { apiFetch } from '../utils/apiAuth';
import { recordApiTelemetry } from './apiTelemetry';
import { getOrderedReadyLocalKeyEntries } from './localKeyPool';

export type GlossaryCategory = 'character' | 'skill' | 'title' | 'place' | 'other';

export interface GlossaryEntry {
  id: string;
  original: string;
  translated: string;
  category: GlossaryCategory;
  locked?: boolean;
  createdAt: number;
}

export interface BookGlossary {
  enabled: boolean;
  autoExtractAfterTranslate: boolean;
  entries: GlossaryEntry[];
}

export interface ExtractedGlossaryCandidate {
  original: string;
  translated: string;
  category: GlossaryCategory;
}

export interface UpsertGlossaryResult {
  added: number;
  updated: number;
  skippedLocked: number;
  glossary: BookGlossary;
}

const STORAGE_KEY = 'oblivion_auto_glossary_v1';
const MAX_TERMS_PER_PROMPT = 40;
const MAX_ENTRIES_PER_BOOK = 600;
const EXTRACT_TEXT_LIMIT = 4000;
const EXTRACT_TIMEOUT_MS = 32_000;

export const GLOSSARY_CATEGORY_LABELS: Record<GlossaryCategory, string> = {
  character: 'Karakter',
  skill: 'Yetenek',
  title: 'Unvan',
  place: 'Mekân',
  other: 'Diğer'
};

const VALID_CATEGORIES = new Set<GlossaryCategory>([
  'character',
  'skill',
  'title',
  'place',
  'other'
]);

type GlossaryListener = (bookId?: string) => void;
const listeners = new Set<GlossaryListener>();

function emitGlossaryChange(bookId?: string): void {
  listeners.forEach((fn) => {
    try {
      fn(bookId);
    } catch {
      // Listener errors must never propagate
    }
  });
}

export function subscribeBookGlossary(listener: GlossaryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function createDefaultBookGlossary(): BookGlossary {
  return {
    enabled: true,
    autoExtractAfterTranslate: false,
    entries: []
  };
}

function createEntryId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback below
  }
  return `gl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function normalizeCategory(raw: unknown): GlossaryCategory {
  if (typeof raw === 'string' && VALID_CATEGORIES.has(raw as GlossaryCategory)) {
    return raw as GlossaryCategory;
  }
  return 'other';
}

function sanitizeTerm(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function readAllStore(): Record<string, BookGlossary> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {};
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, BookGlossary>;
  } catch {
    return {};
  }
}

function writeAllStore(store: Record<string, BookGlossary>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Quota exceeded or private browsing — fail silently so app never crashes
  }
}

function sanitizeBookGlossary(raw: unknown): BookGlossary {
  if (!raw || typeof raw !== 'object') {
    return createDefaultBookGlossary();
  }
  const obj = raw as Partial<BookGlossary>;
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : true;
  const autoExtractAfterTranslate =
    typeof obj.autoExtractAfterTranslate === 'boolean' ? obj.autoExtractAfterTranslate : false;

  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const seen = new Set<string>();
  const entries: GlossaryEntry[] = [];

  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<GlossaryEntry>;
    const original = sanitizeTerm(rec.original, 100);
    const translated = sanitizeTerm(rec.translated, 120);
    if (!original || !translated) continue;
    const key = original.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    entries.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : createEntryId(),
      original,
      translated,
      category: normalizeCategory(rec.category),
      ...(rec.locked ? { locked: true } : {}),
      createdAt:
        typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : Date.now()
    });

    if (entries.length >= MAX_ENTRIES_PER_BOOK) break;
  }

  return { enabled, autoExtractAfterTranslate, entries };
}

export function getBookGlossary(bookId: string): BookGlossary {
  try {
    if (!bookId) return createDefaultBookGlossary();
    const store = readAllStore();
    return sanitizeBookGlossary(store[bookId]);
  } catch {
    return createDefaultBookGlossary();
  }
}

export function saveBookGlossary(bookId: string, data: BookGlossary): void {
  try {
    if (!bookId) return;
    const sanitized = sanitizeBookGlossary(data);
    const store = readAllStore();
    store[bookId] = sanitized;
    writeAllStore(store);
    emitGlossaryChange(bookId);
  } catch {
    // Silent failure for fault isolation
  }
}

export function deleteBookGlossary(bookId: string): void {
  try {
    if (!bookId) return;
    const store = readAllStore();
    if (Object.prototype.hasOwnProperty.call(store, bookId)) {
      delete store[bookId];
      writeAllStore(store);
      emitGlossaryChange(bookId);
    }
  } catch {
    // Silent failure for fault isolation
  }
}

export function upsertGlossaryEntries(
  bookId: string,
  newEntries: Array<
    Pick<GlossaryEntry, 'original' | 'translated' | 'category'> & { locked?: boolean }
  >,
  options?: { overwriteUnlocked?: boolean }
): UpsertGlossaryResult {
  const current = getBookGlossary(bookId);
  if (!bookId || !Array.isArray(newEntries) || newEntries.length === 0) {
    return { added: 0, updated: 0, skippedLocked: 0, glossary: current };
  }

  const overwriteUnlocked = Boolean(options?.overwriteUnlocked);
  const nextEntries = [...current.entries];
  const indexByKey = new Map<string, number>();
  nextEntries.forEach((entry, idx) => {
    indexByKey.set(entry.original.toLowerCase(), idx);
  });

  let added = 0;
  let updated = 0;
  let skippedLocked = 0;
  const now = Date.now();

  for (const incoming of newEntries) {
    const original = sanitizeTerm(incoming?.original, 100);
    const translated = sanitizeTerm(incoming?.translated, 120);
    if (original.length < 1 || translated.length < 1) continue;

    const category = normalizeCategory(incoming?.category);
    const key = original.toLowerCase();
    const existingIdx = indexByKey.get(key);

    if (existingIdx !== undefined) {
      const existing = nextEntries[existingIdx];
      if (existing.locked) {
        skippedLocked += 1;
        continue;
      }
      if (overwriteUnlocked) {
        nextEntries[existingIdx] = {
          ...existing,
          original,
          translated,
          category,
          ...(incoming.locked ? { locked: true } : {})
        };
        updated += 1;
      } else {
        // Keep existing entry untouched by default so prior entries are not churned
        skippedLocked += 1;
      }
      continue;
    }

    if (nextEntries.length >= MAX_ENTRIES_PER_BOOK) break;

    const created: GlossaryEntry = {
      id: createEntryId(),
      original,
      translated,
      category,
      ...(incoming.locked ? { locked: true } : {}),
      createdAt: now + added
    };
    indexByKey.set(key, nextEntries.length);
    nextEntries.push(created);
    added += 1;
  }

  const nextGlossary: BookGlossary = {
    ...current,
    entries: nextEntries
  };

  if (added > 0 || updated > 0) {
    saveBookGlossary(bookId, nextGlossary);
  }

  return { added, updated, skippedLocked, glossary: nextGlossary };
}

export function updateGlossaryEntry(
  bookId: string,
  entryId: string,
  patch: {
    original?: string;
    translated?: string;
    category?: GlossaryCategory;
    locked?: boolean;
  }
): BookGlossary {
  const current = getBookGlossary(bookId);
  if (!bookId || !entryId) return current;

  const nextEntries = current.entries.map((entry) => {
    if (entry.id !== entryId) return entry;
    const nextOriginal =
      patch.original !== undefined ? sanitizeTerm(patch.original, 100) || entry.original : entry.original;
    const nextTranslated =
      patch.translated !== undefined
        ? sanitizeTerm(patch.translated, 120) || entry.translated
        : entry.translated;
    const nextCategory =
      patch.category !== undefined ? normalizeCategory(patch.category) : entry.category;
    const editedText =
      (patch.original !== undefined && nextOriginal !== entry.original) ||
      (patch.translated !== undefined && nextTranslated !== entry.translated);
    const nextLocked =
      typeof patch.locked === 'boolean' ? patch.locked : editedText ? true : entry.locked;

    return {
      ...entry,
      original: nextOriginal,
      translated: nextTranslated,
      category: nextCategory,
      ...(nextLocked ? { locked: true } : {})
    };
  });

  const nextGlossary: BookGlossary = { ...current, entries: nextEntries };
  saveBookGlossary(bookId, nextGlossary);
  return nextGlossary;
}

export function deleteGlossaryEntry(bookId: string, entryId: string): BookGlossary {
  const current = getBookGlossary(bookId);
  if (!bookId || !entryId) return current;
  const nextGlossary: BookGlossary = {
    ...current,
    entries: current.entries.filter((e) => e.id !== entryId)
  };
  saveBookGlossary(bookId, nextGlossary);
  return nextGlossary;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termOccursInSource(lowerSource: string, rawTerm: string): boolean {
  const term = rawTerm.trim().toLowerCase();
  if (!term) return false;
  if (!lowerSource.includes(term)) return false;

  // Guard very short ASCII-only terms against matching inside longer words (e.g. "Qi" inside "Equip")
  if (term.length <= 3 && /^[a-z0-9]+$/i.test(term)) {
    try {
      const re = new RegExp(`(^|[^a-z0-9_])${escapeRegExp(term)}($|[^a-z0-9_])`, 'i');
      return re.test(lowerSource);
    } catch {
      return true;
    }
  }
  return true;
}

/**
 * Builds an isolated prompt rule block containing ONLY glossary entries that
 * actually occur in the given sourceText (case-insensitive, longest phrases first, max 40).
 * Returns "" if glossary is disabled, empty, or no term appears in sourceText.
 */
export function buildGlossaryPromptBlock(bookId: string, sourceText: string): string {
  try {
    if (!bookId || !sourceText) return '';
    const glossary = getBookGlossary(bookId);
    if (!glossary.enabled || glossary.entries.length === 0) return '';

    const lowerSource = sourceText.toLowerCase();
    const matched = glossary.entries.filter((entry) =>
      termOccursInSource(lowerSource, entry.original)
    );

    if (matched.length === 0) return '';

    // Prioritize longer / multi-word phrases first, then locked entries
    matched.sort((a, b) => {
      const wordDiff = b.original.split(/\s+/).length - a.original.split(/\s+/).length;
      if (wordDiff !== 0) return wordDiff;
      const lenDiff = b.original.length - a.original.length;
      if (lenDiff !== 0) return lenDiff;
      return Number(Boolean(b.locked)) - Number(Boolean(a.locked));
    });

    const capped = matched.slice(0, MAX_TERMS_PER_PROMPT);
    const lines = capped.map((entry) => `- ${entry.original} => ${entry.translated}`);
    return (
      'TERİM TUTARLILIĞI KURALLARI (Metinde geçen şu özel isim ve kavramları birebir bu Türkçe karşılıklarla çevir):\n' +
      lines.join('\n')
    );
  } catch {
    return '';
  }
}

function htmlToPlainText(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseCandidatesResilient(raw: unknown): ExtractedGlossaryCandidate[] {
  try {
    let arr: unknown[] | null = null;
    if (Array.isArray(raw)) {
      arr = raw;
    } else if (typeof raw === 'string') {
      const trimmed = raw
        .trim()
        .replace(/^```(?:\w+)?\s*\n?/i, '')
        .replace(/\n?```$/i, '')
        .trim();
      const first = trimmed.indexOf('[');
      const last = trimmed.lastIndexOf(']');
      const jsonStr = first !== -1 && last > first ? trimmed.slice(first, last + 1) : trimmed;
      const parsed: unknown = JSON.parse(jsonStr);
      if (Array.isArray(parsed)) arr = parsed;
    }

    if (!arr) return [];

    const seen = new Set<string>();
    const out: ExtractedGlossaryCandidate[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const original = sanitizeTerm(rec.original, 100);
      const translated = sanitizeTerm(rec.translated, 120);
      if (original.length < 2 || translated.length < 1) continue;
      const key = original.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        original,
        translated,
        category: normalizeCategory(rec.category)
      });
    }
    return out;
  } catch {
    return [];
  }
}

function createCombinedSignal(
  externalSignal?: AbortSignal,
  timeoutMs = EXTRACT_TIMEOUT_MS
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };
}

export interface ExtractGlossaryFromChapterParams {
  originalContent: string;
  translatedContent?: string;
  existingEntries?: GlossaryEntry[];
  signal?: AbortSignal;
  model?: string;
  /** When false (default), all errors return [] silently for zero-risk background operation. */
  throwOnError?: boolean;
}

/**
 * Extracts glossary term candidates from a single chapter via isolated /api/v2/translate/extract-glossary.
 * Uses local Gemini API key pool strictly read-only; falls back to server key if no local keys are configured.
 */
export async function extractGlossaryFromChapter(
  params: ExtractGlossaryFromChapterParams
): Promise<ExtractedGlossaryCandidate[]> {
  const throwOnError = Boolean(params.throwOnError);

  try {
    if (params.signal?.aborted) return [];
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (throwOnError) {
        throw new Error('İnternet bağlantısı yok. Terim taraması için çevrimiçi olmalısınız.');
      }
      return [];
    }

    const plainOriginal = htmlToPlainText(params.originalContent).slice(0, EXTRACT_TEXT_LIMIT);
    const plainTranslated = params.translatedContent
      ? htmlToPlainText(params.translatedContent).slice(0, EXTRACT_TEXT_LIMIT)
      : '';

    if (plainOriginal.length < 40) return [];

    const existingOriginals = (params.existingEntries || [])
      .map((e) => e.original)
      .filter(Boolean)
      .slice(0, 100);

    // Read-only key lookup from local pool (never mutates cooldown/invalid states)
    const readyLocalKeys = getOrderedReadyLocalKeyEntries();
    const candidatesToTry =
      readyLocalKeys.length > 0 ? readyLocalKeys.slice(0, 3) : [null];

    let lastErrorMessage = '';

    for (let i = 0; i < candidatesToTry.length; i++) {
      if (params.signal?.aborted) return [];
      const keyEntry = candidatesToTry[i];
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };
      if (keyEntry?.key) {
        headers['X-Gemini-Api-Keys'] = keyEntry.key;
      }

      const combined = createCombinedSignal(params.signal, EXTRACT_TIMEOUT_MS);
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

      try {
        const res = await apiFetch('/api/v2/translate/extract-glossary', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            originalText: plainOriginal,
            ...(plainTranslated ? { translatedText: plainTranslated } : {}),
            ...(existingOriginals.length > 0 ? { existingOriginals } : {}),
            ...(keyEntry?.key ? { apiKey: keyEntry.key } : {}),
            ...(params.model && params.model !== 'auto' ? { model: params.model } : {})
          }),
          signal: combined.signal
        });

        const payload = (await res.json().catch(() => ({}))) as {
          terms?: unknown;
          usedModel?: string;
          latencyMs?: number;
          error?: string;
          code?: string;
          retryAfterSec?: number;
          isDailyQuota?: boolean;
        };

        const elapsedMs = Math.max(
          1,
          Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0)
        );

        if (!res.ok) {
          lastErrorMessage = payload.error || `Terim çıkarımı başarısız (HTTP ${res.status}).`;
          try {
            if (keyEntry) {
              recordApiTelemetry({
                keyRef: keyEntry.id,
                ok: false,
                statusCode: res.status,
                latencyMs: elapsedMs,
                model: payload.usedModel || params.model || 'gemini-helium',
                chars: plainOriginal.length + plainTranslated.length,
                errorMessage: lastErrorMessage,
                cooldownMs:
                  res.status === 429
                    ? Math.max(60, payload.retryAfterSec || 60) * 1000
                    : undefined,
                forceExhausted: Boolean(res.status === 429 && payload.isDailyQuota)
              });
            }
          } catch {
            // Passive telemetry must never break extraction
          }

          // Try next local key on rate-limit or auth error
          if (
            (res.status === 429 || res.status === 401 || res.status === 403) &&
            i < candidatesToTry.length - 1
          ) {
            continue;
          }

          if (throwOnError) {
            throw new Error(lastErrorMessage);
          }
          return [];
        }

        try {
          if (keyEntry) {
            recordApiTelemetry({
              keyRef: keyEntry.id,
              ok: true,
              statusCode: 200,
              latencyMs:
                typeof payload.latencyMs === 'number' && payload.latencyMs > 0
                  ? payload.latencyMs
                  : elapsedMs,
              model: payload.usedModel || 'gemini-helium',
              chars: plainOriginal.length + plainTranslated.length
            });
          }
        } catch {
          // Passive telemetry must never break extraction
        }

        const existingKeys = new Set(existingOriginals.map((s) => s.toLowerCase()));
        return parseCandidatesResilient(payload.terms).filter(
          (term) => !existingKeys.has(term.original.toLowerCase())
        );
      } catch (err) {
        if (params.signal?.aborted) return [];
        const msg = err instanceof Error ? err.message : 'Terim tarama isteği başarısız oldu.';
        lastErrorMessage = msg;
        if (i < candidatesToTry.length - 1) {
          continue;
        }
        if (throwOnError) {
          throw err instanceof Error ? err : new Error(lastErrorMessage);
        }
        return [];
      } finally {
        combined.cleanup();
      }
    }

    if (throwOnError && lastErrorMessage) {
      throw new Error(lastErrorMessage);
    }
    return [];
  } catch (outerErr) {
    if (throwOnError) {
      throw outerErr;
    }
    return [];
  }
}

export function exportAllBookGlossaries(): Record<string, BookGlossary> {
  const rawStore = readAllStore();
  const clean: Record<string, BookGlossary> = {};
  for (const [bookId, rawGlossary] of Object.entries(rawStore)) {
    if (!bookId || typeof bookId !== 'string') continue;
    const sanitized = sanitizeBookGlossary(rawGlossary);
    if (
      sanitized.entries.length > 0 ||
      sanitized.autoExtractAfterTranslate ||
      sanitized.enabled === false
    ) {
      clean[bookId] = sanitized;
    }
  }
  return clean;
}

export function importAllBookGlossaries(raw: unknown): { restoredBooks: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { restoredBooks: 0 };
  }
  const existingStore = readAllStore();
  let restoredBooks = 0;
  const changedIds: string[] = [];

  for (const [bookId, rawGlossary] of Object.entries(raw as Record<string, unknown>)) {
    if (!bookId || typeof bookId !== 'string') continue;
    const incoming = sanitizeBookGlossary(rawGlossary);
    const current = existingStore[bookId] ? sanitizeBookGlossary(existingStore[bookId]) : null;

    if (!current) {
      existingStore[bookId] = incoming;
      restoredBooks++;
      changedIds.push(bookId);
      continue;
    }

    const byKey = new Map<string, GlossaryEntry>();
    for (const entry of current.entries) {
      byKey.set(entry.original.toLowerCase(), entry);
    }
    let mergedAny = false;
    for (const entry of incoming.entries) {
      const key = entry.original.toLowerCase();
      if (!byKey.has(key) && byKey.size < MAX_ENTRIES_PER_BOOK) {
        byKey.set(key, entry);
        mergedAny = true;
      }
    }

    if (mergedAny) {
      existingStore[bookId] = {
        enabled: current.enabled,
        autoExtractAfterTranslate: current.autoExtractAfterTranslate,
        entries: Array.from(byKey.values())
      };
      restoredBooks++;
      changedIds.push(bookId);
    }
  }

  if (changedIds.length > 0) {
    writeAllStore(existingStore);
    for (const id of changedIds) {
      emitGlossaryChange(id);
    }
  }

  return { restoredBooks };
}

