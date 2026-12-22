import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlignJustify,
  AlignLeft,
  Bell,
  CheckCircle2,
  Database,
  DatabaseBackup,
  HardDrive,
  Headphones,
  KeyRound,
  Languages,
  Loader2,
  Minus,
  Moon,
  Palette,
  Play,
  Plus,
  Radar,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Type,
  Volume2,
  X,
  Zap
} from 'lucide-react';
import {
  clearTelemetryStatuses,
  DAILY_REFERENCE_REQUEST_LIMIT,
  getAllKeyTelemetry,
  resetDailyTelemetry,
  subscribeApiTelemetry,
  type KeyTelemetry
} from '../services/apiTelemetry';
import type { TranslationJob } from '../services/translationEngine';
import * as FenrirDB from '../services/db';
import {
  addLocalGeminiKeys,
  clearAllLocalGeminiKeys,
  getLocalKeyPoolSnapshot,
  MAX_LOCAL_GEMINI_KEYS,
  removeLocalGeminiKey,
  resetLocalGeminiKeyStatuses,
  subscribeLocalKeyPool,
  testLocalGeminiKeyConnection,
  type GeminiKeyTestResult,
  type LocalKeyPoolSnapshot
} from '../services/localKeyPool';
import {
  loadRecapIntroEnabled,
  loadRecapSettingEnabled,
  saveRecapIntroEnabled,
  saveRecapSettingEnabled
} from '../services/recapService';
import { getGlobalTtsSnapshot, GlobalTts, subscribeGlobalTts } from '../services/globalTts';
import { FenrirTTS } from '../services/tts';
import {
  getDownloadNotificationPermission,
  isDownloadNotificationsEnabled,
  isDownloadNotificationSupported,
  requestDownloadNotificationsEnable,
  setDownloadNotificationsEnabled
} from '../services/downloadNotifications';
import {
  loadAutoRadarOnStartupEnabled,
  saveAutoRadarOnStartupEnabled
} from '../services/updateRadar';
import { apiFetch, buildApiHeaders } from '../utils/apiAuth';
import { triggerJsonDownload } from '../utils/chapterEditorUtils';
import { exportQuickProgressBackupBlob, isNativeGzipSupported } from '../services/libraryBackup';
import {
  formatTypographyDecimalTr,
  isDefaultReaderTypography,
  READER_LINE_HEIGHT_MAX,
  READER_LINE_HEIGHT_MIN,
  READER_LINE_HEIGHT_STEP,
  READER_PARAGRAPH_GAP_MAX,
  READER_PARAGRAPH_GAP_MIN,
  READER_PARAGRAPH_GAP_STEP,
  resetReaderTypography,
  updateReaderTypography,
  useReaderTypography,
  type ReaderMarginPreset
} from '../utils/readerTypography';
import {
  setDynamicAtmosphereEnabled,
  useDynamicAtmosphereEnabled
} from '../utils/bookPalette';
import { useAppTheme, type AppTheme } from '../utils/theme';
import { PWAInstallButton } from './PWAInstallButton';
import type { StorageOverview } from '../types';

const FONT_FAMILY_KEY = 'fenrir_reader_font_family';

function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function formatTelemetryLatency(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1).replace('.', ',')} sn`;
}

function formatCompactTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 1000) return `${Math.round(tokens)}`;
  if (tokens < 1_000_000) {
    const k = tokens / 1000;
    return `${k >= 10 ? Math.round(k) : k.toFixed(1).replace('.', ',')}K`;
  }
  return `${(tokens / 1_000_000).toFixed(1).replace('.', ',')}M`;
}

interface PoolKeyStatusItem {
  id: string;
  label: string;
  status: 'active' | 'standby' | 'rate_limited';
  cooldownRemainingSec: number;
}

interface PoolSnapshot {
  totalKeys: number;
  availableKeys: number;
  activeKeyId: string | null;
  keys: PoolKeyStatusItem[];
}

type SettingsTab = 'general' | 'api';

interface SettingsModalProps {
  open: boolean;
  fontSize: number;
  recapServerAvailable: boolean;
  translationJob?: TranslationJob | null;
  onResumeTranslation?: (bookId: string) => void;
  onOpenBackup?: () => void;
  onShowToast?: (message: string, isError?: boolean) => void;
  onChangeFontSize: (delta: number) => void;
  onRecapSettingChange: (enabled: boolean) => void;
  onRecapIntroSettingChange?: (enabled: boolean) => void;
  onClose: () => void;
}

function safeReadBool(getter: () => boolean, fallback: boolean): boolean {
  try {
    const val = getter();
    return typeof val === 'boolean' ? val : fallback;
  } catch {
    return fallback;
  }
}

function normalizeLocalKeyPoolSnapshot(
  raw: Partial<LocalKeyPoolSnapshot> | null | undefined
): LocalKeyPoolSnapshot {
  const keys = Array.isArray(raw?.keys)
    ? raw.keys.filter(
        (entry): entry is LocalKeyPoolSnapshot['keys'][number] =>
          Boolean(entry && typeof entry === 'object')
      )
    : [];
  return {
    totalKeys:
      typeof raw?.totalKeys === 'number' && Number.isFinite(raw.totalKeys)
        ? raw.totalKeys
        : keys.length,
    readyCount:
      typeof raw?.readyCount === 'number' && Number.isFinite(raw.readyCount)
        ? raw.readyCount
        : 0,
    cooldownCount:
      typeof raw?.cooldownCount === 'number' && Number.isFinite(raw.cooldownCount)
        ? raw.cooldownCount
        : 0,
    dailyExhaustedCount:
      typeof raw?.dailyExhaustedCount === 'number' && Number.isFinite(raw.dailyExhaustedCount)
        ? raw.dailyExhaustedCount
        : 0,
    invalidCount:
      typeof raw?.invalidCount === 'number' && Number.isFinite(raw.invalidCount)
        ? raw.invalidCount
        : 0,
    nextResetAt:
      typeof raw?.nextResetAt === 'number' && Number.isFinite(raw.nextResetAt)
        ? raw.nextResetAt
        : null,
    keys
  };
}

function safeGetLocalKeyPoolSnapshot(): LocalKeyPoolSnapshot {
  try {
    return normalizeLocalKeyPoolSnapshot(getLocalKeyPoolSnapshot());
  } catch {
    return normalizeLocalKeyPoolSnapshot(null);
  }
}

function normalizeServerPoolSnapshot(raw: unknown): PoolSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<PoolSnapshot>;
  const keys = Array.isArray(obj.keys)
    ? obj.keys.filter((k): k is PoolKeyStatusItem => Boolean(k && typeof k === 'object'))
    : [];
  return {
    totalKeys:
      typeof obj.totalKeys === 'number' && Number.isFinite(obj.totalKeys)
        ? obj.totalKeys
        : keys.length,
    availableKeys:
      typeof obj.availableKeys === 'number' && Number.isFinite(obj.availableKeys)
        ? obj.availableKeys
        : 0,
    activeKeyId: typeof obj.activeKeyId === 'string' ? obj.activeKeyId : null,
    keys
  };
}

function normalizeStorageOverview(raw: StorageOverview | null | undefined): StorageOverview | null {
  if (!raw || typeof raw !== 'object') return null;
  const perBook = Array.isArray(raw.perBook)
    ? raw.perBook.filter((item) => Boolean(item && typeof item === 'object' && item.bookId))
    : [];
  return {
    supported: Boolean(raw.supported),
    persisted: typeof raw.persisted === 'boolean' ? raw.persisted : null,
    usageBytes:
      typeof raw.usageBytes === 'number' && Number.isFinite(raw.usageBytes)
        ? raw.usageBytes
        : null,
    quotaBytes:
      typeof raw.quotaBytes === 'number' && Number.isFinite(raw.quotaBytes)
        ? raw.quotaBytes
        : null,
    appCalculatedBytes:
      typeof raw.appCalculatedBytes === 'number' && Number.isFinite(raw.appCalculatedBytes)
        ? raw.appCalculatedBytes
        : 0,
    perBook
  };
}

export function SettingsModal({
  open,
  fontSize,
  recapServerAvailable,
  translationJob = null,
  onResumeTranslation,
  onOpenBackup,
  onShowToast,
  onChangeFontSize,
  onRecapSettingChange,
  onRecapIntroSettingChange,
  onClose
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [readerTheme, setAppTheme] = useAppTheme();
  const dynamicAtmosphereEnabled = useDynamicAtmosphereEnabled();
  const typography = useReaderTypography();
  const isTypographyDefault = isDefaultReaderTypography(typography);
  const pagerViewportRef = useRef<HTMLDivElement>(null);
  const pagerTrackRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<SettingsTab>(activeTab);
  activeTabRef.current = activeTab;

  const [useSerif, setUseSerif] = useState<boolean>(() => {
    try {
      return localStorage.getItem(FONT_FAMILY_KEY) !== 'sans';
    } catch {
      return true;
    }
  });

  const [recapEnabled, setRecapEnabled] = useState<boolean>(() =>
    safeReadBool(() => loadRecapSettingEnabled(), true)
  );
  const [recapIntroEnabled, setRecapIntroEnabled] = useState<boolean>(() =>
    safeReadBool(() => loadRecapIntroEnabled(), true)
  );
  const [autoRadarOnStartup, setAutoRadarOnStartup] = useState<boolean>(() =>
    safeReadBool(() => loadAutoRadarOnStartupEnabled(), true)
  );
  const [headphoneProtect, setHeadphoneProtect] = useState<boolean>(() =>
    safeReadBool(() => FenrirTTS.getHeadphoneProtectEnabled(), true)
  );
  const [volumeNormalize, setVolumeNormalize] = useState<boolean>(() =>
    safeReadBool(() => FenrirTTS.getVolumeNormalizeEnabled(), true)
  );
  const [chapterEndChime, setChapterEndChime] = useState<boolean>(() =>
    safeReadBool(() => Boolean(getGlobalTtsSnapshot()?.chapterEndChimeEnabled ?? true), true)
  );
  const [downloadNotifsEnabled, setDownloadNotifsEnabled] = useState<boolean>(() =>
    safeReadBool(() => isDownloadNotificationsEnabled(), false)
  );
  const [downloadNotifHint, setDownloadNotifHint] = useState<string | null>(null);
  const [poolSnapshot, setPoolSnapshot] = useState<PoolSnapshot | null>(null);
  const [resettingPool, setResettingPool] = useState(false);
  const [storageOverview, setStorageOverview] = useState<StorageOverview | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [requestingPersist, setRequestingPersist] = useState(false);

  // Local Gemini API Key Management State
  const [localKeyPool, setLocalKeyPool] = useState<LocalKeyPoolSnapshot>(() =>
    safeGetLocalKeyPoolSnapshot()
  );
  const [keysInput, setKeysInput] = useState('');
  const [keyFeedback, setKeyFeedback] = useState<{
    message: string;
    isError: boolean;
  } | null>(null);
  const [confirmClearKeys, setConfirmClearKeys] = useState(false);
  const [testingKeyIds, setTestingKeyIds] = useState<Record<string, boolean>>({});
  const [testingAllKeys, setTestingAllKeys] = useState(false);
  const [keyTestResults, setKeyTestResults] = useState<Record<string, GeminiKeyTestResult>>({});
  const [telemetryMap, setTelemetryMap] = useState<Record<string, KeyTelemetry>>(() =>
    getAllKeyTelemetry()
  );
  const [telemetryNowMs, setTelemetryNowMs] = useState<number>(() => Date.now());
  const [offlineSwStatus, setOfflineSwStatus] = useState<string>('Çevrimdışı Mod: Bekleniyor');
  const [hasWaitingSwUpdate, setHasWaitingSwUpdate] = useState<boolean>(false);
  const [applyingSwUpdate, setApplyingSwUpdate] = useState<boolean>(false);
  const [refreshingApp, setRefreshingApp] = useState<boolean>(false);
  const [exportingQuickBackup, setExportingQuickBackup] = useState<boolean>(false);
  const [quickBackupNotice, setQuickBackupNotice] = useState<string | null>(null);

  const fetchPoolStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/pool/status', {
        headers: buildApiHeaders()
      });
      if (!res.ok) return;
      const raw = (await res.json()) as unknown;
      setPoolSnapshot(normalizeServerPoolSnapshot(raw));
    } catch {
      // Ignore network errors
    }
  }, []);

  const fetchStorageOverview = useCallback(async () => {
    setLoadingStorage(true);
    try {
      const overview = await FenrirDB.getStorageOverview();
      setStorageOverview(normalizeStorageOverview(overview));
    } catch {
      // Ignore storage inspection error
    } finally {
      setLoadingStorage(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    try {
      setUseSerif(localStorage.getItem(FONT_FAMILY_KEY) !== 'sans');
    } catch {
      setUseSerif(true);
    }
    setRecapEnabled(safeReadBool(() => loadRecapSettingEnabled(), true));
    setRecapIntroEnabled(safeReadBool(() => loadRecapIntroEnabled(), true));
    setAutoRadarOnStartup(safeReadBool(() => loadAutoRadarOnStartupEnabled(), true));
    setHeadphoneProtect(safeReadBool(() => FenrirTTS.getHeadphoneProtectEnabled(), true));
    setVolumeNormalize(safeReadBool(() => FenrirTTS.getVolumeNormalizeEnabled(), true));
    setChapterEndChime(
      safeReadBool(() => Boolean(getGlobalTtsSnapshot()?.chapterEndChimeEnabled ?? true), true)
    );
    setDownloadNotifsEnabled(safeReadBool(() => isDownloadNotificationsEnabled(), false));
    setDownloadNotifHint(null);
    setLocalKeyPool(safeGetLocalKeyPoolSnapshot());
    setTelemetryMap(getAllKeyTelemetry());
    setTelemetryNowMs(Date.now());
    setKeyFeedback(null);
    setConfirmClearKeys(false);
    void fetchPoolStatus();
    void fetchStorageOverview();

    const unsubPool = subscribeLocalKeyPool(() => {
      setLocalKeyPool(safeGetLocalKeyPoolSnapshot());
    });
    const unsubTelemetry = subscribeApiTelemetry(() => {
      setTelemetryMap(getAllKeyTelemetry());
      setTelemetryNowMs(Date.now());
    });

    let swCheckCancelled = false;
    const inspectOfflineSwStatus = async () => {
      try {
        if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
          if (!swCheckCancelled) {
            setOfflineSwStatus('Çevrimdışı Mod: Hata: Tarayıcı desteklemiyor');
          }
          return;
        }
        const regError = (
          window as unknown as { __oblivionSwRegisterError?: string | null }
        ).__oblivionSwRegisterError;
        if (regError) {
          if (!swCheckCancelled) {
            setOfflineSwStatus(`Çevrimdışı Mod: Hata: ${regError.slice(0, 48)}`);
          }
          return;
        }

        const reg =
          (await navigator.serviceWorker.getRegistration('/')) ||
          (await navigator.serviceWorker.getRegistration());
        const isActive = Boolean(reg?.active || navigator.serviceWorker.controller);
        const waitingWorker = reg?.waiting || null;

        let hasCachedIndex = false;
        let hasCachedBundles = false;
        let cachedFileCount = 0;
        if ('caches' in window) {
          const hasV6 = await caches.has('oblivion-app-shell-v6');
          if (hasV6) {
            const cache = await caches.open('oblivion-app-shell-v6');
            const cachedRequests = await cache.keys();
            cachedFileCount = cachedRequests.length;
            const matched =
              (await cache.match('/index.html', { ignoreSearch: true, ignoreVary: true })) ||
              (await cache.match('/', { ignoreSearch: true, ignoreVary: true }));
            hasCachedIndex = Boolean(matched);
            const hasJs = cachedRequests.some((r) => /\.m?js(?:\?|$)/i.test(r.url));
            const hasCss = cachedRequests.some((r) => /\.css(?:\?|$)/i.test(r.url));
            hasCachedBundles = import.meta.env.DEV ? true : hasJs && hasCss;
          }
        }

        if (swCheckCancelled) return;
        setHasWaitingSwUpdate(Boolean(waitingWorker));
        if (isActive && hasCachedIndex && hasCachedBundles) {
          setOfflineSwStatus(
            waitingWorker
              ? `Çevrimdışı Mod: Hazır (SW v6 · ${cachedFileCount} dosya · yeni sürüm hazır)`
              : `Çevrimdışı Mod: Hazır (SW v6 · ${cachedFileCount} dosya)`
          );
        } else if (waitingWorker) {
          setOfflineSwStatus('Çevrimdışı Mod: Yeni sürüm güncellemeye hazır');
        } else if (reg?.installing) {
          setOfflineSwStatus('Çevrimdışı Mod: Bekleniyor (SW v6 kuruluyor)');
        } else if (!isActive) {
          setOfflineSwStatus('Çevrimdışı Mod: Bekleniyor (SW etkin değil)');
        } else if (hasCachedIndex && !hasCachedBundles) {
          setOfflineSwStatus(
            `Çevrimdışı Mod: Bekleniyor (paketler eksik · ${cachedFileCount} dosya)`
          );
        } else {
          setOfflineSwStatus('Çevrimdışı Mod: Bekleniyor (önbellek hazırlanıyor)');
        }
      } catch (err: unknown) {
        if (!swCheckCancelled) {
          const msg = err instanceof Error && err.message ? err.message.slice(0, 48) : 'Kontrol başarısız';
          setOfflineSwStatus(`Çevrimdışı Mod: Hata: ${msg}`);
        }
      }
    };

    void inspectOfflineSwStatus();
    const onControllerChange = () => {
      void inspectOfflineSwStatus();
    };
    let trackedReg: ServiceWorkerRegistration | null = null;
    const onUpdateFound = () => {
      const installing = trackedReg?.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' || installing.state === 'activated') {
          void inspectOfflineSwStatus();
        }
      });
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      void navigator.serviceWorker
        .getRegistration('/')
        .then((reg) => {
          if (swCheckCancelled || !reg) return;
          trackedReg = reg;
          reg.addEventListener('updatefound', onUpdateFound);
        })
        .catch(() => {});
    }

    return () => {
      swCheckCancelled = true;
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
      if (trackedReg) {
        trackedReg.removeEventListener('updatefound', onUpdateFound);
      }
      unsubPool();
      unsubTelemetry();
    };
  }, [fetchPoolStatus, fetchStorageOverview, open]);

  const handleApplySwUpdate = useCallback(async () => {
    if (applyingSwUpdate || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    setApplyingSwUpdate(true);
    try {
      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ||
        (await navigator.serviceWorker.getRegistration());
      const waiting = reg?.waiting;
      if (!waiting) {
        setHasWaitingSwUpdate(false);
        setApplyingSwUpdate(false);
        return;
      }

      let reloaded = false;
      const triggerSingleReload = () => {
        if (reloaded) return;
        reloaded = true;
        window.location.reload();
      };

      navigator.serviceWorker.addEventListener('controllerchange', triggerSingleReload, {
        once: true
      });
      waiting.postMessage({ type: 'SKIP_WAITING' });
      window.setTimeout(triggerSingleReload, 1500);
    } catch {
      setApplyingSwUpdate(false);
    }
  }, [applyingSwUpdate]);

  const handleManualAppRefresh = useCallback(async () => {
    if (refreshingApp || applyingSwUpdate) return;
    setRefreshingApp(true);

    let reloaded = false;
    const triggerSingleReload = () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    };

    try {
      const isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
      if (isOnline && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const reg =
          (await navigator.serviceWorker.getRegistration('/')) ||
          (await navigator.serviceWorker.getRegistration());

        if (reg?.waiting) {
          navigator.serviceWorker.addEventListener('controllerchange', triggerSingleReload, {
            once: true
          });
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          window.setTimeout(triggerSingleReload, 1200);
          return;
        }

        if (reg) {
          await Promise.race([
            reg.update().catch(() => {}),
            new Promise<void>((resolve) => window.setTimeout(resolve, 1500))
          ]);
          if (reg.waiting) {
            navigator.serviceWorker.addEventListener('controllerchange', triggerSingleReload, {
              once: true
            });
            reg.waiting.postMessage({ type: 'SKIP_WAITING' });
            window.setTimeout(triggerSingleReload, 1200);
            return;
          }
        }
      }
    } catch {
      // Offline or restricted SW context: safely reload from cached app shell without touching stored data
    }

    triggerSingleReload();
  }, [applyingSwUpdate, refreshingApp]);

  const handleQuickProgressBackup = useCallback(async () => {
    if (exportingQuickBackup) return;
    setExportingQuickBackup(true);
    setQuickBackupNotice(null);
    try {
      const result = await exportQuickProgressBackupBlob();
      triggerJsonDownload(result.blob, result.filename);
      const kb = Math.max(1, Math.round(result.blob.size / 1024));
      const msg = `Hızlı ilerleme yedeği indirildi (${result.bookCount} kitap · ${kb} KB).`;
      setQuickBackupNotice(msg);
      onShowToast?.(msg);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Hızlı ilerleme yedeği oluşturulamadı.';
      setQuickBackupNotice(msg);
      onShowToast?.(msg, true);
    } finally {
      setExportingQuickBackup(false);
    }
  }, [exportingQuickBackup, onShowToast]);

  // Keep GlobalTts chime toggle synced without violating Rules of Hooks
  useEffect(() => {
    return subscribeGlobalTts(() => {
      setChapterEndChime(
        safeReadBool(() => Boolean(getGlobalTtsSnapshot()?.chapterEndChimeEnabled ?? true), true)
      );
    });
  }, []);

  const hasTelemetryCooldown = Object.values(telemetryMap).some(
    (item) => item && item.cooldownUntil > telemetryNowMs
  );

  // Live 1s countdown ticker while any key is in temporary RPM cooldown (pool or telemetry)
  useEffect(() => {
    if (!open || activeTab !== 'api' || ((localKeyPool?.cooldownCount ?? 0) === 0 && !hasTelemetryCooldown)) {
      return;
    }
    const timer = window.setInterval(() => {
      setLocalKeyPool(safeGetLocalKeyPoolSnapshot());
      setTelemetryMap(getAllKeyTelemetry());
      setTelemetryNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeTab, hasTelemetryCooldown, localKeyPool?.cooldownCount, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  // Smooth horizontal slide sync when switching between Genel Ayarlar and API Yönetimi
  useEffect(() => {
    if (!open) return;
    const track = pagerTrackRef.current;
    if (!track) return;
    const reduced =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    track.style.transition = reduced
      ? 'none'
      : 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';
    track.style.transform =
      activeTab === 'general' ? 'translate3d(0%, 0, 0)' : 'translate3d(-50%, 0, 0)';
  }, [activeTab, open]);

  // Interactive finger-tracking horizontal pager inside SettingsModal with strict vertical scroll protection
  useEffect(() => {
    if (!open) return;
    const viewport = pagerViewportRef.current;
    const track = pagerTrackRef.current;
    if (!viewport || !track) return;

    const SLIDE_TRANSITION = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';
    const DIRECTION_LOCK_PX = 12;

    let mode: 'idle' | 'undecided' | 'horizontal' | 'vertical' = 'idle';
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lockOffsetX = 0;
    let lastDeltaX = 0;
    let viewportW = 0;
    let startIndex = 0;

    const isReducedMotion = () =>
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    const resetVisualToTab = (tab: SettingsTab) => {
      track.style.transition = isReducedMotion() ? 'none' : SLIDE_TRANSITION;
      track.style.transform =
        tab === 'general' ? 'translate3d(0%, 0, 0)' : 'translate3d(-50%, 0, 0)';
    };

    const isInsideHorizontalScrollable = (target: HTMLElement | null): boolean => {
      let node: HTMLElement | null = target;
      while (node && node !== viewport && node !== document.body) {
        if (node.scrollWidth > node.clientWidth + 4) {
          const style = window.getComputedStyle(node);
          if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
            return true;
          }
        }
        node = node.parentElement;
      }
      return false;
    };

    const onTouchStart = (e: TouchEvent) => {
      mode = 'idle';
      if (e.touches.length !== 1) return;

      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;

      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="slider"], [data-swipe-ignore="true"]'
        )
      ) {
        return;
      }

      if (isInsideHorizontalScrollable(target)) return;

      const rect = viewport.getBoundingClientRect();
      viewportW = rect.width;
      if (viewportW <= 0) return;

      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      lockOffsetX = 0;
      lastDeltaX = 0;
      startIndex = activeTabRef.current === 'general' ? 0 : 1;
      mode = 'undecided';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'vertical') return;
      if (e.touches.length !== 1) {
        if (mode === 'horizontal') resetVisualToTab(activeTabRef.current);
        mode = 'idle';
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (mode === 'undecided') {
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX < DIRECTION_LOCK_PX && absY < DIRECTION_LOCK_PX) {
          return;
        }

        if (absY >= absX) {
          mode = 'vertical';
          return;
        }

        const draggingTowardAdjacent =
          (startIndex === 0 && dx < 0) || (startIndex === 1 && dx > 0);
        if (!draggingTowardAdjacent) {
          mode = 'vertical';
          return;
        }

        mode = 'horizontal';
        lockOffsetX = dx;
        track.style.transition = 'none';
      }

      if (mode === 'horizontal') {
        if (e.cancelable) {
          e.preventDefault();
        }
        const dragDx = dx - lockOffsetX;
        lastDeltaX = dragDx;
        const basePx = startIndex === 0 ? 0 : -viewportW;
        const clampedPx = Math.max(-viewportW, Math.min(0, basePx + dragDx));
        track.style.transform = `translate3d(${clampedPx}px, 0, 0)`;
      }
    };

    const finishDrag = (cancelled: boolean) => {
      if (mode !== 'horizontal') {
        mode = 'idle';
        return;
      }
      mode = 'idle';

      const elapsedMs = Math.max(1, Date.now() - startTime);
      const distanceThreshold = Math.min(70, Math.round(viewportW * 0.2));
      const isQuickFlick = Math.abs(lastDeltaX) >= 36 && elapsedMs < 260;

      let nextTab: SettingsTab = startIndex === 0 ? 'general' : 'api';
      if (!cancelled) {
        if (
          startIndex === 0 &&
          (lastDeltaX <= -distanceThreshold || (lastDeltaX < 0 && isQuickFlick))
        ) {
          nextTab = 'api';
        } else if (
          startIndex === 1 &&
          (lastDeltaX >= distanceThreshold || (lastDeltaX > 0 && isQuickFlick))
        ) {
          nextTab = 'general';
        }
      }

      resetVisualToTab(nextTab);
      if (nextTab !== activeTabRef.current) {
        setActiveTab(nextTab);
      }
    };

    const onTouchEnd = () => finishDrag(false);
    const onTouchCancel = () => finishDrag(true);

    viewport.addEventListener('touchstart', onTouchStart, { passive: true });
    viewport.addEventListener('touchmove', onTouchMove, { passive: false });
    viewport.addEventListener('touchend', onTouchEnd, { passive: true });
    viewport.addEventListener('touchcancel', onTouchCancel, { passive: true });

    return () => {
      viewport.removeEventListener('touchstart', onTouchStart);
      viewport.removeEventListener('touchmove', onTouchMove);
      viewport.removeEventListener('touchend', onTouchEnd);
      viewport.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [open]);

  if (!open) return null;

  const safeFontSize = typeof fontSize === 'number' && Number.isFinite(fontSize) ? fontSize : 18;
  const safeRecapServerAvailable = Boolean(recapServerAvailable);
  const safeTranslationJob =
    translationJob && typeof translationJob === 'object' ? translationJob : null;
  const safeLocalPool = normalizeLocalKeyPoolSnapshot(localKeyPool);
  const safeLocalKeys = Array.isArray(safeLocalPool.keys) ? safeLocalPool.keys : [];
  const safeServerPool = normalizeServerPoolSnapshot(poolSnapshot);
  const safeServerPoolKeys = Array.isArray(safeServerPool?.keys) ? safeServerPool.keys : [];
  const safeStorage = normalizeStorageOverview(storageOverview);
  const safePerBook = Array.isArray(safeStorage?.perBook) ? safeStorage.perBook : [];
  const downloadNotifsSupported = safeReadBool(() => isDownloadNotificationSupported(), false);
  const downloadNotifDenied = (() => {
    try {
      return getDownloadNotificationPermission() === 'denied';
    } catch {
      return false;
    }
  })();

  const handleSelectTheme = (next: AppTheme) => {
    setAppTheme(next);
  };

  const handleSelectFontFamily = (serif: boolean) => {
    setUseSerif(serif);
    try {
      localStorage.setItem(FONT_FAMILY_KEY, serif ? 'serif' : 'sans');
    } catch {
      // Ignore
    }
  };

  const handleToggleRecap = () => {
    const next = !recapEnabled;
    setRecapEnabled(next);
    saveRecapSettingEnabled(next);
    onRecapSettingChange?.(next);
  };

  const handleToggleRecapIntro = () => {
    const next = !recapIntroEnabled;
    setRecapIntroEnabled(next);
    saveRecapIntroEnabled(next);
    onRecapIntroSettingChange?.(next);
  };

  const handleToggleAutoRadarOnStartup = () => {
    const next = !autoRadarOnStartup;
    setAutoRadarOnStartup(next);
    saveAutoRadarOnStartupEnabled(next);
  };

  const handleToggleHeadphoneProtect = () => {
    const next = FenrirTTS.setHeadphoneProtectEnabled(!headphoneProtect);
    setHeadphoneProtect(next);
  };

  const handleToggleVolumeNormalize = () => {
    const next = FenrirTTS.setVolumeNormalizeEnabled(!volumeNormalize);
    setVolumeNormalize(next);
  };

  const handleToggleChapterEndChime = () => {
    const next = GlobalTts.toggleChapterEndChime();
    setChapterEndChime(next);
  };

  const handleToggleDownloadNotifs = async () => {
    setDownloadNotifHint(null);
    if (downloadNotifsEnabled) {
      setDownloadNotificationsEnabled(false);
      setDownloadNotifsEnabled(false);
      return;
    }
    const res = await requestDownloadNotificationsEnable();
    setDownloadNotifsEnabled(res.enabled);
    if (!res.enabled) {
      setDownloadNotifHint(
        res.permission === 'denied'
          ? 'Bildirim izni tarayıcı ayarlarından engellenmiş.'
          : res.permission === 'unsupported'
          ? 'Bu tarayıcı bildirim panelini desteklemiyor.'
          : 'Bildirim izni verilmedi.'
      );
    }
  };

  const handleResetPoolLimits = async () => {
    setResettingPool(true);
    try {
      const res = await apiFetch('/api/pool/reset', { method: 'POST' });
      if (res.ok) {
        const raw = (await res.json()) as unknown;
        setPoolSnapshot(normalizeServerPoolSnapshot(raw));
      }
    } catch {
      // Ignore
    } finally {
      setResettingPool(false);
    }
  };

  const handleAddLocalKeys = () => {
    const trimmed = keysInput.trim();
    if (!trimmed) {
      setKeyFeedback({
        message: 'Lütfen en az bir Gemini API anahtarı yapıştırın.',
        isError: true
      });
      return;
    }

    const res = addLocalGeminiKeys(trimmed);
    setLocalKeyPool(safeGetLocalKeyPoolSnapshot());
    setConfirmClearKeys(false);

    if (res.addedCount > 0) {
      setKeysInput('');
      const notes: string[] = [`${res.addedCount} yeni anahtar eklendi`];
      if (res.duplicateCount > 0) notes.push(`${res.duplicateCount} mükerrer anahtar filtrelendi`);
      if (res.skippedLimitCount > 0) {
        notes.push(`${res.skippedLimitCount} anahtar 15 sınırından dolayı alınmadı`);
      }
      setKeyFeedback({ message: notes.join(' · '), isError: false });
    } else if (res.skippedLimitCount > 0) {
      setKeyFeedback({
        message: `En fazla ${MAX_LOCAL_GEMINI_KEYS} yerel API anahtarı kaydedilebilir.`,
        isError: true
      });
    } else if (res.duplicateCount > 0) {
      setKeyFeedback({
        message: 'Girilen anahtarların tamamı zaten havuzda kayıtlı (0 yeni anahtar eklendi).',
        isError: false
      });
    } else {
      setKeyFeedback({
        message:
          'Geçerli bir Gemini API anahtarı bulunamadı (en az 25 karakter, AIza... veya AQ... formatında olmalıdır).',
        isError: true
      });
    }
  };

  const handleTestSingleKey = async (keyId: string) => {
    setTestingKeyIds((prev) => ({ ...prev, [keyId]: true }));
    try {
      const result = await testLocalGeminiKeyConnection(keyId);
      setKeyTestResults((prev) => ({ ...prev, [keyId]: result }));
      setLocalKeyPool(safeGetLocalKeyPoolSnapshot());
    } finally {
      setTestingKeyIds((prev) => ({ ...prev, [keyId]: false }));
    }
  };

  const handleTestAllKeys = async () => {
    if (safeLocalKeys.length === 0 || testingAllKeys) return;
    setTestingAllKeys(true);
    try {
      for (const entry of safeLocalKeys) {
        if (!entry?.id) continue;
        setTestingKeyIds((prev) => ({ ...prev, [entry.id]: true }));
        try {
          const result = await testLocalGeminiKeyConnection(entry.id);
          setKeyTestResults((prev) => ({ ...prev, [entry.id]: result }));
        } finally {
          setTestingKeyIds((prev) => ({ ...prev, [entry.id]: false }));
        }
      }
      setLocalKeyPool(safeGetLocalKeyPoolSnapshot());
    } finally {
      setTestingAllKeys(false);
    }
  };

  const handleResetDailyTelemetry = () => {
    resetDailyTelemetry();
    setTelemetryMap(getAllKeyTelemetry());
    setTelemetryNowMs(Date.now());
    setKeyFeedback({
      message: 'Günlük API kullanım ve gecikme sayaçları sıfırlandı.',
      isError: false
    });
  };

  const hasNonActiveLocalKeys = safeLocalKeys.some((k) => {
    if (!k) return false;
    if (k.status !== 'active') return true;
    const tel = k.id ? telemetryMap[k.id] : undefined;
    return Boolean(
      tel &&
        (tel.lastStatus === 'exhausted' ||
          tel.lastStatus === 'cooldown' ||
          tel.cooldownUntil > telemetryNowMs)
    );
  });

  // Aggregate daily health & quota metrics for the API Management top summary strip
  const summaryTelemetryRecords: KeyTelemetry[] =
    safeLocalKeys.length > 0
      ? safeLocalKeys
          .map((entry) => (entry?.id ? telemetryMap[entry.id] : undefined))
          .filter((rec): rec is KeyTelemetry => Boolean(rec))
      : Object.values(telemetryMap);

  let totalRequestsToday = 0;
  let totalErrorsToday = 0;
  let totalTokensToday = 0;
  let latencySum = 0;
  let latencyCount = 0;

  for (const rec of summaryTelemetryRecords) {
    totalRequestsToday += rec.requestsToday;
    totalErrorsToday += rec.errorsToday;
    totalTokensToday += rec.estimatedTokens;
    if (rec.recentLatencies.length > 0) {
      for (const l of rec.recentLatencies) {
        latencySum += l;
        latencyCount += 1;
      }
    } else if (rec.avgLatencyMs > 0) {
      latencySum += rec.avgLatencyMs;
      latencyCount += 1;
    }
  }

  const overallAvgLatencyMs = latencyCount > 0 ? Math.round(latencySum / latencyCount) : 0;

  let healthReadyCount = 0;
  let healthCooldownCount = 0;
  let healthProblemCount = 0;
  for (const entry of safeLocalKeys) {
    if (!entry) continue;
    const tel = entry.id ? telemetryMap[entry.id] : undefined;
    const telCooldownSec =
      tel && tel.cooldownUntil > telemetryNowMs
        ? Math.max(1, Math.ceil((tel.cooldownUntil - telemetryNowMs) / 1000))
        : 0;
    if (entry.status === 'invalid' || entry.status === 'daily_exhausted' || tel?.lastStatus === 'exhausted') {
      healthProblemCount += 1;
    } else if (entry.status === 'cooldown' || telCooldownSec > 0) {
      healthCooldownCount += 1;
    } else {
      healthReadyCount += 1;
    }
  }

  const isOledTheme = readerTheme === 'oled';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        className="fixed inset-0 z-0 bg-black/75 backdrop-blur-sm"
        aria-hidden="true"
        onClick={onClose}
      />
      <div className="relative z-10 w-full sm:max-w-md h-[min(86dvh,740px)] max-h-[90dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-[#12101E]/98 border border-[#2A2442] shadow-[0_16px_48px_rgba(0,0,0,0.75)] overflow-hidden pb-[var(--safe-bottom)] pointer-events-auto">
        <div className="px-4 sm:px-5 pt-3.5 pb-3 border-b border-[#2A2442] bg-[#0D0B16]/85 space-y-3 shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#8B5CF6]/20 border border-[#8B5CF6]/45 flex items-center justify-center">
                <Settings className="w-4 h-4 text-[#C4B5FD]" aria-hidden="true" />
              </div>
              <div>
                <h2
                  id="settings-modal-title"
                  className="font-brand-gothic text-base font-bold text-[#E2E8F0]"
                >
                  Okuyucu Ayarları
                </h2>
                <p className="text-[11px] text-[#94A3B8]">
                  Görünüm, depolama ve yerel API yönetimi
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Ayarları kapat"
              className="min-h-[42px] min-w-[42px] rounded-full flex items-center justify-center text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1A172B] transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div
            role="tablist"
            aria-label="Ayar sekmeleri"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#09080E] border border-[#2A2442]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'general'}
              onClick={() => setActiveTab('general')}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                activeTab === 'general'
                  ? 'bg-gradient-to-r from-[#8B5CF6]/30 to-[#A855F7]/25 border border-[#8B5CF6]/55 text-[#E2E8F0] shadow-[0_0_12px_rgba(139,92,246,0.2)]'
                  : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              <Settings className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
              <span>Genel Ayarlar</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'api'}
              onClick={() => setActiveTab('api')}
              className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                activeTab === 'api'
                  ? 'bg-gradient-to-r from-[#8B5CF6]/30 to-[#A855F7]/25 border border-[#8B5CF6]/55 text-[#E2E8F0] shadow-[0_0_12px_rgba(139,92,246,0.2)]'
                  : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
              <span>API Yönetimi</span>
              {safeLocalPool.totalKeys > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-[#8B5CF6]/20 border border-[#8B5CF6]/40 text-[10px] font-bold text-[#C4B5FD] tabular-nums">
                  {safeLocalPool.readyCount}/{safeLocalPool.totalKeys}
                </span>
              )}
            </button>
          </div>
        </div>

        <div
          ref={pagerViewportRef}
          className="flex-1 min-h-0 overflow-hidden touch-pan-y"
        >
          <div
            ref={pagerTrackRef}
            className="flex w-[200%] h-full will-change-transform"
          >
            <div
              role="tabpanel"
              aria-label="Genel Ayarlar"
              aria-hidden={activeTab !== 'general'}
              inert={activeTab !== 'general'}
              className="w-1/2 h-full shrink-0 overflow-y-auto overflow-x-hidden overscroll-y-contain p-4 sm:p-5 space-y-4"
            >
              {/* Default App & Reader Theme */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#94A3B8] cream:text-[#6B6056]">
                  Uygulama ve Okuma Teması
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectTheme('oblivion')}
                    className={`min-h-[52px] px-2.5 py-2 rounded-xl border text-xs font-medium flex flex-col items-center justify-center gap-1.5 transition-colors ${
                      readerTheme === 'oblivion'
                        ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border-[#8B5CF6]/60 cream:border-[#7C3AED] text-[#E2E8F0] cream:text-[#241E1A]'
                        : 'bg-[#0D0B16]/80 cream:bg-[#FFFFFF] border-[#2A2442] cream:border-[#E2D8C8] text-[#CBD5E1] cream:text-[#463C34] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="w-3.5 h-3.5 rounded-full bg-gradient-to-br from-[#8B5CF6] to-[#12101E] border border-[#A855F7]/75 shrink-0"
                        aria-hidden="true"
                      />
                      <Sparkles className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                    </span>
                    <span className="leading-tight text-[11px] font-semibold">Oblivion Mor</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectTheme('oled')}
                    className={`min-h-[52px] px-2.5 py-2 rounded-xl border text-xs font-medium flex flex-col items-center justify-center gap-1.5 transition-colors ${
                      readerTheme === 'oled'
                        ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border-[#8B5CF6]/60 cream:border-[#7C3AED] text-[#E2E8F0] cream:text-[#241E1A]'
                        : 'bg-[#0D0B16]/80 cream:bg-[#FFFFFF] border-[#2A2442] cream:border-[#E2D8C8] text-[#CBD5E1] cream:text-[#463C34] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="w-3.5 h-3.5 rounded-full bg-black border border-[#475569] shrink-0"
                        aria-hidden="true"
                      />
                      <Moon className="w-3.5 h-3.5 text-[#C4B5FD] cream:text-[#6B6056] shrink-0" aria-hidden="true" />
                    </span>
                    <span className="leading-tight text-[11px] font-semibold">Tam Siyah</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectTheme('cream')}
                    className={`min-h-[52px] px-2.5 py-2 rounded-xl border text-xs font-medium flex flex-col items-center justify-center gap-1.5 transition-colors ${
                      readerTheme === 'cream'
                        ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border-[#8B5CF6]/60 cream:border-[#7C3AED] text-[#E2E8F0] cream:text-[#241E1A]'
                        : 'bg-[#0D0B16]/80 cream:bg-[#FFFFFF] border-[#2A2442] cream:border-[#E2D8C8] text-[#CBD5E1] cream:text-[#463C34] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="w-3.5 h-3.5 rounded-full bg-[#FBF7F0] border border-[#C8B9A3] shrink-0"
                        aria-hidden="true"
                      />
                      <Sun className="w-3.5 h-3.5 text-amber-400 cream:text-amber-600 shrink-0" aria-hidden="true" />
                    </span>
                    <span className="leading-tight text-[11px] font-semibold">Krem / Kağıt</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectTheme('neon-green')}
                    className={`min-h-[52px] px-2.5 py-2 rounded-xl border text-xs font-medium flex flex-col items-center justify-center gap-1.5 transition-colors ${
                      readerTheme === 'neon-green'
                        ? 'bg-[#8B5CF6]/20 cream:bg-[#7C3AED]/14 border-[#8B5CF6]/60 cream:border-[#7C3AED] text-[#E2E8F0] cream:text-[#241E1A]'
                        : 'bg-[#0D0B16]/80 cream:bg-[#FFFFFF] border-[#2A2442] cream:border-[#E2D8C8] text-[#CBD5E1] cream:text-[#463C34] hover:bg-[#1A172B] cream:hover:bg-[#EFE7D9]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="w-3.5 h-3.5 rounded-full bg-gradient-to-br from-[#00E676] via-[#2DD4BF] to-[#070C0A] border border-[#00E676]/80 shrink-0"
                        aria-hidden="true"
                      />
                      <Sparkles className="w-3.5 h-3.5 text-[#00E676] shrink-0" aria-hidden="true" />
                    </span>
                    <span className="leading-tight text-[11px] font-semibold">Neon Yeşil</span>
                  </button>
                </div>
              </div>

              {/* Dynamic Cover Atmosphere Toggle */}
              <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 flex items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                    <Palette className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                    <span>Dinamik Kapak Atmosferi</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-snug">
                    Kitap detayında ve ses oynatıcıda, kitabın kapak renklerine uyumlu yumuşak ışık
                    atmosferi oluşturur.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={dynamicAtmosphereEnabled}
                  aria-label="Dinamik Kapak Atmosferi"
                  onClick={() => setDynamicAtmosphereEnabled(!dynamicAtmosphereEnabled)}
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    dynamicAtmosphereEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      dynamicAtmosphereEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Font Size & Family */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#94A3B8]">Yazı Boyutu ve Tipi</span>
                  <span className="text-xs text-[#C4B5FD] font-semibold tabular-nums">
                    {safeFontSize} px
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onChangeFontSize?.(-1)}
                    className="min-h-[42px] px-4 rounded-xl bg-[#0D0B16]/80 hover:bg-[#1A172B] border border-[#2A2442] text-xs font-bold text-[#E2E8F0]"
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeFontSize?.(1)}
                    className="min-h-[42px] px-4 rounded-xl bg-[#0D0B16]/80 hover:bg-[#1A172B] border border-[#2A2442] text-xs font-bold text-[#E2E8F0]"
                  >
                    A+
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectFontFamily(true)}
                    className={`min-h-[42px] flex-1 px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 ${
                      useSerif
                        ? 'bg-[#8B5CF6]/20 border-[#8B5CF6]/55 text-[#E2E8F0]'
                        : 'bg-[#0D0B16]/80 border-[#2A2442] text-[#94A3B8]'
                    }`}
                  >
                    <Type className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Kitap</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectFontFamily(false)}
                    className={`min-h-[42px] flex-1 px-3 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 ${
                      !useSerif
                        ? 'bg-[#8B5CF6]/20 border-[#8B5CF6]/55 text-[#E2E8F0]'
                        : 'bg-[#0D0B16]/80 border-[#2A2442] text-[#94A3B8]'
                    }`}
                  >
                    <span>Düz</span>
                  </button>
                </div>
              </div>

              {/* Reader Typography & Layout Controls */}
              <div
                data-swipe-ignore="true"
                className="rounded-xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                    Tipografi ve Düzen
                  </span>
                  <button
                    type="button"
                    data-swipe-ignore="true"
                    disabled={isTypographyDefault}
                    onClick={() => resetReaderTypography()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors disabled:opacity-40 disabled:cursor-not-allowed bg-[#12101E] hover:bg-[#1A172B] border-[#2A2442] text-[#C4B5FD] cream:bg-[#FFFFFF] cream:hover:bg-[#EAE0D0] cream:border-[#E2D8C8] cream:text-[#6D28D9] neon-green:bg-[#0E1713] neon-green:hover:bg-[#14231C] neon-green:border-[#00E676]/30 neon-green:text-[#00E676]"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Varsayılan</span>
                  </button>
                </div>

                {/* Line Height & Paragraph Gap Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* Satır Aralığı */}
                  <div className="rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[#CBD5E1] cream:text-[#3A3028] neon-green:text-[#D6E9DD]">
                        Satır Aralığı
                      </span>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          data-swipe-ignore="true"
                          aria-label="Satır aralığını azalt"
                          disabled={typography.lineHeight <= READER_LINE_HEIGHT_MIN}
                          onClick={() =>
                            updateReaderTypography({
                              lineHeight:
                                Math.round((typography.lineHeight - READER_LINE_HEIGHT_STEP) * 10) /
                                10
                            })
                          }
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#09080E] hover:bg-[#1A172B] cream:bg-[#F3EDE2] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0A110E] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                        >
                          <Minus className="w-3 h-3" aria-hidden="true" />
                        </button>
                        <span className="min-w-[34px] text-center text-xs font-semibold tabular-nums text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676]">
                          {formatTypographyDecimalTr(typography.lineHeight)}
                        </span>
                        <button
                          type="button"
                          data-swipe-ignore="true"
                          aria-label="Satır aralığını artır"
                          disabled={typography.lineHeight >= READER_LINE_HEIGHT_MAX}
                          onClick={() =>
                            updateReaderTypography({
                              lineHeight:
                                Math.round((typography.lineHeight + READER_LINE_HEIGHT_STEP) * 10) /
                                10
                            })
                          }
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#09080E] hover:bg-[#1A172B] cream:bg-[#F3EDE2] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0A110E] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                        >
                          <Plus className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={READER_LINE_HEIGHT_MIN}
                      max={READER_LINE_HEIGHT_MAX}
                      step={READER_LINE_HEIGHT_STEP}
                      value={typography.lineHeight}
                      aria-label="Satır aralığı"
                      data-swipe-ignore="true"
                      onChange={(e) =>
                        updateReaderTypography({ lineHeight: parseFloat(e.target.value) })
                      }
                      className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-[#231E3A] cream:bg-[#DDD0BC] neon-green:bg-[#172A21] accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                    />
                  </div>

                  {/* Paragraf Boşluğu */}
                  <div className="rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[#CBD5E1] cream:text-[#3A3028] neon-green:text-[#D6E9DD]">
                        Paragraf Boşluğu
                      </span>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          data-swipe-ignore="true"
                          aria-label="Paragraf boşluğunu azalt"
                          disabled={typography.paragraphGapRem <= READER_PARAGRAPH_GAP_MIN}
                          onClick={() =>
                            updateReaderTypography({
                              paragraphGapRem:
                                Math.round(
                                  (typography.paragraphGapRem - READER_PARAGRAPH_GAP_STEP) * 5
                                ) / 5
                            })
                          }
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#09080E] hover:bg-[#1A172B] cream:bg-[#F3EDE2] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0A110E] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                        >
                          <Minus className="w-3 h-3" aria-hidden="true" />
                        </button>
                        <span className="min-w-[34px] text-center text-xs font-semibold tabular-nums text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676]">
                          {formatTypographyDecimalTr(typography.paragraphGapRem)}
                        </span>
                        <button
                          type="button"
                          data-swipe-ignore="true"
                          aria-label="Paragraf boşluğunu artır"
                          disabled={typography.paragraphGapRem >= READER_PARAGRAPH_GAP_MAX}
                          onClick={() =>
                            updateReaderTypography({
                              paragraphGapRem:
                                Math.round(
                                  (typography.paragraphGapRem + READER_PARAGRAPH_GAP_STEP) * 5
                                ) / 5
                            })
                          }
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#09080E] hover:bg-[#1A172B] cream:bg-[#F3EDE2] cream:hover:bg-[#E7DDD0] neon-green:bg-[#0A110E] neon-green:hover:bg-[#14231C] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/25 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] disabled:opacity-40 transition-colors"
                        >
                          <Plus className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={READER_PARAGRAPH_GAP_MIN}
                      max={READER_PARAGRAPH_GAP_MAX}
                      step={READER_PARAGRAPH_GAP_STEP}
                      value={typography.paragraphGapRem}
                      aria-label="Paragraf boşluğu"
                      data-swipe-ignore="true"
                      onChange={(e) =>
                        updateReaderTypography({ paragraphGapRem: parseFloat(e.target.value) })
                      }
                      className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-[#231E3A] cream:bg-[#DDD0BC] neon-green:bg-[#172A21] accent-[#8B5CF6] cream:accent-[#7C3AED] neon-green:accent-[#00E676]"
                    />
                  </div>
                </div>

                {/* Margin & Alignment Row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {/* Kenar Boşluğu */}
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-[#94A3B8] cream:text-[#6B5F55] neon-green:text-[#8AA696]">
                      Kenar Boşluğu
                    </div>
                    <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-1">
                      {(
                        [
                          { id: 'narrow', label: 'Dar' },
                          { id: 'normal', label: 'Normal' },
                          { id: 'wide', label: 'Geniş' }
                        ] as Array<{ id: ReaderMarginPreset; label: string }>
                      ).map((opt) => {
                        const active = typography.marginPreset === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-swipe-ignore="true"
                            aria-pressed={active}
                            onClick={() => updateReaderTypography({ marginPreset: opt.id })}
                            className={`min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                              active
                                ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#F3E8FF] cream:bg-[#7C3AED]/15 cream:border-[#7C3AED]/55 cream:text-[#4C1D95] neon-green:bg-[#00E676]/20 neon-green:border-[#00E676]/55 neon-green:text-[#00E676]'
                                : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B5F55] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Metin Hizalama */}
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-[#94A3B8] cream:text-[#6B5F55] neon-green:text-[#8AA696]">
                      Metin Hizalama
                    </div>
                    <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/20 p-1">
                      <button
                        type="button"
                        data-swipe-ignore="true"
                        aria-pressed={typography.textAlign === 'left'}
                        onClick={() => updateReaderTypography({ textAlign: 'left' })}
                        className={`min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                          typography.textAlign === 'left'
                            ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#F3E8FF] cream:bg-[#7C3AED]/15 cream:border-[#7C3AED]/55 cream:text-[#4C1D95] neon-green:bg-[#00E676]/20 neon-green:border-[#00E676]/55 neon-green:text-[#00E676]'
                            : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B5F55] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                        }`}
                      >
                        <AlignLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Sola Yaslı</span>
                      </button>
                      <button
                        type="button"
                        data-swipe-ignore="true"
                        aria-pressed={typography.textAlign === 'justify'}
                        onClick={() => updateReaderTypography({ textAlign: 'justify' })}
                        className={`min-h-[34px] px-2 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                          typography.textAlign === 'justify'
                            ? 'bg-[#8B5CF6]/25 border border-[#8B5CF6]/55 text-[#F3E8FF] cream:bg-[#7C3AED]/15 cream:border-[#7C3AED]/55 cream:text-[#4C1D95] neon-green:bg-[#00E676]/20 neon-green:border-[#00E676]/55 neon-green:text-[#00E676]'
                            : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0] cream:text-[#6B5F55] cream:hover:text-[#241E1A] neon-green:text-[#8AA696] neon-green:hover:text-[#E8F3EC]'
                        }`}
                      >
                        <AlignJustify className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>İki Yana Yaslı</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Live Compact Typography Preview */}
                <div
                  lang="tr"
                  className={`rounded-xl border py-2.5 transition-all bg-[#09080E] border-[#2A2442]/80 text-[#CBD5E1] cream:bg-[#FBF7F0] cream:border-[#E2D8C8] cream:text-[#241E1A] neon-green:bg-[#070C0A] neon-green:border-[#00E676]/20 neon-green:text-[#E8F3EC] ${
                    useSerif ? 'font-reader-serif' : 'font-reader-sans'
                  } ${
                    typography.marginPreset === 'narrow'
                      ? 'px-2.5'
                      : typography.marginPreset === 'wide'
                      ? 'px-7'
                      : 'px-4'
                  }`}
                >
                  <p
                    className="text-xs indent-4"
                    style={{
                      lineHeight: typography.lineHeight,
                      marginBottom: `${Math.min(typography.paragraphGapRem, 1.8) * 0.75}rem`,
                      textAlign: typography.textAlign,
                      hyphens: typography.textAlign === 'justify' ? 'auto' : 'manual'
                    }}
                  >
                    Gece rüzgârı taş koridorlardan süzülürken eski sayfanın kenarları sessizce
                    kımıldadı.
                  </p>
                  <p
                    className="text-xs indent-4 mb-0"
                    style={{
                      lineHeight: typography.lineHeight,
                      textAlign: typography.textAlign,
                      hyphens: typography.textAlign === 'justify' ? 'auto' : 'manual'
                    }}
                  >
                    Satır aralığı, paragraf boşluğu ve kenar düzeni okuma ekranına anında yansır.
                  </p>
                </div>
              </div>

              {/* Quick API Management Shortcut */}
              <button
                type="button"
                onClick={() => setActiveTab('api')}
                className="w-full rounded-xl bg-[#0D0B16]/85 hover:bg-[#1A172B]/90 border border-[#2A2442] hover:border-[#8B5CF6]/50 p-3.5 flex items-center justify-between gap-3 text-left transition-colors"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                    <KeyRound className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                    <span>Gemini API Yönetimi (15 Anahtara Kadar)</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-snug">
                    {safeLocalPool.totalKeys > 0
                      ? `${safeLocalPool.readyCount}/${safeLocalPool.totalKeys} yerel anahtar aktif — yönetmek için dokunun.`
                      : 'Kendi Gemini API anahtarlarınızı ekleyip kotadan kesintisiz çeviri yapın.'}
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-[#8B5CF6]/20 border border-[#8B5CF6]/45 text-[11px] font-semibold text-[#C4B5FD] shrink-0">
                  Aç
                </span>
              </button>

              {/* Series-Style Recap Intro Toggle */}
              <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 flex items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                    <Headphones className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                    <span>&quot;Önceki Bölümde...&quot; Sesli Özeti</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-snug">
                    24 saatten uzun ara verilen kitaplar açıldığında 3 cümlelik sesli özet kartı
                    gösterir.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={recapIntroEnabled}
                  onClick={handleToggleRecapIntro}
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    recapIntroEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      recapIntroEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Startup Update Radar Toggle */}
              <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 flex items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                    <Radar className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                    <span>Açılışta Güncel Serileri Denetle</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-snug">
                    Uygulama açıldığında güncel serileri arka planda kontrol et ve yeni bölüm
                    rozeti göster.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoRadarOnStartup}
                  aria-label="Uygulama açıldığında güncel serileri arka planda kontrol et"
                  onClick={handleToggleAutoRadarOnStartup}
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                    autoRadarOnStartup ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                  }`}
                >
                  <span
                    className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      autoRadarOnStartup ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Notification Bar Live Download Tracking Toggle */}
              {downloadNotifsSupported && (
                <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="space-y-0.5 min-w-0">
                      <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                        <Bell className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                        <span>Bildirim Çubuğunda İndirme Takibi</span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8] leading-snug">
                        Aktif kitap indirmelerinin yüzdesini ve tamamlanma durumunu tek bildirim
                        kartında canlı gösterir.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={downloadNotifsEnabled}
                      aria-label="Bildirim çubuğunda indirme takibini aç veya kapat"
                      onClick={() => void handleToggleDownloadNotifs()}
                      className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                        downloadNotifsEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                      }`}
                    >
                      <span
                        className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                          downloadNotifsEnabled ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                  {(downloadNotifHint || downloadNotifDenied) && (
                    <p className="text-[11px] text-amber-300">
                      {downloadNotifHint || 'Bildirim izni tarayıcı ayarlarından engellenmiş.'}
                    </p>
                  )}
                </div>
              )}

              {/* Audio Protection & Volume Leveling */}
              <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                      <Headphones className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                      <span>Kulaklık Bağlantısı Kesilince Duraklat</span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8] leading-snug">
                      Kulaklık çıkarıldığında sesi hoparlöre vermeden okumayı anında durdurur.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={headphoneProtect}
                    onClick={handleToggleHeadphoneProtect}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                      headphoneProtect ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        headphoneProtect ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-2.5 border-t border-[#2A2442]/70 flex items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                      <Volume2 className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                      <span>Otomatik Ses Dengeleme</span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8] leading-snug">
                      Ses profilleri ve ani ton çıkışları arasında dengeli ses şiddeti sağlar.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={volumeNormalize}
                    onClick={handleToggleVolumeNormalize}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                      volumeNormalize ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        volumeNormalize ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="pt-2.5 border-t border-[#2A2442]/70 flex items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                      <Bell className="w-3.5 h-3.5 text-[#A855F7] shrink-0" aria-hidden="true" />
                      <span>Bölüm Sonu Uyarı Sesi</span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8] leading-snug">
                      20 sn uyku kontrolü başlarken kilit ekranında da duyulan yumuşak iki tonlu sinyal çalar.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={chapterEndChime}
                    onClick={handleToggleChapterEndChime}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                      chapterEndChime ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        chapterEndChime ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Recap Feature Toggle (Shown when AI recap is configured) */}
              {safeRecapServerAvailable && (
                <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 flex items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-xs sm:text-sm font-semibold text-[#E2E8F0]">
                      &quot;Nerede Kalmıştım?&quot; Özetleyici
                    </div>
                    <p className="text-[11px] text-[#94A3B8] leading-snug">
                      Kitap detayında son 5 bölümü özetleyen hızlı hatırlatıcı butonunu gösterir.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={recapEnabled}
                    onClick={handleToggleRecap}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                      recapEnabled ? 'bg-[#8B5CF6]' : 'bg-[#2A2442]'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                        recapEnabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              )}

              {/* Storage & Persistence Overview Card */}
              <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0]">
                    <HardDrive className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                    <span>Depolama ve Kalıcılık</span>
                  </div>

                  {safeStorage && (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold whitespace-nowrap ${
                        safeStorage.persisted
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                      }`}
                    >
                      <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                      <span>
                        {safeStorage.persisted === true
                          ? 'Kalıcı Depolama Aktif'
                          : 'Kalıcı Depolama Pasif'}
                      </span>
                    </span>
                  )}
                </div>

                {loadingStorage && !safeStorage ? (
                  <p className="text-[11px] text-[#94A3B8]">Depolama bilgisi hesaplanıyor...</p>
                ) : safeStorage ? (
                  <div className="space-y-2.5">
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-[#94A3B8] tabular-nums">
                        <span>
                          Toplam Kullanım:{' '}
                          <strong className="text-[#E2E8F0]">
                            {formatBytes(
                              safeStorage.usageBytes ?? safeStorage.appCalculatedBytes
                            )}
                          </strong>
                        </span>
                        {typeof safeStorage.quotaBytes === 'number' &&
                          safeStorage.quotaBytes > 0 && (
                            <span>Kota: {formatBytes(safeStorage.quotaBytes)}</span>
                          )}
                      </div>

                      {typeof safeStorage.quotaBytes === 'number' &&
                        safeStorage.quotaBytes > 0 && (
                          <div className="w-full h-1.5 rounded-full bg-[#12101E] border border-[#2A2442]/70 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-[#8B5CF6] to-[#A855F7]"
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.max(
                                    1,
                                    Math.round(
                                      ((safeStorage.usageBytes ??
                                        safeStorage.appCalculatedBytes) /
                                        safeStorage.quotaBytes) *
                                        100
                                    )
                                  )
                                )}%`
                              }}
                            />
                          </div>
                        )}
                    </div>

                    {safePerBook.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-[#94A3B8] flex items-center gap-1">
                          <Database className="w-3 h-3 text-[#8B5CF6]" aria-hidden="true" />
                          <span>Kitap Başına Boyut ({safePerBook.length} kitap)</span>
                        </div>
                        <ul className="max-h-32 overflow-y-auto divide-y divide-[#2A2442]/60 rounded-lg bg-[#12101E] border border-[#2A2442]/80">
                          {safePerBook.map((item, idx) => {
                            if (!item) return null;
                            return (
                              <li
                                key={item.bookId || String(idx)}
                                className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="text-[#E2E8F0] font-medium truncate">
                                    {item.title || 'Adsız Kitap'}
                                  </div>
                                  <div className="text-[10px] text-[#94A3B8] tabular-nums">
                                    {item.chapterCount || 0} bölüm
                                    {(item.imageBytes || 0) > 0
                                      ? ` · Görsel: ${formatBytes(item.imageBytes)}`
                                      : ''}
                                    {(item.originalBytes || 0) > 0
                                      ? ` · Orijinal yedek: ${formatBytes(item.originalBytes)}`
                                      : ''}
                                  </div>
                                </div>
                                <span className="text-[#C4B5FD] font-semibold tabular-nums shrink-0">
                                  {formatBytes(item.totalBytes)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    {safeStorage.persisted !== true && (
                      <button
                        type="button"
                        disabled={requestingPersist}
                        onClick={() => {
                          setRequestingPersist(true);
                          void FenrirDB.requestPersistentStorage()
                            .then(() => fetchStorageOverview())
                            .finally(() => setRequestingPersist(false));
                        }}
                        className="min-h-[34px] w-full px-3 py-1.5 rounded-xl bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 border border-[#8B5CF6]/45 text-xs font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-[#A855F7]" />
                        <span>
                          {requestingPersist ? 'İsteniyor...' : 'Kalıcı Depolamayı Etkinleştir'}
                        </span>
                      </button>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-[#94A3B8]">Depolama bilgisi alınamadı.</p>
                )}
              </div>

              {/* Active/Paused Translation Status */}
              {safeTranslationJob &&
                (safeTranslationJob.status === 'paused' ||
                  safeTranslationJob.status === 'translating') && (
                  <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0]">
                        <Languages className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                        <span>Kitap Çevirisi</span>
                      </div>
                      <span className="text-[11px] text-[#C4B5FD] tabular-nums">
                        {safeTranslationJob.done ?? 0}/{safeTranslationJob.total ?? 0} bölüm
                      </span>
                    </div>
                    <div className="text-xs text-[#94A3B8] truncate">
                      {safeTranslationJob.bookTitle || 'Adsız Kitap'}
                    </div>
                    {safeTranslationJob.status === 'paused' && onResumeTranslation && (
                      <button
                        type="button"
                        onClick={() => {
                          onResumeTranslation(safeTranslationJob.bookId);
                          onClose();
                        }}
                        className="min-h-[38px] w-full px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Çeviriye Kaldığı Yerden Devam Et</span>
                      </button>
                    )}
                  </div>
                )}

              {/* Compact Backup & Quick Progress Backup Card */}
              <div
                className={`rounded-xl border p-3.5 space-y-2.5 ${
                  isOledTheme
                    ? 'bg-[#08070D] border-[#1E1A2D]'
                    : 'bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/24'
                }`}
              >
                <div className="space-y-0.5">
                  <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                    <DatabaseBackup
                      className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                      aria-hidden="true"
                    />
                    <span>Yedekleme ve Hızlı İlerleme Yedeği</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                    Yalnızca kaldığınız yerleri, yer imlerini, istatistikleri ve ayarları (&lt; 1 MB)
                    hızla yedekleyin veya akışlı {isNativeGzipSupported() ? '.oblivion.gz' : '.ndjson'}{' '}
                    tam yedek panelini açın.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    type="button"
                    disabled={exportingQuickBackup}
                    onClick={() => void handleQuickProgressBackup()}
                    className="min-h-[40px] flex-1 px-3 py-2 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7D9] neon-green:bg-[#13201A] neon-green:hover:bg-[#1A2B23] border border-[#8B5CF6]/45 cream:border-[#7C3AED]/40 neon-green:border-[#00E676]/35 disabled:opacity-50 text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                  >
                    {exportingQuickBackup ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C4B5FD] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0" />
                    ) : (
                      <Zap className="w-3.5 h-3.5 text-amber-400 cream:text-amber-600 neon-green:text-[#00E676] shrink-0" />
                    )}
                    <span>Hızlı Yedek (Sadece İlerleme &amp; Ayarlar)</span>
                  </button>

                  {onOpenBackup && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenBackup();
                      }}
                      className="min-h-[40px] px-3 py-2 rounded-xl bg-[#8B5CF6]/20 hover:bg-[#8B5CF6]/30 cream:bg-[#7C3AED]/14 cream:hover:bg-[#7C3AED]/22 neon-green:bg-[#00E676]/16 neon-green:hover:bg-[#00E676]/24 border border-[#8B5CF6]/45 cream:border-[#7C3AED]/40 neon-green:border-[#00E676]/40 text-xs font-semibold text-[#E2E8F0] cream:text-[#5B21B6] neon-green:text-[#00E676] inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
                    >
                      <DatabaseBackup className="w-3.5 h-3.5 shrink-0" />
                      <span>Tam Yedek / Geri Yükle</span>
                    </button>
                  )}
                </div>

                {quickBackupNotice && (
                  <p className="text-[11px] text-emerald-300 cream:text-emerald-700 neon-green:text-[#00E676]">
                    {quickBackupNotice}
                  </p>
                )}
              </div>

              <PWAInstallButton variant="card" />

              <div className="pt-1 pb-2 flex flex-col items-center gap-2.5">
                <p className="text-center text-[11px] text-[#94A3B8]/75 cream:text-[#6B6056]/80 neon-green:text-[#8AA696]/80 truncate max-w-full">
                  {offlineSwStatus}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 w-full">
                  {hasWaitingSwUpdate && (
                    <button
                      type="button"
                      disabled={applyingSwUpdate || refreshingApp}
                      onClick={() => void handleApplySwUpdate()}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] neon-green:from-[#00E676] neon-green:to-[#2DD4BF] neon-green:text-[#04130B] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-[0_0_14px_rgba(139,92,246,0.28)] transition-all"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 shrink-0 ${applyingSwUpdate ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{applyingSwUpdate ? 'Güncelleniyor...' : 'Güncelle ve Yenile'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={refreshingApp || applyingSwUpdate}
                    onClick={() => void handleManualAppRefresh()}
                    className={`min-h-[44px] px-4 py-2 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60 transition-colors ${
                      isOledTheme
                        ? 'bg-[#08070D] hover:bg-[#12101E] border-[#2A2442] text-[#E2E8F0]'
                        : 'bg-[#12101E] hover:bg-[#1A172B] border-[#2A2442] text-[#E2E8F0] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7DA] cream:border-[#D8CCB8] cream:text-[#241E1A] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] neon-green:border-[#00E676]/30 neon-green:text-[#E8F3EC]'
                    }`}
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 shrink-0 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] ${
                        refreshingApp ? 'animate-spin' : ''
                      }`}
                      aria-hidden="true"
                    />
                    <span>{refreshingApp ? 'Yenileniyor...' : 'Uygulamayı Yenile'}</span>
                  </button>
                </div>
                <p className="text-center text-[10.5px] text-[#64748B] cream:text-[#8C7F73] neon-green:text-[#8AA696]/75 max-w-[320px] leading-snug">
                  Yalnızca arayüzü yeniler; kitaplarınız, ayarlarınız, istatistikleriniz ve çevrimdışı ses önbelleğiniz korunur.
                </p>
              </div>
            </div>

            <div
              role="tabpanel"
              aria-label="API Yönetimi"
              aria-hidden={activeTab !== 'api'}
              inert={activeTab !== 'api'}
              className="w-1/2 h-full shrink-0 overflow-y-auto overflow-x-hidden overscroll-y-contain p-4 sm:p-5 space-y-4"
            >
              {/* Top API Key Health & Quota Summary Strip */}
              <div
                className={`rounded-xl border p-3.5 space-y-2.5 ${
                  isOledTheme
                    ? 'bg-[#08070D] border-[#1E1A2D]'
                    : 'bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/24'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] min-w-0">
                    <Activity
                      className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">Anahtar Sağlık &amp; Kota Özeti</span>
                  </div>

                  <button
                    type="button"
                    onClick={handleResetDailyTelemetry}
                    title="Günlük yerel kullanım sayaçlarını sıfırla"
                    className="min-h-[28px] px-2 py-1 rounded-lg border text-[10px] font-semibold inline-flex items-center gap-1 transition-colors shrink-0 bg-[#12101E] hover:bg-[#1A172B] border-[#2A2442] text-[#CBD5E1] hover:text-[#E2E8F0] cream:bg-[#FFFFFF] cream:hover:bg-[#EFE7DA] cream:border-[#D8CCB8] cream:text-[#241E1A] neon-green:bg-[#0E1713] neon-green:hover:bg-[#13201A] neon-green:border-[#00E676]/28 neon-green:text-[#E8F3EC]"
                  >
                    <RotateCcw className="w-3 h-3 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
                    <span>Sayaçları Sıfırla</span>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {/* KPI 1: Havuz Durumu */}
                  <div
                    className={`rounded-lg border px-2.5 py-2 space-y-0.5 min-w-0 ${
                      isOledTheme
                        ? 'bg-[#0E0D17] border-[#1E1A2D]'
                        : 'bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20'
                    }`}
                  >
                    <div className="text-[10px] font-medium text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                      Havuz Durumu
                    </div>
                    <div className="text-xs font-bold tabular-nums text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                      {safeLocalKeys.length > 0
                        ? `${healthReadyCount}/${safeLocalKeys.length} Hazır`
                        : '0 Anahtar'}
                    </div>
                    <div className="text-[10px] tabular-nums text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                      {safeLocalKeys.length === 0
                        ? 'Yerel takip'
                        : healthCooldownCount > 0 || healthProblemCount > 0
                        ? [
                            healthCooldownCount > 0 ? `${healthCooldownCount} Soğumada` : '',
                            healthProblemCount > 0 ? `${healthProblemCount} Sorunlu` : ''
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : 'Tümü hazır'}
                    </div>
                  </div>

                  {/* KPI 2: Bugünkü İstek & Tahmini Token */}
                  <div
                    className={`rounded-lg border px-2.5 py-2 space-y-0.5 min-w-0 ${
                      isOledTheme
                        ? 'bg-[#0E0D17] border-[#1E1A2D]'
                        : 'bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20'
                    }`}
                  >
                    <div className="text-[10px] font-medium text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                      Bugünkü İstek
                    </div>
                    <div className="text-xs font-bold tabular-nums text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                      {totalRequestsToday} istek
                    </div>
                    <div className="text-[10px] tabular-nums text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] truncate">
                      ~{formatCompactTokens(totalTokensToday)} token
                    </div>
                  </div>

                  {/* KPI 3: Ortalama Gecikme */}
                  <div
                    className={`rounded-lg border px-2.5 py-2 space-y-0.5 min-w-0 ${
                      isOledTheme
                        ? 'bg-[#0E0D17] border-[#1E1A2D]'
                        : 'bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20'
                    }`}
                  >
                    <div className="text-[10px] font-medium text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] truncate">
                      Ort. Gecikme
                    </div>
                    <div className="text-xs font-bold tabular-nums text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] truncate">
                      {formatTelemetryLatency(overallAvgLatencyMs)}
                    </div>
                    <div
                      className={`text-[10px] tabular-nums truncate ${
                        totalErrorsToday > 0
                          ? 'text-rose-300 cream:text-[#991B1B] neon-green:text-rose-300'
                          : 'text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]'
                      }`}
                    >
                      {totalErrorsToday > 0 ? `${totalErrorsToday} hata` : 'Hata yok'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Local Gemini API Keys Manager */}
              <div className="rounded-xl bg-[#0D0B16]/85 cream:bg-[#F3EDE2] neon-green:bg-[#0A110E] border border-[#2A2442] cream:border-[#E2D8C8] neon-green:border-[#00E676]/24 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                    <KeyRound className="w-3.5 h-3.5 text-[#A855F7] cream:text-[#7C3AED] neon-green:text-[#00E676]" aria-hidden="true" />
                    <span>Yerel Gemini API Anahtarları</span>
                  </div>
                  <span className="text-[11px] text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] font-semibold tabular-nums">
                    {safeLocalPool.totalKeys}/{MAX_LOCAL_GEMINI_KEYS} anahtar
                  </span>
                </div>

                <p className="text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] leading-snug">
                  Buraya 15 adede kadar Gemini API anahtarı ekleyebilir veya satır satır toplu
                  yapıştırabilirsiniz. Anahtarlar cihazınızda yerel olarak saklanır ve yalnızca
                  çeviri/özet/ses isteklerinde güvenli başlık üzerinden sunucuya iletilir.
                </p>

                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={keysInput}
                    onChange={(e) => {
                      setKeysInput(e.target.value);
                      if (keyFeedback) setKeyFeedback(null);
                    }}
                    disabled={safeLocalPool.totalKeys >= MAX_LOCAL_GEMINI_KEYS}
                    placeholder={
                      safeLocalPool.totalKeys >= MAX_LOCAL_GEMINI_KEYS
                        ? 'Maksimum 15 anahtar sınırına ulaşıldı.'
                        : 'AIza... veya AQ... (Tek anahtar yapıştırın veya alt alta/virgüllü metin girin)'
                    }
                    aria-label="Gemini API anahtarı giriş alanı"
                    className="w-full bg-[#09080E] cream:bg-[#FFFFFF] neon-green:bg-[#070C0A] text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] placeholder:text-[#64748B] cream:placeholder:text-[#8C7F73] border border-[#2A2442] cream:border-[#D8CCB8] neon-green:border-[#00E676]/25 focus:border-[#8B5CF6] rounded-xl p-2.5 text-xs font-mono outline-none transition-colors resize-y disabled:opacity-55"
                  />

                  <button
                    type="button"
                    disabled={
                      !keysInput.trim() || safeLocalPool.totalKeys >= MAX_LOCAL_GEMINI_KEYS
                    }
                    onClick={handleAddLocalKeys}
                    className="min-h-[40px] w-full px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] hover:from-[#7C3AED] hover:to-[#9333EA] disabled:opacity-45 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-[0_0_16px_rgba(139,92,246,0.3)] transition-all"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    <span>Anahtarları Ekle</span>
                  </button>
                </div>

                {keyFeedback && (
                  <div
                    className={`rounded-lg px-2.5 py-2 text-[11px] border flex items-center gap-1.5 ${
                      keyFeedback.isError
                        ? 'bg-red-500/12 border-red-500/35 text-red-200 cream:bg-[#FEE2E2] cream:border-[#FCA5A5] cream:text-[#991B1B]'
                        : 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200 cream:bg-[#DCFCE7] cream:border-[#86EFAC] cream:text-[#166534]'
                    }`}
                  >
                    {!keyFeedback.isError && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 cream:text-[#15803D] shrink-0" />
                    )}
                    <span>{keyFeedback.message}</span>
                  </div>
                )}

                {safeLocalKeys.length > 0 ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696] tabular-nums">
                      <span>Hazır: {safeLocalPool.readyCount}</span>
                      <span>
                        {safeLocalPool.cooldownCount > 0
                          ? `Soğumada: ${safeLocalPool.cooldownCount}`
                          : ''}
                        {safeLocalPool.cooldownCount > 0 && safeLocalPool.dailyExhaustedCount > 0
                          ? ' · '
                          : ''}
                        {safeLocalPool.dailyExhaustedCount > 0
                          ? `Günlük 429: ${safeLocalPool.dailyExhaustedCount}`
                          : ''}
                      </span>
                    </div>

                    <ul className="max-h-[340px] overflow-y-auto space-y-2 pr-0.5">
                      {safeLocalKeys.map((entry, idx) => {
                        if (!entry) return null;
                        const liveTest = entry.id ? keyTestResults[entry.id] : undefined;
                        const isTesting = Boolean(entry.id && testingKeyIds[entry.id]);
                        const tel = entry.id ? telemetryMap[entry.id] : undefined;

                        const telCooldownSec =
                          tel && tel.cooldownUntil > telemetryNowMs
                            ? Math.max(1, Math.ceil((tel.cooldownUntil - telemetryNowMs) / 1000))
                            : 0;
                        const effectiveCooldownSec = Math.max(
                          entry.cooldownRemainingSec || 0,
                          telCooldownSec
                        );

                        let healthLabel = 'Henüz Kullanılmadı';
                        let healthBadgeClass =
                          'bg-[#1A172B]/80 border-[#2A2442] text-[#94A3B8] cream:bg-[#F3EDE2] cream:border-[#D8CCB8] cream:text-[#6B6056] neon-green:bg-[#13201A] neon-green:border-[#00E676]/22 neon-green:text-[#8AA696]';

                        if (liveTest && !liveTest.ok) {
                          healthLabel = liveTest.status === 'daily_exhausted' ? 'Kota Doldu' : 'Hatalı';
                          healthBadgeClass =
                            'bg-rose-500/15 border-rose-500/45 text-rose-300 cream:bg-[#FEE2E2] cream:border-[#FCA5A5] cream:text-[#991B1B] neon-green:bg-rose-500/15 neon-green:border-rose-400/45 neon-green:text-rose-300';
                        } else if (entry.status === 'invalid') {
                          healthLabel = 'Hatalı';
                          healthBadgeClass =
                            'bg-rose-500/15 border-rose-500/45 text-rose-300 cream:bg-[#FEE2E2] cream:border-[#FCA5A5] cream:text-[#991B1B] neon-green:bg-rose-500/15 neon-green:border-rose-400/45 neon-green:text-rose-300';
                        } else if (entry.status === 'daily_exhausted' || tel?.lastStatus === 'exhausted') {
                          healthLabel = 'Kota Doldu';
                          healthBadgeClass =
                            'bg-rose-500/15 border-rose-500/45 text-rose-300 cream:bg-[#FEE2E2] cream:border-[#FCA5A5] cream:text-[#991B1B] neon-green:bg-rose-500/15 neon-green:border-rose-400/45 neon-green:text-rose-300';
                        } else if (entry.status === 'cooldown' || effectiveCooldownSec > 0) {
                          healthLabel = `Soğumada (${effectiveCooldownSec} sn)`;
                          healthBadgeClass =
                            'bg-amber-500/15 border-amber-500/45 text-amber-300 cream:bg-[#FEF3C7] cream:border-[#FCD34D] cream:text-[#92400E] neon-green:bg-amber-500/15 neon-green:border-amber-400/45 neon-green:text-amber-300';
                        } else if (tel?.lastStatus === 'error' && tel.errorsToday > 0 && tel.successToday === 0) {
                          healthLabel = 'Hatalı';
                          healthBadgeClass =
                            'bg-rose-500/15 border-rose-500/45 text-rose-300 cream:bg-[#FEE2E2] cream:border-[#FCA5A5] cream:text-[#991B1B] neon-green:bg-rose-500/15 neon-green:border-rose-400/45 neon-green:text-rose-300';
                        } else if (liveTest?.ok || (tel && tel.requestsToday > 0)) {
                          healthLabel = 'Hazır';
                          healthBadgeClass =
                            'bg-emerald-500/15 border-emerald-500/45 text-emerald-300 cream:bg-[#DCFCE7] cream:border-[#86EFAC] cream:text-[#166534] neon-green:bg-[#00E676]/15 neon-green:border-[#00E676]/45 neon-green:text-[#00E676]';
                        }

                        const reqCount = tel?.requestsToday ?? 0;
                        const errCount = tel?.errorsToday ?? 0;
                        const avgLatencyLabel = formatTelemetryLatency(tel?.avgLatencyMs);
                        const lastModelLabel = tel?.lastModel || '';
                        const usagePct = Math.min(
                          100,
                          Math.round((reqCount / DAILY_REFERENCE_REQUEST_LIMIT) * 100)
                        );
                        const usageBarFillClass =
                          healthLabel === 'Kota Doldu' || usagePct >= 100
                            ? 'bg-rose-500 cream:bg-[#DC2626]'
                            : usagePct >= 75 || healthLabel.startsWith('Soğumada')
                            ? 'bg-amber-500 cream:bg-[#D97706]'
                            : 'bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] cream:bg-[#7C3AED] neon-green:from-[#00E676] neon-green:to-[#2DD4BF]';

                        const latestErrorSummary =
                          (liveTest && !liveTest.ok && liveTest.detail) ||
                          (entry.status === 'invalid' ? entry.invalidReason : '') ||
                          tel?.lastErrorText ||
                          '';

                        return (
                          <li
                            key={entry.id || String(idx)}
                            className={`px-2.5 py-2.5 rounded-xl border text-xs space-y-2 ${
                              isOledTheme
                                ? 'bg-[#0E0D17] border-[#1E1A2D]'
                                : 'bg-[#12101E] cream:bg-[#FFFFFF] neon-green:bg-[#0E1713] border-[#2A2442]/80 cream:border-[#E2D8C8] neon-green:border-[#00E676]/20'
                            }`}
                          >
                            {/* Top Row: Key index, masked key, Check & Delete actions */}
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex-1 flex items-center gap-2">
                                <span className="text-[10px] font-semibold text-[#64748B] cream:text-[#8C7F73] neon-green:text-[#8AA696] tabular-nums shrink-0">
                                  #{idx + 1}
                                </span>
                                <span className="text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC] font-mono text-[11px] truncate">
                                  {entry.masked || '••••'}
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={isTesting || testingAllKeys}
                                  onClick={() => entry.id && void handleTestSingleKey(entry.id)}
                                  title="Google Gemini API ile bağlantıyı doğrula"
                                  className="min-h-[28px] px-2 rounded-lg bg-[#8B5CF6]/15 hover:bg-[#8B5CF6]/25 cream:bg-[#7C3AED]/10 cream:hover:bg-[#7C3AED]/18 border border-[#8B5CF6]/40 cream:border-[#7C3AED]/35 disabled:opacity-50 text-[10px] font-semibold text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#00E676] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                                >
                                  {isTesting ? (
                                    <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <span>Kontrol Et</span>
                                  )}
                                </button>

                                <button
                                  type="button"
                                  aria-label={`Anahtar #${idx + 1} sil`}
                                  title="Anahtarı sil"
                                  onClick={() => {
                                    if (!entry.id) return;
                                    removeLocalGeminiKey(entry.id);
                                    setKeyTestResults((prev) => {
                                      const next = { ...prev };
                                      delete next[entry.id];
                                      return next;
                                    });
                                  }}
                                  className="min-h-[28px] min-w-[28px] rounded-lg bg-[#1A172B] cream:bg-[#F3EDE2] neon-green:bg-[#13201A] hover:bg-red-500/20 cream:hover:bg-[#FEE2E2] text-[#94A3B8] cream:text-[#6B6056] hover:text-red-300 cream:hover:text-[#991B1B] inline-flex items-center justify-center transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              </div>
                            </div>

                            {/* Compact Health Row: Status Badge + Metrics + Thin Daily Usage Bar */}
                            <div className="pt-1.5 border-t border-[#2A2442]/50 cream:border-[#EFE7DA] neon-green:border-[#00E676]/15 space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                                <span
                                  title={
                                    entry.status === 'daily_exhausted'
                                      ? `Kota Dolu (429) · ${entry.dailyResetLabel || '11:00 TRT'}`
                                      : latestErrorSummary || healthLabel
                                  }
                                  className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold whitespace-nowrap ${healthBadgeClass}`}
                                >
                                  {healthLabel}
                                </span>

                                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] tabular-nums text-[#94A3B8] cream:text-[#6B6056] neon-green:text-[#8AA696]">
                                  <span>
                                    İstek:{' '}
                                    <strong className="text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                                      {reqCount}
                                    </strong>
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    Hata:{' '}
                                    <strong
                                      className={
                                        errCount > 0
                                          ? 'text-rose-300 cream:text-[#991B1B]'
                                          : 'text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]'
                                      }
                                    >
                                      {errCount}
                                    </strong>
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    Gecikme:{' '}
                                    <strong className="text-[#E2E8F0] cream:text-[#241E1A] neon-green:text-[#E8F3EC]">
                                      {avgLatencyLabel === '—' ? '—' : `~${avgLatencyLabel}`}
                                    </strong>
                                  </span>
                                  {lastModelLabel && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span
                                        title={`Son kullanılan model: ${lastModelLabel}`}
                                        className="max-w-[118px] truncate text-[#C4B5FD] cream:text-[#6D28D9] neon-green:text-[#2DD4BF] font-medium"
                                      >
                                        {lastModelLabel}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              {/* Thin Usage Bar (Honest Local Daily Tracking) */}
                              <div className="space-y-1">
                                <div
                                  title={`Yerel günlük takip: ${reqCount}/${DAILY_REFERENCE_REQUEST_LIMIT} referans istek`}
                                  className="w-full h-1.5 rounded-full bg-[#09080E] cream:bg-[#EFE7DA] neon-green:bg-[#070C0A] border border-[#2A2442]/60 cream:border-[#E2D8C8] neon-green:border-[#00E676]/18 overflow-hidden"
                                >
                                  <div
                                    className={`h-full rounded-full transition-all duration-300 ${usageBarFillClass}`}
                                    style={{
                                      width: reqCount > 0 ? `${Math.max(4, usagePct)}%` : '0%'
                                    }}
                                  />
                                </div>
                                <div className="flex items-center justify-between gap-2 text-[9.5px] text-[#64748B] cream:text-[#8C7F73] neon-green:text-[#8AA696]/85 tabular-nums">
                                  <span>Yerel günlük takip</span>
                                  <span>
                                    {reqCount}/{DAILY_REFERENCE_REQUEST_LIMIT}
                                    {tel && tel.estimatedTokens > 0
                                      ? ` · ~${formatCompactTokens(tel.estimatedTokens)} token`
                                      : ''}
                                  </span>
                                </div>
                              </div>

                              {latestErrorSummary && (
                                <div
                                  title={latestErrorSummary}
                                  className="text-[10px] text-rose-300/95 cream:text-[#991B1B] neon-green:text-rose-300 truncate"
                                >
                                  {latestErrorSummary}
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={testingAllKeys}
                        onClick={() => void handleTestAllKeys()}
                        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#8B5CF6]/18 hover:bg-[#8B5CF6]/28 border border-[#8B5CF6]/45 disabled:opacity-50 text-xs font-semibold text-[#E2E8F0] inline-flex items-center justify-center gap-1.5"
                      >
                        {testingAllKeys ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#C4B5FD]" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[#C4B5FD]" />
                        )}
                        <span>{testingAllKeys ? 'Kontrol Ediliyor...' : 'Kontrol Et'}</span>
                      </button>

                      {hasNonActiveLocalKeys && (
                        <button
                          type="button"
                          onClick={() => {
                            resetLocalGeminiKeyStatuses();
                            clearTelemetryStatuses();
                            setLocalKeyPool(safeGetLocalKeyPoolSnapshot());
                            setTelemetryMap(getAllKeyTelemetry());
                            setTelemetryNowMs(Date.now());
                            setKeyTestResults({});
                            setKeyFeedback({
                              message: 'Tüm yerel anahtarların kota durumları sıfırlandı.',
                              isError: false
                            });
                          }}
                          className="min-h-[36px] flex-1 px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-1.5"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[#A855F7]" />
                          <span>Kota Durumlarını Sıfırla</span>
                        </button>
                      )}

                      {!confirmClearKeys ? (
                        <button
                          type="button"
                          onClick={() => setConfirmClearKeys(true)}
                          className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-red-500/15 border border-[#2A2442] hover:border-red-500/40 text-xs font-medium text-red-300 inline-flex items-center justify-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Tümünü Temizle</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            clearAllLocalGeminiKeys();
                            setKeyTestResults({});
                            setConfirmClearKeys(false);
                            setKeyFeedback({
                              message: 'Tüm yerel anahtarlar temizlendi.',
                              isError: false
                            });
                          }}
                          className="min-h-[36px] px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5"
                        >
                          <span>Silmeyi Onayla</span>
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-[#94A3B8] leading-snug bg-[#12101E] border border-[#2A2442]/70 rounded-lg px-3 py-2">
                    Henüz yerel Gemini API anahtarı eklenmedi. Günlük kotası dolan anahtarlar saat
                    11:00 (TRT) sıfırlanmasına kadar otomatik olarak atlanır.
                  </p>
                )}
              </div>

              {/* Server Gemini API Key Pool Status (Fallback / Shared) */}
              <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0]">
                    <Database className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                    <span>Sunucu Havuzu (Varsayılan Yedek)</span>
                  </div>
                  {safeServerPool && (
                    <span className="text-[11px] text-[#C4B5FD] tabular-nums">
                      {safeServerPool.availableKeys}/{safeServerPool.totalKeys} hazır
                    </span>
                  )}
                </div>

                {safeServerPoolKeys.length > 0 ? (
                  <ul className="space-y-1.5">
                    {safeServerPoolKeys.map((entry, idx) => {
                      if (!entry) return null;
                      const statusLabel =
                        entry.status === 'active'
                          ? 'Aktif'
                          : entry.status === 'rate_limited'
                          ? `Kota Doldu (${entry.cooldownRemainingSec || 0}s)`
                          : 'Beklemede';
                      const badgeClass =
                        entry.status === 'active'
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : entry.status === 'rate_limited'
                          ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                          : 'bg-[#8B5CF6]/15 border-[#8B5CF6]/35 text-[#C4B5FD]';
                      return (
                        <li
                          key={entry.id || String(idx)}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#12101E] border border-[#2A2442]/80 text-xs"
                        >
                          <span className="text-[#E2E8F0] font-medium truncate">
                            {entry.label || `Anahtar #${idx + 1}`}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold whitespace-nowrap ${badgeClass}`}
                          >
                            {statusLabel}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-[11px] text-[#94A3B8] leading-snug">
                    Sunucu tarafında tanımlı yedek anahtar yok. Yerel anahtarlarınız kullanılır.
                  </p>
                )}

                {safeServerPoolKeys.some((k) => k && k.status === 'rate_limited') && (
                  <button
                    type="button"
                    disabled={resettingPool}
                    onClick={() => void handleResetPoolLimits()}
                    className="min-h-[36px] w-full px-3 py-1.5 rounded-xl bg-[#1A172B] hover:bg-[#231F3A] border border-[#2A2442] text-xs font-medium text-[#E2E8F0] inline-flex items-center justify-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${resettingPool ? 'animate-spin' : ''}`} />
                    <span>Sunucu Havuzunu Sıfırla</span>
                  </button>
                )}
              </div>

              {/* Active/Paused Translation Status Shortcut inside API Tab */}
              {safeTranslationJob &&
                (safeTranslationJob.status === 'paused' ||
                  safeTranslationJob.status === 'translating') && (
                  <div className="rounded-xl bg-[#0D0B16]/85 border border-[#2A2442] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0]">
                        <Languages className="w-3.5 h-3.5 text-[#A855F7]" aria-hidden="true" />
                        <span>Bekleyen Çeviri İşi</span>
                      </div>
                      <span className="text-[11px] text-[#C4B5FD] tabular-nums">
                        {safeTranslationJob.done ?? 0}/{safeTranslationJob.total ?? 0} bölüm
                      </span>
                    </div>
                    <div className="text-xs text-[#94A3B8] truncate">
                      {safeTranslationJob.bookTitle || 'Adsız Kitap'}
                    </div>
                    {safeTranslationJob.status === 'paused' && onResumeTranslation && (
                      <button
                        type="button"
                        onClick={() => {
                          onResumeTranslation(safeTranslationJob.bookId);
                          onClose();
                        }}
                        className="min-h-[38px] w-full px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#8B5CF6] to-[#A855F7] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Çeviriye Kaldığı Yerden Devam Et</span>
                      </button>
                    )}
                  </div>
                )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
