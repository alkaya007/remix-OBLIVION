import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AppTheme } from './theme';

export const DYNAMIC_ATMOSPHERE_STORAGE_KEY = 'oblivion_dynamic_cover_atmosphere_v1';

type AtmosphereListener = () => void;
const atmosphereListeners = new Set<AtmosphereListener>();

function normalizeBooleanSetting(raw: string | null | undefined, fallback: boolean): boolean {
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return fallback;
}

export function loadDynamicAtmosphereEnabled(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    return normalizeBooleanSetting(
      window.localStorage.getItem(DYNAMIC_ATMOSPHERE_STORAGE_KEY),
      true
    );
  } catch {
    return true;
  }
}

let currentDynamicAtmosphereEnabled: boolean = loadDynamicAtmosphereEnabled();

export function getDynamicAtmosphereSnapshot(): boolean {
  return currentDynamicAtmosphereEnabled;
}

export function setDynamicAtmosphereEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  currentDynamicAtmosphereEnabled = next;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DYNAMIC_ATMOSPHERE_STORAGE_KEY, next ? '1' : '0');
    }
  } catch {
    // Ignore storage errors
  }
  atmosphereListeners.forEach((listener) => listener());
}

export function resetDynamicAtmosphereSetting(): void {
  currentDynamicAtmosphereEnabled = true;
  atmosphereListeners.forEach((listener) => listener());
}

export function subscribeDynamicAtmosphere(listener: AtmosphereListener): () => void {
  atmosphereListeners.add(listener);
  return () => {
    atmosphereListeners.delete(listener);
  };
}

export function useDynamicAtmosphereEnabled(): boolean {
  return useSyncExternalStore(
    subscribeDynamicAtmosphere,
    getDynamicAtmosphereSnapshot,
    getDynamicAtmosphereSnapshot
  );
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === DYNAMIC_ATMOSPHERE_STORAGE_KEY) {
      const synced = normalizeBooleanSetting(e.newValue, true);
      if (synced !== currentDynamicAtmosphereEnabled) {
        currentDynamicAtmosphereEnabled = synced;
        atmosphereListeners.forEach((listener) => listener());
      }
    }
  });
}

// ============================================================================
// Cover Color Extraction & Theme Harmonization Engine
// ============================================================================

export interface HslColor {
  h: number; // 0..360
  s: number; // 0..1
  l: number; // 0..1
}

export interface RawExtractedHsl {
  primary: HslColor;
  secondary: HslColor;
}

export interface DynamicBookPalette {
  primaryRgb: string;
  secondaryRgb: string;
  vividPrimaryRgb: string;
  vividSecondaryRgb: string;
  accentHex: string;
  secondaryHex: string;
  softTextHex: string;
  sysTextHex: string;
  accentContrastHex: string;
  isFallback: boolean;
}

const MAX_CACHE_ENTRIES = 200;
const EXTRACTION_CANVAS_SIZE = 24;
const IMAGE_LOAD_TIMEOUT_MS = 2000;

const rawPaletteCache = new Map<string, RawExtractedHsl | null>();
const inFlightExtractions = new Map<string, Promise<RawExtractedHsl | null>>();

function getCachedRawPalette(url: string): RawExtractedHsl | null | undefined {
  if (!rawPaletteCache.has(url)) return undefined;
  const value = rawPaletteCache.get(url) ?? null;
  // Refresh LRU recency
  rawPaletteCache.delete(url);
  rawPaletteCache.set(url, value);
  return value;
}

function setCachedRawPalette(url: string, value: RawExtractedHsl | null): void {
  if (rawPaletteCache.has(url)) {
    rawPaletteCache.delete(url);
  } else if (rawPaletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = rawPaletteCache.keys().next().value;
    if (typeof oldestKey === 'string') {
      rawPaletteCache.delete(oldestKey);
    }
  }
  rawPaletteCache.set(url, value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeHue(h: number): number {
  const mod = h % 360;
  return mod < 0 ? mod + 360 : mod;
}

function hueDistance(h1: number, h2: number): number {
  const diff = Math.abs(normalizeHue(h1) - normalizeHue(h2));
  return Math.min(diff, 360 - diff);
}

function rgbToHsl(r255: number, g255: number, b255: number): HslColor {
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return { h: 0, s: 0, l };
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);

  let h = 0;
  if (max === r) {
    h = ((g - b) / delta + (g < b ? 6 : 0)) * 60;
  } else if (max === g) {
    h = ((b - r) / delta + 2) * 60;
  } else {
    h = ((r - g) / delta + 4) * 60;
  }

  return { h: normalizeHue(h), s, l };
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = normalizeHue(hDeg) / 360;
  const sat = clamp(s, 0, 1);
  const lig = clamp(l, 0, 1);

  if (sat === 0) {
    const gray = Math.round(lig * 255);
    return [gray, gray, gray];
  }

  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;

  const hue2rgb = (tInput: number): number => {
    let t = tInput;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  return [
    Math.round(clamp(hue2rgb(h + 1 / 3), 0, 1) * 255),
    Math.round(clamp(hue2rgb(h), 0, 1) * 255),
    Math.round(clamp(hue2rgb(h - 1 / 3), 0, 1) * 255)
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbString(rgb: [number, number, number]): string {
  return `${rgb[0]}, ${rgb[1]}, ${rgb[2]}`;
}

function getRelativeLuminance(rgb: [number, number, number]): number {
  const toLinear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
}

function hashSeedOffset(seed: string | undefined): number {
  if (!seed) return 0;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((Math.abs(hash) % 25) - 12); // -12..+12 deg subtle variation
}

function scheduleIdleWork(fn: () => void): void {
  if (typeof window === 'undefined') {
    fn();
    return;
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(() => fn(), { timeout: 350 });
  } else {
    window.setTimeout(fn, 0);
  }
}

function extractHslFromImageElement(img: HTMLImageElement): RawExtractedHsl | null {
  if (typeof document === 'undefined') return null;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = EXTRACTION_CANVAS_SIZE;
    canvas.height = EXTRACTION_CANVAS_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(img, 0, 0, EXTRACTION_CANVAS_SIZE, EXTRACTION_CANVAS_SIZE);

    let imageData: ImageData;
    try {
      imageData = ctx.getImageData(0, 0, EXTRACTION_CANVAS_SIZE, EXTRACTION_CANVAS_SIZE);
    } catch {
      // Cross-origin tainted canvas: fail silently without logging
      return null;
    }

    const data = imageData.data;

    interface BucketAccum {
      weight: number;
      cosSum: number;
      sinSum: number;
      sSum: number;
      lSum: number;
    }

    const buckets: BucketAccum[] = Array.from({ length: 12 }, () => ({
      weight: 0,
      cosSum: 0,
      sinSum: 0,
      sSum: 0,
      lSum: 0
    }));

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 140) continue;

      const hsl = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      if (hsl.l < 0.11 || hsl.l > 0.90 || hsl.s < 0.14) continue;

      const weight = Math.max(0.01, hsl.s * (1 - Math.abs(hsl.l - 0.5) * 1.15));
      const idx = Math.floor(hsl.h / 30) % 12;
      const rad = (hsl.h * Math.PI) / 180;

      const bucket = buckets[idx];
      bucket.weight += weight;
      bucket.cosSum += Math.cos(rad) * weight;
      bucket.sinSum += Math.sin(rad) * weight;
      bucket.sSum += hsl.s * weight;
      bucket.lSum += hsl.l * weight;
    }

    const candidates = buckets
      .filter((b) => b.weight > 0)
      .map((b) => {
        const avgRad = Math.atan2(b.sinSum, b.cosSum);
        const h = normalizeHue((avgRad * 180) / Math.PI);
        return {
          weight: b.weight,
          hsl: {
            h,
            s: clamp(b.sSum / b.weight, 0, 1),
            l: clamp(b.lSum / b.weight, 0, 1)
          }
        };
      })
      .sort((a, b) => b.weight - a.weight);

    if (candidates.length === 0) return null;

    const primary = candidates[0].hsl;
    const secondaryCandidate = candidates.find(
      (c, idx) => idx > 0 && hueDistance(c.hsl.h, primary.h) >= 28
    );

    const secondary: HslColor = secondaryCandidate
      ? secondaryCandidate.hsl
      : {
          h: normalizeHue(primary.h + 28),
          s: clamp(primary.s * 0.92, 0.24, 0.85),
          l: clamp(primary.l + (primary.l > 0.52 ? -0.07 : 0.07), 0.22, 0.78)
        };

    return { primary, secondary };
  } catch {
    return null;
  }
}

function isLocalOrInlineUrl(url: string): boolean {
  return (
    url.startsWith('blob:') ||
    url.startsWith('data:') ||
    url.startsWith('/')
  );
}

export function extractRawColorsFromUrl(coverUrl: string): Promise<RawExtractedHsl | null> {
  const trimmed = coverUrl.trim();
  if (!trimmed) return Promise.resolve(null);

  const cached = getCachedRawPalette(trimmed);
  if (cached !== undefined) {
    return Promise.resolve(cached);
  }

  const existingPromise = inFlightExtractions.get(trimmed);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = new Promise<RawExtractedHsl | null>((resolve) => {
    if (typeof window === 'undefined' || typeof Image === 'undefined') {
      resolve(null);
      return;
    }

    let settled = false;
    const img = new Image();
    img.decoding = 'async';

    if (!isLocalOrInlineUrl(trimmed)) {
      img.crossOrigin = 'anonymous';
    }

    const finish = (result: RawExtractedHsl | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      img.onload = null;
      img.onerror = null;
      setCachedRawPalette(trimmed, result);
      inFlightExtractions.delete(trimmed);
      resolve(result);
    };

    const timeoutId = window.setTimeout(() => {
      try {
        img.src = '';
      } catch {
        // Ignore
      }
      finish(null);
    }, IMAGE_LOAD_TIMEOUT_MS);

    img.onload = () => {
      if (settled) return;
      scheduleIdleWork(() => {
        if (settled) return;
        const extracted = extractHslFromImageElement(img);
        finish(extracted);
      });
    };

    img.onerror = () => {
      finish(null);
    };

    try {
      img.src = trimmed;
    } catch {
      finish(null);
    }
  });

  inFlightExtractions.set(trimmed, promise);
  return promise;
}

export function buildThemedPalette(
  raw: RawExtractedHsl | null,
  theme: AppTheme,
  fallbackSeed?: string
): DynamicBookPalette {
  const isFallback = raw === null;
  let sourcePrimary: HslColor;
  let sourceSecondary: HslColor;

  if (raw) {
    sourcePrimary = raw.primary;
    sourceSecondary = raw.secondary;
  } else {
    const offset = hashSeedOffset(fallbackSeed);
    switch (theme) {
      case 'cream':
        sourcePrimary = { h: normalizeHue(274 + offset * 0.8), s: 0.48, l: 0.44 };
        sourceSecondary = { h: normalizeHue(30 + offset * 0.6), s: 0.46, l: 0.50 };
        break;
      case 'neon-green':
        sourcePrimary = { h: normalizeHue(154 + offset * 0.7), s: 0.68, l: 0.48 };
        sourceSecondary = { h: normalizeHue(178 + offset * 0.7), s: 0.62, l: 0.46 };
        break;
      case 'oled':
        sourcePrimary = { h: normalizeHue(262 + offset), s: 0.62, l: 0.52 };
        sourceSecondary = { h: normalizeHue(292 + offset), s: 0.58, l: 0.48 };
        break;
      case 'oblivion':
      default:
        sourcePrimary = { h: normalizeHue(264 + offset), s: 0.66, l: 0.54 };
        sourceSecondary = { h: normalizeHue(294 + offset), s: 0.62, l: 0.50 };
        break;
    }
  }

  let haloPrimaryRgb: [number, number, number];
  let haloSecondaryRgb: [number, number, number];
  let vividPrimaryRgbTuple: [number, number, number];
  let vividSecondaryRgbTuple: [number, number, number];
  let accentRgb: [number, number, number];
  let secondaryAccentRgb: [number, number, number];
  let softTextRgb: [number, number, number];
  let sysTextRgb: [number, number, number];

  switch (theme) {
    case 'cream': {
      // Warm pastel halo on parchment with enough vibrancy to stay visible; deep legible ink-tone accent & text
      haloPrimaryRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.44, 0.66),
        clamp(sourcePrimary.l, 0.52, 0.62)
      );
      haloSecondaryRgb = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s, 0.44, 0.64),
        clamp(sourceSecondary.l, 0.54, 0.64)
      );
      // Rich jewel-ink HUD tone so System Boxes stay crisp and vibrant on warm parchment
      vividPrimaryRgbTuple = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.15, 0.62, 0.82),
        clamp(sourcePrimary.l, 0.34, 0.44)
      );
      vividSecondaryRgbTuple = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s * 1.1, 0.58, 0.78),
        clamp(sourceSecondary.l, 0.36, 0.46)
      );
      accentRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.44, 0.68),
        clamp(sourcePrimary.l, 0.34, 0.42)
      );
      secondaryAccentRgb = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s, 0.40, 0.64),
        clamp(sourceSecondary.l, 0.36, 0.44)
      );
      softTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.42, 0.64),
        clamp(sourcePrimary.l, 0.32, 0.40)
      );
      sysTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.12, 0.58, 0.78),
        clamp(sourcePrimary.l, 0.28, 0.36)
      );
      break;
    }
    case 'oled': {
      haloPrimaryRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.58, 0.78),
        clamp(sourcePrimary.l, 0.44, 0.58)
      );
      haloSecondaryRgb = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s, 0.46, 0.72),
        clamp(sourceSecondary.l, 0.42, 0.56)
      );
      vividPrimaryRgbTuple = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.2, 0.72, 0.92),
        clamp(sourcePrimary.l, 0.54, 0.64)
      );
      vividSecondaryRgbTuple = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s * 1.15, 0.66, 0.88),
        clamp(sourceSecondary.l, 0.50, 0.62)
      );
      accentRgb = haloPrimaryRgb;
      secondaryAccentRgb = haloSecondaryRgb;
      softTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.58, 0.76),
        clamp(sourcePrimary.l, 0.78, 0.86)
      );
      sysTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.12, 0.72, 0.90),
        clamp(sourcePrimary.l, 0.82, 0.88)
      );
      break;
    }
    case 'neon-green': {
      haloPrimaryRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.58, 0.78),
        clamp(sourcePrimary.l, 0.44, 0.56)
      );
      haloSecondaryRgb = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s, 0.48, 0.74),
        clamp(sourceSecondary.l, 0.42, 0.54)
      );
      vividPrimaryRgbTuple = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.2, 0.72, 0.92),
        clamp(sourcePrimary.l, 0.54, 0.64)
      );
      vividSecondaryRgbTuple = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s * 1.15, 0.68, 0.88),
        clamp(sourceSecondary.l, 0.50, 0.62)
      );
      accentRgb = haloPrimaryRgb;
      secondaryAccentRgb = haloSecondaryRgb;
      softTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.58, 0.78),
        clamp(sourcePrimary.l, 0.76, 0.84)
      );
      sysTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.12, 0.72, 0.90),
        clamp(sourcePrimary.l, 0.80, 0.88)
      );
      break;
    }
    case 'oblivion':
    default: {
      haloPrimaryRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.58, 0.80),
        clamp(sourcePrimary.l, 0.46, 0.60)
      );
      haloSecondaryRgb = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s, 0.48, 0.76),
        clamp(sourceSecondary.l, 0.44, 0.58)
      );
      vividPrimaryRgbTuple = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.2, 0.72, 0.92),
        clamp(sourcePrimary.l, 0.54, 0.64)
      );
      vividSecondaryRgbTuple = hslToRgb(
        sourceSecondary.h,
        clamp(sourceSecondary.s * 1.15, 0.68, 0.88),
        clamp(sourceSecondary.l, 0.50, 0.62)
      );
      accentRgb = haloPrimaryRgb;
      secondaryAccentRgb = haloSecondaryRgb;
      softTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s, 0.58, 0.80),
        clamp(sourcePrimary.l, 0.76, 0.84)
      );
      sysTextRgb = hslToRgb(
        sourcePrimary.h,
        clamp(sourcePrimary.s * 1.12, 0.72, 0.90),
        clamp(sourcePrimary.l, 0.80, 0.88)
      );
      break;
    }
  }

  const accentContrastHex =
    getRelativeLuminance(accentRgb) > 0.36 ? '#09080E' : '#FFFFFF';

  return {
    primaryRgb: rgbString(haloPrimaryRgb),
    secondaryRgb: rgbString(haloSecondaryRgb),
    vividPrimaryRgb: rgbString(vividPrimaryRgbTuple),
    vividSecondaryRgb: rgbString(vividSecondaryRgbTuple),
    accentHex: rgbToHex(accentRgb[0], accentRgb[1], accentRgb[2]),
    secondaryHex: rgbToHex(
      secondaryAccentRgb[0],
      secondaryAccentRgb[1],
      secondaryAccentRgb[2]
    ),
    softTextHex: rgbToHex(softTextRgb[0], softTextRgb[1], softTextRgb[2]),
    sysTextHex: rgbToHex(sysTextRgb[0], sysTextRgb[1], sysTextRgb[2]),
    accentContrastHex,
    isFallback
  };
}

export interface UseBookCoverPaletteOptions {
  enabled?: boolean;
  seedTitle?: string;
  cacheOnly?: boolean;
}

export function useBookCoverPalette(
  coverUrl: string | null | undefined,
  theme: AppTheme,
  options?: UseBookCoverPaletteOptions
): DynamicBookPalette | null {
  const enabled = options?.enabled ?? true;
  const seedTitle = options?.seedTitle;
  const cacheOnly = options?.cacheOnly ?? false;
  const normalizedUrl = coverUrl ? coverUrl.trim() : '';

  const [asyncResult, setAsyncResult] = useState<{
    url: string;
    raw: RawExtractedHsl | null;
  } | null>(null);

  const cachedRaw = normalizedUrl ? getCachedRawPalette(normalizedUrl) : undefined;

  useEffect(() => {
    if (!enabled || cacheOnly || !normalizedUrl) return;
    if (getCachedRawPalette(normalizedUrl) !== undefined) return;

    let cancelled = false;
    extractRawColorsFromUrl(normalizedUrl).then((raw) => {
      if (cancelled) return;
      setAsyncResult({ url: normalizedUrl, raw });
    });

    return () => {
      cancelled = true;
    };
  }, [cacheOnly, enabled, normalizedUrl]);

  return useMemo(() => {
    if (!enabled) return null;

    if (!normalizedUrl) {
      if (cacheOnly) return null;
      return buildThemedPalette(null, theme, seedTitle);
    }

    if (cachedRaw !== undefined) {
      return buildThemedPalette(cachedRaw, theme, seedTitle);
    }

    if (cacheOnly) {
      return null;
    }

    if (asyncResult && asyncResult.url === normalizedUrl) {
      return buildThemedPalette(asyncResult.raw, theme, seedTitle);
    }

    return null;
  }, [asyncResult, cacheOnly, cachedRaw, enabled, normalizedUrl, seedTitle, theme]);
}
