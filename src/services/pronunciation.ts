export interface PronunciationRule {
  id: string;
  pattern: string;
  spokenAs: string;
  matchCase: boolean;
  wholeWord: boolean;
  enabled: boolean;
  bookId?: string | null;
}

const RULES_STORAGE_KEY = 'fenrir_pronunciation_rules_v1';
const ROMAN_STORAGE_KEY = 'fenrir_pronunciation_roman_v1';

const ROMAN_VALUES: Record<string, number> = {
  I: 1,
  V: 5,
  X: 10,
  L: 50,
  C: 100,
  D: 500,
  M: 1000
};

function parseRomanNumeral(roman: string): number | null {
  const upper = roman.toUpperCase();
  if (!/^[IVXLCDM]+$/.test(upper)) return null;
  let total = 0;
  for (let i = 0; i < upper.length; i++) {
    const curr = ROMAN_VALUES[upper[i]];
    const next = i + 1 < upper.length ? ROMAN_VALUES[upper[i + 1]] : 0;
    if (curr < next) {
      total -= curr;
    } else {
      total += curr;
    }
  }
  return total > 0 ? total : null;
}

const CONTEXT_ROMAN_PREFIXES =
  '(?:Bölüm|Bolum|Kısım|Kisim|Cilt|Seviye|Sınıf|Sinif|Kat|Evre|Aşama|Asama|Grade|Rank|Tier|Phase|Act|Part|Chapter|Book|Volume|Vol\\.?|Stage)';

const CONTEXTUAL_ROMAN_REGEX = new RegExp(
  `\\b(${CONTEXT_ROMAN_PREFIXES})\\s+(X{0,3}(?:IX|IV|V?I{1,3}|V|X))(?![\\p{L}\\p{N}_])`,
  'giu'
);

interface CompiledPronunciationRule {
  rule: PronunciationRule;
  regex: RegExp;
  safeSpoken: string;
}

let cachedRules: PronunciationRule[] | null = null;
let cachedCompiledRules: CompiledPronunciationRule[] | null = null;
let cachedRomanEnabled: boolean | null = null;
const overrideCompiledCache = new WeakMap<PronunciationRule[], CompiledPronunciationRule[]>();
let storageListenerBound = false;

function invalidatePronunciationRulesCache(): void {
  cachedRules = null;
  cachedCompiledRules = null;
}

function ensureStorageSyncListener(): void {
  if (storageListenerBound || typeof window === 'undefined') return;
  storageListenerBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === RULES_STORAGE_KEY) {
      invalidatePronunciationRulesCache();
    }
    if (event.key === null || event.key === ROMAN_STORAGE_KEY) {
      cachedRomanEnabled = null;
    }
  });
}

export function convertRomanNumeralsForSpeech(text: string): string {
  if (!text) return text;

  // 1. Contextual single-or-multi-char Roman numerals (e.g., "Bölüm IV", "Seviye V", "Rank I", "Kısım X")
  CONTEXTUAL_ROMAN_REGEX.lastIndex = 0;
  let out = text.replace(CONTEXTUAL_ROMAN_REGEX, (full, prefix: string, roman: string) => {
    if (roman !== roman.toUpperCase()) return full;
    const val = parseRomanNumeral(roman);
    return val ? `${prefix} ${val}` : full;
  });

  // 2. Ordinal Roman numerals with dot (e.g., "II.", "IV.", "I.", "XII.")
  out = out.replace(
    /(?<![\p{L}\p{N}_])(X{0,3}(?:IX|IV|V?I{1,3}|V|X))\.(?=\s|$)/gu,
    (full, roman: string) => {
      if (roman !== roman.toUpperCase()) return full;
      const val = parseRomanNumeral(roman);
      return val ? `${val}.` : full;
    }
  );

  // 3. Standalone unambiguous multi-char Roman numerals (2..39, e.g., II, III, IV, VI, VII, VIII, IX, XI..XXXIX)
  out = out.replace(
    /(?<![\p{L}\p{N}_])(X{1,3}(?:IX|IV|V?I{0,3})|IX|IV|VI{1,3}|I{2,3})(?![\p{L}\p{N}_])/gu,
    (full, roman: string) => {
      if (roman.length < 2 || roman !== roman.toUpperCase()) return full;
      const val = parseRomanNumeral(roman);
      return val ? String(val) : full;
    }
  );

  return out;
}

function readPronunciationRulesInternal(): PronunciationRule[] {
  ensureStorageSyncListener();
  if (cachedRules !== null) {
    return cachedRules;
  }
  try {
    const raw = localStorage.getItem(RULES_STORAGE_KEY);
    if (!raw) {
      cachedRules = [];
      return cachedRules;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedRules = [];
      return cachedRules;
    }
    cachedRules = parsed.filter(
      (item): item is PronunciationRule =>
        Boolean(
          item &&
            typeof item.id === 'string' &&
            typeof item.pattern === 'string' &&
            typeof item.spokenAs === 'string'
        )
    );
    return cachedRules;
  } catch {
    cachedRules = [];
    return cachedRules;
  }
}

export function loadPronunciationRules(): PronunciationRule[] {
  return [...readPronunciationRulesInternal()];
}

export function savePronunciationRules(rules: PronunciationRule[]): void {
  try {
    localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(rules));
  } catch {
    // Ignore storage quota errors
  } finally {
    invalidatePronunciationRulesCache();
  }
}

export function loadRomanNumeralsEnabled(): boolean {
  ensureStorageSyncListener();
  if (cachedRomanEnabled !== null) {
    return cachedRomanEnabled;
  }
  try {
    const val = localStorage.getItem(ROMAN_STORAGE_KEY);
    cachedRomanEnabled = val === null ? true : val === 'true';
    return cachedRomanEnabled;
  } catch {
    cachedRomanEnabled = true;
    return true;
  }
}

export function saveRomanNumeralsEnabled(enabled: boolean): void {
  cachedRomanEnabled = Boolean(enabled);
  try {
    localStorage.setItem(ROMAN_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compilePronunciationRules(rules: PronunciationRule[]): CompiledPronunciationRule[] {
  const compiled: CompiledPronunciationRule[] = [];
  for (const rule of rules) {
    if (!rule || !rule.enabled || !rule.pattern || typeof rule.spokenAs !== 'string') continue;
    const escaped = escapeRegExp(rule.pattern);
    const flags = rule.matchCase ? 'gu' : 'giu';
    try {
      const regex = rule.wholeWord
        ? new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, flags)
        : new RegExp(escaped, flags);
      compiled.push({
        rule,
        regex,
        safeSpoken: rule.spokenAs.replace(/\$/g, '$$$$')
      });
    } catch {
      // Ignore malformed rule pattern
    }
  }
  return compiled;
}

function getCompiledRules(overrideRules?: PronunciationRule[]): CompiledPronunciationRule[] {
  if (overrideRules) {
    const existing = overrideCompiledCache.get(overrideRules);
    if (existing) return existing;
    const compiled = compilePronunciationRules(overrideRules);
    overrideCompiledCache.set(overrideRules, compiled);
    return compiled;
  }

  ensureStorageSyncListener();
  if (cachedCompiledRules !== null) {
    return cachedCompiledRules;
  }
  cachedCompiledRules = compilePronunciationRules(readPronunciationRulesInternal());
  return cachedCompiledRules;
}

export function applyPronunciationRules(
  rawText: string,
  bookId?: string | null,
  overrideRules?: PronunciationRule[],
  overrideRomanEnabled?: boolean
): string {
  if (!rawText) return rawText;

  const compiledRules = getCompiledRules(overrideRules);
  const romanEnabled = overrideRomanEnabled ?? loadRomanNumeralsEnabled();

  let result = rawText;

  for (const entry of compiledRules) {
    const { rule, regex, safeSpoken } = entry;
    if (rule.bookId && bookId && rule.bookId !== bookId) continue;
    if (rule.bookId && !bookId) continue;

    regex.lastIndex = 0;
    result = result.replace(regex, safeSpoken);
  }

  if (romanEnabled) {
    result = convertRomanNumeralsForSpeech(result);
  }

  return result;
}

export function hasSpeakableSpeechText(text: string): boolean {
  return Boolean(text && /[\p{L}\p{N}]/u.test(text));
}

export function sanitizeSpeechText(text: string): string {
  if (!text) return '';

  let cleaned = text
    // Strip zero-width / invisible formatting chars
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    // Ensure a pause/space when a sentence-end punctuation touches an opening quote without whitespace
    .replace(/([,.;:!?…])["“”„‟«»‹›「」『』〝〞＂]+(?=[\p{L}\p{N}])/gu, '$1 ')
    // If an uppercase word immediately follows a quote after a word (e.g., dedi"Merhaba"), split with space
    .replace(/(?<=[\p{L}\p{N}])["“”„‟«»‹›「」『』〝〞＂]+(?=[\p{Lu}])/gu, ' ')
    // Remove all quotation marks (double, smart, guillemets, corner quotes)
    .replace(/["“”„‟«»‹›「」『』〝〞＂]+/g, '')
    // Remove doubled single quotes sometimes used as double quotes (''text'')
    .replace(/['‘’]{2,}/g, '')
    // Remove leading/opening single quotes while preserving Turkish intra-word apostrophes (Ahmet'in, 10'da)
    .replace(/(^|[\s(\[{—–\-.,;:!?…])['‘’‚‛＇′]+/gu, '$1')
    // Remove trailing/closing single quotes while preserving intra-word apostrophes
    .replace(/['‘’‚‛＇′]+($|[\s)\]}—–\-.,;:!?…])/gu, '$1')
    // Replace square/angle/curly brackets (common in LitRPG/system boxes) with spaces
    .replace(/[[\]{}<>]+/g, ' ')
    // Replace markdown, bullet, star, pipe, and decorative formatting symbols with spaces
    .replace(/[*_~`#^|\\•●○◆◇■□▲△▼▽★☆✦✧►▸▪▫※§†‡¤]+/g, ' ')
    // Remove scene-break dividers (---, ===, — —)
    .replace(/[-–—=]{3,}/g, ' ')
    // Remove leading dialogue dashes (- Merhaba / — Merhaba) so TTS doesn't say "tire" / "uzun çizgi"
    .replace(/(^|\n)\s*[—–-]+\s+/gu, '$1')
    // Convert spaced em/en dashes between clauses into natural comma pauses
    .replace(/\s+[—–-]+\s+/gu, ', ')
    // Normalize whitespace and clean spaces before punctuation
    .replace(/\s+([,.;:!?…])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!hasSpeakableSpeechText(cleaned)) {
    return '';
  }

  return cleaned;
}

