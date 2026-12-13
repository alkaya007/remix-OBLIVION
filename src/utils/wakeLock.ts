interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

interface WakeLockApiLike {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>;
}

let activeRequested = false;
let sentinel: WakeLockSentinelLike | null = null;
let visibilityBound = false;
let acquiring = false;

async function tryAcquireScreenWakeLock(): Promise<void> {
  if (!activeRequested || acquiring) return;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  if (sentinel && sentinel.released === false) return;

  const navWakeLock =
    typeof navigator !== 'undefined'
      ? ((navigator as unknown as { wakeLock?: WakeLockApiLike }).wakeLock ?? null)
      : null;
  if (!navWakeLock || typeof navWakeLock.request !== 'function') return;

  acquiring = true;
  try {
    const acquired = await navWakeLock.request('screen');
    if (!activeRequested) {
      await acquired.release().catch(() => {});
      return;
    }
    sentinel = acquired;
    acquired.addEventListener?.('release', () => {
      if (sentinel === acquired) {
        sentinel = null;
      }
    });
  } catch {
    // Ignore Wake Lock failures (battery saver / unsupported browser)
  } finally {
    acquiring = false;
  }
}

async function releaseScreenWakeLock(): Promise<void> {
  if (!sentinel) return;
  const current = sentinel;
  sentinel = null;
  await current.release().catch(() => {});
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.visibilityState === 'visible' && activeRequested) {
    void tryAcquireScreenWakeLock();
  }
}

export function setDownloadWakeLockActive(active: boolean): void {
  activeRequested = active;

  if (typeof document !== 'undefined') {
    if (active && !visibilityBound) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      visibilityBound = true;
    } else if (!active && visibilityBound) {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      visibilityBound = false;
    }
  }

  if (active) {
    void tryAcquireScreenWakeLock();
  } else {
    void releaseScreenWakeLock();
  }
}

export function sleepAbortableOrVisible(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        finish();
      }
    };

    const timer = window.setTimeout(finish, ms);
    signal.addEventListener('abort', onAbort, { once: true });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
  });
}
