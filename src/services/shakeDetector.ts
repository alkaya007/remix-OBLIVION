export type ShakeSensitivity = 'low' | 'normal' | 'high';

export interface ShakeSettings {
  enabled: boolean;
  sensitivity: ShakeSensitivity;
}

const SHAKE_SETTINGS_STORAGE_KEY = 'oblivion_tts_shake_settings_v1';
const GRAVITY_MS2 = 9.81;
const PEAK_WINDOW_MS = 600;
const MIN_PEAK_SEPARATION_MS = 100;
const TRIGGER_COOLDOWN_MS = 2500;

const SENSITIVITY_THRESHOLDS_MS2: Record<ShakeSensitivity, number> = {
  high: 11,
  normal: 15,
  low: 20
};

type SettingsListener = () => void;
const settingsListeners = new Set<SettingsListener>();

let cachedShakeSettings: ShakeSettings | null = null;
let storageSyncBound = false;

function ensureShakeStorageSync(): void {
  if (storageSyncBound || typeof window === 'undefined') return;
  storageSyncBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === SHAKE_SETTINGS_STORAGE_KEY) {
      cachedShakeSettings = null;
    }
  });
}

function normalizeSensitivity(raw: unknown): ShakeSensitivity {
  if (raw === 'low' || raw === 'normal' || raw === 'high') {
    return raw;
  }
  return 'normal';
}

function readShakeSettingsFromStorage(): ShakeSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { enabled: true, sensitivity: 'normal' };
    }
    const raw = window.localStorage.getItem(SHAKE_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { enabled: true, sensitivity: 'normal' };
    }
    const parsed = JSON.parse(raw) as Partial<ShakeSettings>;
    return {
      enabled: typeof parsed?.enabled === 'boolean' ? parsed.enabled : true,
      sensitivity: normalizeSensitivity(parsed?.sensitivity)
    };
  } catch {
    return { enabled: true, sensitivity: 'normal' };
  }
}

function getCachedShakeSettingsInternal(): ShakeSettings {
  ensureShakeStorageSync();
  if (cachedShakeSettings === null) {
    cachedShakeSettings = readShakeSettingsFromStorage();
  }
  return cachedShakeSettings;
}

export function getShakeSettings(): ShakeSettings {
  return { ...getCachedShakeSettingsInternal() };
}

export function saveShakeSettings(patch: Partial<ShakeSettings>): ShakeSettings {
  const current = getCachedShakeSettingsInternal();
  const next: ShakeSettings = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    sensitivity:
      patch.sensitivity !== undefined
        ? normalizeSensitivity(patch.sensitivity)
        : current.sensitivity
  };

  cachedShakeSettings = next;

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SHAKE_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage quota or private mode errors
  }

  if (!next.enabled) {
    stopShakeListener();
  }

  settingsListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Never propagate subscriber errors
    }
  });

  return { ...next };
}

export function subscribeShakeSettings(listener: SettingsListener): () => void {
  settingsListeners.add(listener);
  return () => {
    settingsListeners.delete(listener);
  };
}

export function isDeviceMotionSupported(): boolean {
  try {
    return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
  } catch {
    return false;
  }
}

/**
 * Requests DeviceMotion permission on iOS 13+ Safari when triggered from a user gesture.
 * Resolves true silently on Android/Chrome/Desktop where explicit permission is not required.
 */
export async function requestDeviceMotionPermissionIfNeeded(): Promise<boolean> {
  try {
    if (!isDeviceMotionSupported()) return false;
    const dme = window.DeviceMotionEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof dme?.requestPermission === 'function') {
      const result = await dme.requestPermission();
      return result === 'granted';
    }
    return true;
  } catch {
    return false;
  }
}

let activeMotionHandler: ((event: DeviceMotionEvent) => void) | null = null;
let lastTriggerAt = 0;

function computeNetAcceleration(event: DeviceMotionEvent): number {
  const linear = event.acceleration;
  if (
    linear &&
    (typeof linear.x === 'number' ||
      typeof linear.y === 'number' ||
      typeof linear.z === 'number')
  ) {
    const ax = typeof linear.x === 'number' && Number.isFinite(linear.x) ? linear.x : 0;
    const ay = typeof linear.y === 'number' && Number.isFinite(linear.y) ? linear.y : 0;
    const az = typeof linear.z === 'number' && Number.isFinite(linear.z) ? linear.z : 0;
    return Math.hypot(ax, ay, az);
  }

  const withGravity = event.accelerationIncludingGravity;
  if (
    withGravity &&
    (typeof withGravity.x === 'number' ||
      typeof withGravity.y === 'number' ||
      typeof withGravity.z === 'number')
  ) {
    const gx =
      typeof withGravity.x === 'number' && Number.isFinite(withGravity.x) ? withGravity.x : 0;
    const gy =
      typeof withGravity.y === 'number' && Number.isFinite(withGravity.y) ? withGravity.y : 0;
    const gz =
      typeof withGravity.z === 'number' && Number.isFinite(withGravity.z) ? withGravity.z : 0;
    return Math.abs(Math.hypot(gx, gy, gz) - GRAVITY_MS2);
  }

  return 0;
}

export function isShakeListenerActive(): boolean {
  return activeMotionHandler !== null;
}

/**
 * Battery-friendly on-demand shake listener.
 * Attaches `devicemotion` only while active, requires >= 2 distinct peaks within 600ms
 * to reject bed rolls/bumps, enforces a 2500ms cooldown, and gives subtle double-vibe feedback.
 */
export function startShakeListener(onShake: () => void): boolean {
  try {
    stopShakeListener();
    if (!isDeviceMotionSupported()) return false;
    const settings = getCachedShakeSettingsInternal();
    if (!settings.enabled) return false;

    const peakTimestamps: number[] = [];

    const handler = (event: DeviceMotionEvent) => {
      try {
        const now = Date.now();
        if (now - lastTriggerAt < TRIGGER_COOLDOWN_MS) {
          return;
        }

        const currentSettings = getCachedShakeSettingsInternal();
        if (!currentSettings.enabled) {
          stopShakeListener();
          return;
        }

        const threshold = SENSITIVITY_THRESHOLDS_MS2[currentSettings.sensitivity];
        const netAccel = computeNetAcceleration(event);
        if (netAccel < threshold) {
          return;
        }

        // Discard stale peaks older than 600ms
        while (peakTimestamps.length > 0 && now - peakTimestamps[0] > PEAK_WINDOW_MS) {
          peakTimestamps.shift();
        }

        // Require small separation so a single bump sampled at 60Hz does not count as 2 peaks
        const prevPeak = peakTimestamps[peakTimestamps.length - 1];
        if (prevPeak !== undefined && now - prevPeak < MIN_PEAK_SEPARATION_MS) {
          return;
        }

        peakTimestamps.push(now);

        if (peakTimestamps.length >= 2) {
          peakTimestamps.length = 0;
          lastTriggerAt = now;
          try {
            navigator.vibrate?.([70, 50, 70]);
          } catch {
            // Ignore vibration errors in unsupported browsers
          }
          try {
            onShake();
          } catch {
            // Callback errors must never break the motion handler or TTS
          }
        }
      } catch {
        // Complete fault isolation
      }
    };

    activeMotionHandler = handler;
    window.addEventListener('devicemotion', handler, { passive: true });
    return true;
  } catch {
    activeMotionHandler = null;
    return false;
  }
}

export function stopShakeListener(): void {
  try {
    if (activeMotionHandler && typeof window !== 'undefined') {
      window.removeEventListener('devicemotion', activeMotionHandler);
    }
  } catch {
    // Ignore cleanup errors
  } finally {
    activeMotionHandler = null;
  }
}
