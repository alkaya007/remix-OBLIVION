import { useSyncExternalStore } from 'react';

export type AppTheme = 'oblivion' | 'oled' | 'cream' | 'neon-green';

export const APP_THEME_STORAGE_KEY = 'oblivion_reader_theme';

const THEME_META_COLORS: Record<AppTheme, string> = {
  oblivion: '#09080E',
  oled: '#000000',
  cream: '#FBF7F0',
  'neon-green': '#070C0A'
};

type ThemeListener = () => void;

const listeners = new Set<ThemeListener>();

function normalizeTheme(raw: string | null | undefined): AppTheme {
  if (raw === 'oled' || raw === 'cream' || raw === 'oblivion' || raw === 'neon-green') {
    return raw;
  }
  return 'oblivion';
}

export function loadAppTheme(): AppTheme {
  try {
    if (typeof window === 'undefined') return 'oblivion';
    return normalizeTheme(window.localStorage.getItem(APP_THEME_STORAGE_KEY));
  } catch {
    return 'oblivion';
  }
}

let currentTheme: AppTheme = loadAppTheme();

export function applyAppThemeToDom(theme: AppTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.classList.toggle('dark', theme !== 'cream');
  root.style.colorScheme = theme === 'cream' ? 'light' : 'dark';

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', THEME_META_COLORS[theme]);
  }
}

export function getAppThemeSnapshot(): AppTheme {
  return currentTheme;
}

export function setAppTheme(nextTheme: AppTheme): void {
  const normalized = normalizeTheme(nextTheme);
  currentTheme = normalized;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(APP_THEME_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage errors
  }
  applyAppThemeToDom(normalized);
  listeners.forEach((listener) => listener());
}

export function subscribeAppTheme(listener: ThemeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppTheme(): [AppTheme, (next: AppTheme) => void] {
  const theme = useSyncExternalStore(
    subscribeAppTheme,
    getAppThemeSnapshot,
    getAppThemeSnapshot
  );
  return [theme, setAppTheme];
}

// Initialize DOM theme immediately on module load to prevent flash
applyAppThemeToDom(currentTheme);

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === APP_THEME_STORAGE_KEY) {
      const synced = normalizeTheme(e.newValue);
      if (synced !== currentTheme) {
        currentTheme = synced;
        applyAppThemeToDom(synced);
        listeners.forEach((listener) => listener());
      }
    }
  });
}
