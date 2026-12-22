import { useSyncExternalStore } from 'react';

export type ReaderMarginPreset = 'narrow' | 'normal' | 'wide';
export type ReaderTextAlign = 'left' | 'justify';

export interface ReaderTypographySettings {
  lineHeight: number;
  paragraphGapRem: number;
  marginPreset: ReaderMarginPreset;
  textAlign: ReaderTextAlign;
}

export const READER_TYPOGRAPHY_STORAGE_KEY = 'oblivion_reader_typography_v1';

export const READER_LINE_HEIGHT_MIN = 1.4;
export const READER_LINE_HEIGHT_MAX = 2.2;
export const READER_LINE_HEIGHT_STEP = 0.1;

export const READER_PARAGRAPH_GAP_MIN = 0.6;
export const READER_PARAGRAPH_GAP_MAX = 2.2;
export const READER_PARAGRAPH_GAP_STEP = 0.2;

export const DEFAULT_READER_TYPOGRAPHY: Readonly<ReaderTypographySettings> = Object.freeze({
  lineHeight: 1.8,
  paragraphGapRem: 1.35,
  marginPreset: 'normal',
  textAlign: 'left'
});

export const READER_MARGIN_PRESET_CLASSES: Record<ReaderMarginPreset, string> = {
  narrow: 'max-w-[820px] px-3.5 sm:px-5',
  normal: 'max-w-[720px] px-5 sm:px-8',
  wide: 'max-w-[620px] px-7 sm:px-12'
};

type TypographyListener = () => void;

const listeners = new Set<TypographyListener>();

function clampAndRound(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return Math.round(clamped * 100) / 100;
}

function normalizeMarginPreset(raw: unknown): ReaderMarginPreset {
  if (raw === 'narrow' || raw === 'normal' || raw === 'wide') {
    return raw;
  }
  return DEFAULT_READER_TYPOGRAPHY.marginPreset;
}

function normalizeTextAlign(raw: unknown): ReaderTextAlign {
  if (raw === 'left' || raw === 'justify') {
    return raw;
  }
  return DEFAULT_READER_TYPOGRAPHY.textAlign;
}

function normalizeTypography(
  raw: Partial<ReaderTypographySettings> | null | undefined
): ReaderTypographySettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_READER_TYPOGRAPHY };
  }
  return {
    lineHeight: clampAndRound(
      raw.lineHeight,
      READER_LINE_HEIGHT_MIN,
      READER_LINE_HEIGHT_MAX,
      DEFAULT_READER_TYPOGRAPHY.lineHeight
    ),
    paragraphGapRem: clampAndRound(
      raw.paragraphGapRem,
      READER_PARAGRAPH_GAP_MIN,
      READER_PARAGRAPH_GAP_MAX,
      DEFAULT_READER_TYPOGRAPHY.paragraphGapRem
    ),
    marginPreset: normalizeMarginPreset(raw.marginPreset),
    textAlign: normalizeTextAlign(raw.textAlign)
  };
}

function areSettingsEqual(a: ReaderTypographySettings, b: ReaderTypographySettings): boolean {
  return (
    a.lineHeight === b.lineHeight &&
    a.paragraphGapRem === b.paragraphGapRem &&
    a.marginPreset === b.marginPreset &&
    a.textAlign === b.textAlign
  );
}

export function isDefaultReaderTypography(settings: ReaderTypographySettings): boolean {
  return areSettingsEqual(settings, DEFAULT_READER_TYPOGRAPHY);
}

export function formatTypographyDecimalTr(value: number): string {
  return value.toFixed(1).replace('.', ',');
}

export function getReaderMarginClasses(preset: ReaderMarginPreset): string {
  return READER_MARGIN_PRESET_CLASSES[preset] ?? READER_MARGIN_PRESET_CLASSES.normal;
}

export function loadReaderTypography(): ReaderTypographySettings {
  try {
    if (typeof window === 'undefined') {
      return { ...DEFAULT_READER_TYPOGRAPHY };
    }
    const raw = window.localStorage.getItem(READER_TYPOGRAPHY_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_READER_TYPOGRAPHY };
    }
    const parsed = JSON.parse(raw) as Partial<ReaderTypographySettings> | null;
    return normalizeTypography(parsed);
  } catch {
    return { ...DEFAULT_READER_TYPOGRAPHY };
  }
}

let currentSettings: ReaderTypographySettings = loadReaderTypography();

export function applyReaderTypographyToDom(settings: ReaderTypographySettings): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--reader-line-height', String(settings.lineHeight));
  root.style.setProperty('--reader-paragraph-gap', `${settings.paragraphGapRem}rem`);
  root.style.setProperty('--reader-text-align', settings.textAlign);
}

export function getReaderTypographySnapshot(): ReaderTypographySettings {
  return currentSettings;
}

function notifyListeners(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Isolate subscriber errors
    }
  });
}

export function updateReaderTypography(
  patch: Partial<ReaderTypographySettings>
): ReaderTypographySettings {
  const next = normalizeTypography({
    ...currentSettings,
    ...patch
  });
  currentSettings = next;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(READER_TYPOGRAPHY_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota or private mode errors
  }
  applyReaderTypographyToDom(next);
  notifyListeners();
  return next;
}

export function resetReaderTypography(): ReaderTypographySettings {
  const next: ReaderTypographySettings = { ...DEFAULT_READER_TYPOGRAPHY };
  currentSettings = next;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(READER_TYPOGRAPHY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage removal errors
  }
  applyReaderTypographyToDom(next);
  notifyListeners();
  return next;
}

export function subscribeReaderTypography(listener: TypographyListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReaderTypography(): ReaderTypographySettings {
  return useSyncExternalStore(
    subscribeReaderTypography,
    getReaderTypographySnapshot,
    getReaderTypographySnapshot
  );
}

// Apply immediately on module load so there is zero layout shift / FOUC
applyReaderTypographyToDom(currentSettings);

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === READER_TYPOGRAPHY_STORAGE_KEY || e.key === null) {
      let synced: ReaderTypographySettings;
      if (!e.newValue) {
        synced = { ...DEFAULT_READER_TYPOGRAPHY };
      } else {
        try {
          synced = normalizeTypography(
            JSON.parse(e.newValue) as Partial<ReaderTypographySettings> | null
          );
        } catch {
          synced = { ...DEFAULT_READER_TYPOGRAPHY };
        }
      }
      if (!areSettingsEqual(synced, currentSettings)) {
        currentSettings = synced;
        applyReaderTypographyToDom(synced);
        notifyListeners();
      }
    }
  });
}
