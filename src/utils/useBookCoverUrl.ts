import { useCallback, useEffect, useState } from 'react';
import * as FenrirDB from '../services/db';
import type { Book } from '../types';

export interface BookCoverState {
  coverUrl: string | null;
  isLoading: boolean;
  isMissing: boolean;
  handleImageError: () => void;
}

const MAX_CACHED_COVERS = 120;
const coverUrlCache = new Map<string, string>();
const missingCoverIds = new Set<string>();
const inFlightCoverLoads = new Map<string, Promise<string | null>>();
const retriedAfterErrorIds = new Set<string>();
const cacheListenersByCoverId = new Map<string, Set<() => void>>();

let globalListenersInitialized = false;

function notifyCacheListeners(coverImageId?: string): void {
  if (coverImageId) {
    const listeners = cacheListenersByCoverId.get(coverImageId);
    if (!listeners) return;
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // Ignore subscriber error
      }
    });
    return;
  }

  cacheListenersByCoverId.forEach((listeners) => {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // Ignore subscriber error
      }
    });
  });
}

function setCachedCoverUrl(coverImageId: string, url: string): void {
  const existing = coverUrlCache.get(coverImageId);
  if (existing && existing !== url) {
    try {
      URL.revokeObjectURL(existing);
    } catch {
      // Ignore revoke errors
    }
  }
  coverUrlCache.delete(coverImageId);
  coverUrlCache.set(coverImageId, url);

  if (coverUrlCache.size > MAX_CACHED_COVERS) {
    const oldestKey = coverUrlCache.keys().next().value;
    if (oldestKey) {
      const oldestUrl = coverUrlCache.get(oldestKey);
      coverUrlCache.delete(oldestKey);
      if (oldestUrl) {
        try {
          URL.revokeObjectURL(oldestUrl);
        } catch {
          // Ignore revoke errors
        }
      }
    }
  }
}

export function invalidateBookCoverCache(bookId: string): void {
  const coverId = `cover_${bookId}`;
  const existing = coverUrlCache.get(coverId);
  if (existing) {
    coverUrlCache.delete(coverId);
    try {
      URL.revokeObjectURL(existing);
    } catch {
      // Ignore revoke errors
    }
  }
  missingCoverIds.delete(coverId);
  retriedAfterErrorIds.delete(coverId);
  notifyCacheListeners(coverId);
}

function retryMissingCoversOnWake(): void {
  if (missingCoverIds.size === 0 && retriedAfterErrorIds.size === 0) return;
  missingCoverIds.clear();
  retriedAfterErrorIds.clear();
  notifyCacheListeners();
}

function ensureGlobalCoverListeners(): void {
  if (globalListenersInitialized) return;
  globalListenersInitialized = true;

  FenrirDB.subscribeBookCoverChanges((bookId) => {
    invalidateBookCoverCache(bookId);
  });

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        retryMissingCoversOnWake();
      }
    });
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pageshow', retryMissingCoversOnWake);
    window.addEventListener('focus', retryMissingCoversOnWake);
  }
}

async function fetchCoverUrlWithRetry(coverImageId: string): Promise<string | null> {
  const cached = coverUrlCache.get(coverImageId);
  if (cached) return cached;

  const existingLoad = inFlightCoverLoads.get(coverImageId);
  if (existingLoad) return existingLoad;

  const loadPromise = (async () => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const blob = await FenrirDB.getImageBlob(coverImageId);
        if (!blob || blob.size <= 0) {
          missingCoverIds.add(coverImageId);
          return null;
        }
        const objectUrl = URL.createObjectURL(blob);
        missingCoverIds.delete(coverImageId);
        setCachedCoverUrl(coverImageId, objectUrl);
        return objectUrl;
      } catch (err) {
        lastError = err;
        if (attempt === 0) {
          await new Promise((resolve) => window.setTimeout(resolve, 250));
        }
      }
    }

    if (lastError) {
      missingCoverIds.add(coverImageId);
    }
    return null;
  })().finally(() => {
    inFlightCoverLoads.delete(coverImageId);
    notifyCacheListeners(coverImageId);
  });

  inFlightCoverLoads.set(coverImageId, loadPromise);
  return loadPromise;
}

export function useBookCoverState(book: Book | null | undefined): BookCoverState {
  ensureGlobalCoverListeners();

  const externalCover =
    book && typeof book.cover === 'string' && !book.cover.startsWith('data:')
      ? book.cover
      : book && typeof book.coverImage === 'string' && !book.coverImage.startsWith('data:')
      ? book.coverImage
      : null;

  const coverImageId = book?.coverImageId || null;
  const legacyInlineCover =
    !coverImageId && book && typeof (book.coverImage || book.cover) === 'string'
      ? book.coverImage || book.cover || null
      : null;

  const [cacheRevision, setCacheRevision] = useState(0);
  const [externalFailed, setExternalFailed] = useState(false);

  useEffect(() => {
    setExternalFailed(false);
  }, [book?.id, externalCover, legacyInlineCover]);

  useEffect(() => {
    if (!coverImageId) return;
    const listener = () => {
      setCacheRevision((v) => v + 1);
    };
    let listeners = cacheListenersByCoverId.get(coverImageId);
    if (!listeners) {
      listeners = new Set();
      cacheListenersByCoverId.set(coverImageId, listeners);
    }
    listeners.add(listener);
    return () => {
      const currentListeners = cacheListenersByCoverId.get(coverImageId);
      if (!currentListeners) return;
      currentListeners.delete(listener);
      if (currentListeners.size === 0) {
        cacheListenersByCoverId.delete(coverImageId);
      }
    };
  }, [coverImageId]);

  useEffect(() => {
    if (!coverImageId) return;
    if (coverUrlCache.has(coverImageId) || missingCoverIds.has(coverImageId)) return;

    void fetchCoverUrlWithRetry(coverImageId);
  }, [coverImageId, cacheRevision]);

  const handleImageError = useCallback(() => {
    if (coverImageId) {
      const cached = coverUrlCache.get(coverImageId);
      if (cached) {
        coverUrlCache.delete(coverImageId);
        try {
          URL.revokeObjectURL(cached);
        } catch {
          // Ignore revoke errors
        }
      }

      if (!retriedAfterErrorIds.has(coverImageId)) {
        retriedAfterErrorIds.add(coverImageId);
        missingCoverIds.delete(coverImageId);
        void fetchCoverUrlWithRetry(coverImageId);
        return;
      }

      missingCoverIds.add(coverImageId);
      notifyCacheListeners(coverImageId);
      return;
    }

    setExternalFailed(true);
  }, [coverImageId]);

  if (coverImageId) {
    const cachedUrl = coverUrlCache.get(coverImageId) || null;
    if (cachedUrl) {
      return {
        coverUrl: cachedUrl,
        isLoading: false,
        isMissing: false,
        handleImageError
      };
    }

    const isMissing = missingCoverIds.has(coverImageId);
    if (isMissing && externalCover && !externalFailed) {
      return {
        coverUrl: externalCover,
        isLoading: false,
        isMissing: false,
        handleImageError
      };
    }

    return {
      coverUrl: null,
      isLoading: !isMissing,
      isMissing,
      handleImageError
    };
  }

  const directUrl = !externalFailed ? externalCover || legacyInlineCover || null : null;
  return {
    coverUrl: directUrl,
    isLoading: false,
    isMissing: !directUrl,
    handleImageError
  };
}

export function useBookCoverUrl(book: Book | null | undefined): string | null {
  return useBookCoverState(book).coverUrl;
}
