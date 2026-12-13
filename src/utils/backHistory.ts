import { useEffect, useRef } from 'react';

interface BackLayer {
  id: string;
  onBack: () => void;
}

const activeLayers: BackLayer[] = [];
let historyDepth = 0;
let pendingInternalPop = 0;
let reconcileScheduled = false;
let listenerBound = false;

function ensureRootHistoryState(): void {
  if (typeof window === 'undefined' || !window.history) return;
  try {
    const state = window.history.state as Record<string, unknown> | null;
    if (!state || state.__oblivionInitialized !== true) {
      window.history.replaceState(
        { ...(state && typeof state === 'object' ? state : {}), __oblivionInitialized: true, __oblivionDepth: 0 },
        ''
      );
    }
  } catch {
    // Ignore history replace errors in restricted frames
  }
}

function scheduleReconcile(): void {
  if (reconcileScheduled || typeof window === 'undefined') return;
  reconcileScheduled = true;
  queueMicrotask(() => {
    reconcileScheduled = false;
    reconcileHistoryNow();
  });
}

function reconcileHistoryNow(): void {
  if (typeof window === 'undefined' || !window.history) return;
  ensureRootHistoryState();

  const targetDepth = activeLayers.length;

  if (targetDepth > historyDepth) {
    while (historyDepth < targetDepth) {
      const layer = activeLayers[historyDepth];
      historyDepth++;
      try {
        window.history.pushState(
          {
            __oblivionInitialized: true,
            __oblivionDepth: historyDepth,
            __oblivionId: layer?.id || 'layer'
          },
          ''
        );
      } catch {
        break;
      }
    }
  } else if (targetDepth < historyDepth) {
    const delta = historyDepth - targetDepth;
    historyDepth = targetDepth;
    pendingInternalPop++;
    try {
      window.history.go(-delta);
    } catch {
      pendingInternalPop = Math.max(0, pendingInternalPop - 1);
    }
  }
}

function handlePopState(): void {
  if (pendingInternalPop > 0) {
    pendingInternalPop--;
    return;
  }

  historyDepth = Math.max(0, historyDepth - 1);

  if (activeLayers.length === 0) {
    return;
  }

  const topLayer = activeLayers.pop();
  if (!topLayer) return;

  try {
    topLayer.onBack();
  } catch (err) {
    console.warn('Back navigation handler error:', err);
  }
}

function ensurePopStateListener(): void {
  if (listenerBound || typeof window === 'undefined') return;
  listenerBound = true;
  ensureRootHistoryState();
  window.addEventListener('popstate', handlePopState);
}

function registerBackLayer(id: string, onBack: () => void): void {
  ensurePopStateListener();
  const existingIdx = activeLayers.findIndex((item) => item.id === id);
  if (existingIdx >= 0) {
    activeLayers[existingIdx].onBack = onBack;
    return;
  }
  activeLayers.push({ id, onBack });
  scheduleReconcile();
}

function unregisterBackLayer(id: string): void {
  const existingIdx = activeLayers.findIndex((item) => item.id === id);
  if (existingIdx < 0) return;
  activeLayers.splice(existingIdx, 1);
  scheduleReconcile();
}

export function useBackHistory(id: string, active: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) return;
    registerBackLayer(id, () => {
      onBackRef.current();
    });
    return () => {
      unregisterBackLayer(id);
    };
  }, [id, active]);
}
