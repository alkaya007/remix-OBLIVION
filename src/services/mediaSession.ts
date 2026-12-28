export interface MediaSessionMetadataInput {
  title: string;
  artist: string;
  album?: string;
  coverSrc?: string | null;
  suppressArtwork?: boolean;
}

export interface MediaSessionPositionInput {
  duration: number;
  position: number;
  playbackRate?: number;
}

export interface MediaSessionActionHandlers {
  onPlay?: () => void;
  onPause?: () => void;
  onStop?: () => void;
  onNextTrack?: () => void;
  onPreviousTrack?: () => void;
  onSeekForward?: (offsetSec?: number) => void;
  onSeekBackward?: (offsetSec?: number) => void;
  onSeekTo?: (seekTimeSec: number) => void;
  isCurrentlyPlaying?: () => boolean;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

function resolveAbsoluteUrl(src: string): string {
  if (!src) return '';
  if (
    src.startsWith('http://') ||
    src.startsWith('https://') ||
    src.startsWith('data:') ||
    src.startsWith('blob:')
  ) {
    return src;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      return new URL(src, window.location.origin).href;
    } catch {
      return src;
    }
  }
  return src;
}

const CHAPTER_TRANSITION_FAILSAFE_MS = 20_000;

class MediaSessionManager {
  private wakeLockSentinel: WakeLockSentinelLike | null = null;
  private visibilityListenerBound = false;

  private handlers: MediaSessionActionHandlers = {};
  private tickListeners = new Set<() => void>();
  private tickTimerId: number | null = null;
  private currentPlaybackState: 'playing' | 'paused' | 'none' = 'none';
  private transitioningChapter = false;
  private transitioningChapterTimerId: number | null = null;
  private lastMetadata: MediaSessionMetadataInput | null = null;
  private lastAppliedMetadataSignature: string | null = null;
  private lastPositionState: MediaSessionPositionInput | null = null;
  private lastAvrcpAction: 'play' | 'pause' | null = null;
  private lastAvrcpActionAt = 0;
  private lastRealPauseAt = 0;

  private clearTransitionFailsafeTimer(): void {
    if (this.transitioningChapterTimerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.transitioningChapterTimerId);
      this.transitioningChapterTimerId = null;
    }
  }

  private startTickTimer(): void {
    if (typeof window === 'undefined' || this.tickTimerId !== null) return;
    this.tickTimerId = window.setInterval(() => {
      if (this.currentPlaybackState !== 'playing' && !this.transitioningChapter) {
        this.stopTickTimer();
        return;
      }
      this.emitKeepAliveTicks();
    }, 1000);
  }

  private stopTickTimer(): void {
    if (this.tickTimerId !== null && typeof window !== 'undefined') {
      window.clearInterval(this.tickTimerId);
      this.tickTimerId = null;
    }
  }

  reinforcePlayingState(): void {
    if (this.currentPlaybackState !== 'playing' && !this.transitioningChapter) return;
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // Ignore
      }
    }
  }

  private bindVisibilityListener(): void {
    if (this.visibilityListenerBound || typeof document === 'undefined') return;
    this.visibilityListenerBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        // Wake Lock is strictly optional for keeping the screen on while visible, not for background playback
        this.releaseWakeLock();
      } else if (
        document.visibilityState === 'visible' &&
        this.currentPlaybackState === 'playing'
      ) {
        void this.acquireWakeLock();
      }

      if (
        this.currentPlaybackState !== 'playing' &&
        this.currentPlaybackState !== 'paused' &&
        !this.transitioningChapter
      ) {
        return;
      }

      this.registerMediaSessionHandlers();
      if (this.lastMetadata && typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        if (navigator.mediaSession.metadata === null) {
          this.updateMetadata(this.lastMetadata);
        }
      }
      if (this.currentPlaybackState === 'playing' || this.transitioningChapter) {
        this.reinforcePlayingState();
      } else if (this.currentPlaybackState === 'paused') {
        if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
          try {
            navigator.mediaSession.playbackState = 'paused';
          } catch {
            // Ignore
          }
        }
      }
      if (this.lastPositionState) {
        this.updatePositionState(this.lastPositionState);
      }
      if (this.currentPlaybackState === 'playing' || this.transitioningChapter) {
        this.emitKeepAliveTicks();
      }
    });
  }

  private async acquireWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;
    if (this.wakeLockSentinel && !this.wakeLockSentinel.released) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      if (
        this.currentPlaybackState !== 'playing' ||
        (typeof document !== 'undefined' && document.visibilityState !== 'visible')
      ) {
        await sentinel.release().catch(() => {});
        return;
      }
      sentinel.addEventListener?.('release', () => {
        if (this.wakeLockSentinel === sentinel) {
          this.wakeLockSentinel = null;
        }
      });
      this.wakeLockSentinel = sentinel;
    } catch {
      // WakeLock is optional and may be unavailable in low-battery mode
    }
  }

  private releaseWakeLock(): void {
    const sentinel = this.wakeLockSentinel;
    this.wakeLockSentinel = null;
    if (sentinel && !sentinel.released) {
      void sentinel.release().catch(() => {});
    }
  }

  private emitKeepAliveTicks(): void {
    for (const listener of this.tickListeners) {
      try {
        listener();
      } catch {
        // Ignore listener errors
      }
    }
  }

  private registerMediaSessionHandlers(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const ms = navigator.mediaSession;
    const bind = (
      action: MediaSessionAction,
      fn: (details: MediaSessionActionDetails) => void
    ) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // Unsupported MediaSessionAction in this browser
      }
    };

    // Always keep core AVRCP / lock-screen handlers registered (never set to null)
    // so Android Bluetooth headsets never lose command routing during transitions, pauses, or wake checks.
    // Single-button Bluetooth headsets often send 'pause' instead of 'play' when resuming from pause:
    // if already paused and >= 500ms has elapsed since the real pause, route directly to onPlay()!
    const isEffectivelyPlayingNow = (): boolean => {
      if (this.handlers.isCurrentlyPlaying) {
        try {
          return Boolean(this.handlers.isCurrentlyPlaying());
        } catch {
          return this.currentPlaybackState === 'playing';
        }
      }
      return this.currentPlaybackState === 'playing';
    };

    bind('play', () => {
      const now = Date.now();
      const currentlyPlaying = isEffectivelyPlayingNow();
      if (
        currentlyPlaying &&
        this.lastAvrcpAction === 'play' &&
        now - this.lastAvrcpActionAt < 120
      ) {
        return;
      }
      this.lastAvrcpAction = 'play';
      this.lastAvrcpActionAt = now;
      this.handlers.onPlay?.();
    });
    bind('pause', () => {
      const now = Date.now();
      const currentlyPlaying = isEffectivelyPlayingNow();
      if (!currentlyPlaying) {
        // Already paused: if >= 500ms since last real pause, this is a single-button headset toggle-resume!
        if (now - this.lastRealPauseAt >= 500) {
          this.lastAvrcpAction = 'play';
          this.lastAvrcpActionAt = now;
          this.handlers.onPlay?.();
        }
        return;
      }
      this.lastRealPauseAt = now;
      this.lastAvrcpAction = 'pause';
      this.lastAvrcpActionAt = now;
      this.handlers.onPause?.();
    });
    bind('stop', () => {
      if (this.transitioningChapter) return;
      this.handlers.onStop?.();
    });
    bind('nexttrack', () => {
      this.handlers.onNextTrack?.();
    });
    bind('previoustrack', () => {
      this.handlers.onPreviousTrack?.();
    });
    bind('seekforward', (details) => {
      this.handlers.onSeekForward?.(details?.seekOffset);
    });
    bind('seekbackward', (details) => {
      this.handlers.onSeekBackward?.(details?.seekOffset);
    });
    bind('seekto', (details) => {
      if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        this.handlers.onSeekTo?.(details.seekTime);
      }
    });
  }

  /**
   * Call synchronously inside any Play/Resume user click handler before audio.play()
   * so MediaSession metadata, handlers, and playbackState are ready up front.
   */
  primePlayback(): void {
    this.bindVisibilityListener();
    this.registerMediaSessionHandlers();
    if (this.lastMetadata) {
      this.updateMetadata(this.lastMetadata);
    } else {
      this.updateMetadata({
        title: 'OBLIVION',
        artist: 'Sesli Okuma',
        album: 'OBLIVION'
      });
    }
    if (this.lastPositionState) {
      this.updatePositionState(this.lastPositionState);
    }
  }

  beginChapterTransition(): void {
    this.transitioningChapter = true;
    this.clearTransitionFailsafeTimer();
    if (typeof window !== 'undefined') {
      this.transitioningChapterTimerId = window.setTimeout(() => {
        this.transitioningChapterTimerId = null;
        this.transitioningChapter = false;
        if (this.currentPlaybackState !== 'playing') {
          this.stopTickTimer();
        }
      }, CHAPTER_TRANSITION_FAILSAFE_MS);
    }
    this.startTickTimer();
    this.registerMediaSessionHandlers();
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = 'playing';
      } catch {
        // Ignore
      }
    }
  }

  isTransitioningChapter(): boolean {
    return this.transitioningChapter;
  }

  endChapterTransition(
    stillPlaying: boolean,
    fallbackState: 'paused' | 'none' = 'none'
  ): void {
    this.clearTransitionFailsafeTimer();
    this.transitioningChapter = false;
    if (!stillPlaying) {
      if (fallbackState === 'paused' || this.currentPlaybackState === 'paused') {
        this.setPlaybackState('paused');
      } else {
        this.setPlaybackState('none');
      }
    }
  }

  addKeepAliveTickListener(listener: () => void): () => void {
    this.tickListeners.add(listener);
    return () => {
      this.tickListeners.delete(listener);
    };
  }

  setHandlers(handlers: MediaSessionActionHandlers): void {
    this.handlers = handlers;
    this.bindVisibilityListener();
    this.registerMediaSessionHandlers();
  }

  updateMetadata(meta: MediaSessionMetadataInput): void {
    this.lastMetadata = meta;
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof MediaMetadata === 'undefined'
    ) {
      return;
    }

    const normTitle = meta.title || 'OBLIVION';
    const normArtist = meta.artist || 'Sesli Okuma';
    const normAlbum = meta.suppressArtwork ? (meta.album ?? '') : meta.album || 'OBLIVION';
    const normCover = meta.suppressArtwork ? '' : meta.coverSrc || '';
    const signature = JSON.stringify([
      normTitle,
      normArtist,
      normAlbum,
      normCover,
      Boolean(meta.suppressArtwork)
    ]);

    if (this.lastAppliedMetadataSignature === signature && navigator.mediaSession.metadata !== null) {
      return;
    }

    const artwork: MediaImage[] = [];

    if (!meta.suppressArtwork) {
      const icon192 = resolveAbsoluteUrl('/icon-192.png');
      const icon512 = resolveAbsoluteUrl('/icon-512.png');

      if (normCover && !normCover.includes('/assets/aistudio/')) {
        const resolvedCover = resolveAbsoluteUrl(normCover);
        if (resolvedCover && !resolvedCover.includes('/assets/aistudio/')) {
          const entry: MediaImage = {
            src: resolvedCover,
            sizes: '512x512'
          };
          if (resolvedCover.startsWith('data:image/jpeg') || /\.jpe?g(\?|$)/i.test(resolvedCover)) {
            entry.type = 'image/jpeg';
          } else if (resolvedCover.startsWith('data:image/png') || /\.png(\?|$)/i.test(resolvedCover)) {
            entry.type = 'image/png';
          } else if (resolvedCover.startsWith('data:image/webp') || /\.webp(\?|$)/i.test(resolvedCover)) {
            entry.type = 'image/webp';
          }
          artwork.push(entry);
        }
      }

      if (!artwork.some((a) => a.src === icon512)) {
        artwork.push({ src: icon512, sizes: '512x512', type: 'image/png' });
      }
      if (!artwork.some((a) => a.src === icon192)) {
        artwork.push({ src: icon192, sizes: '192x192', type: 'image/png' });
      }
    }

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: normTitle,
        artist: normArtist,
        album: normAlbum,
        artwork
      });
      this.lastAppliedMetadataSignature = signature;
    } catch {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: normTitle,
          artist: normArtist,
          album: normAlbum,
          artwork: []
        });
        this.lastAppliedMetadataSignature = signature;
      } catch {
        // Ignore on unsupported browsers
      }
    }
  }

  updatePositionState(input: MediaSessionPositionInput): void {
    const duration = input.duration;
    const rawPosition = input.position;
    if (
      !Number.isFinite(duration) ||
      duration <= 0 ||
      !Number.isFinite(rawPosition)
    ) {
      return;
    }

    const position = Math.max(0, Math.min(duration, rawPosition));
    const playbackRate =
      typeof input.playbackRate === 'number' &&
      Number.isFinite(input.playbackRate) &&
      input.playbackRate > 0
        ? input.playbackRate
        : 1;

    const normalized: MediaSessionPositionInput = {
      duration,
      position,
      playbackRate
    };
    this.lastPositionState = normalized;

    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }

    try {
      navigator.mediaSession.setPositionState(normalized);
    } catch {
      // Ignore on browsers that don't support setPositionState or reject transient values
    }
  }

  setPlaybackState(state: 'playing' | 'paused' | 'none'): void {
    if (state === 'none' && this.transitioningChapter) {
      // Keep audio focus and Media Notification alive across async chapter transitions
      return;
    }

    const prevState = this.currentPlaybackState;
    this.currentPlaybackState = state;
    this.bindVisibilityListener();

    if (state === 'playing') {
      // Do NOT clear transitioningChapter here: bridge, wake_check, and wake_confirm also call
      // setPlaybackState('playing') during chapter handoffs. Only genuine speech start calls
      // endChapterTransition(true) (or pause/stop/20s failsafe clears it).
      this.registerMediaSessionHandlers();
      if (this.lastMetadata) {
        this.updateMetadata(this.lastMetadata);
      } else {
        this.updateMetadata({
          title: 'OBLIVION',
          artist: 'Sesli Okuma',
          album: 'OBLIVION'
        });
      }
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'playing';
        } catch {
          // Ignore
        }
      }
      if (this.lastPositionState) {
        this.updatePositionState(this.lastPositionState);
      } else {
        this.updatePositionState({ duration: 20, position: 0, playbackRate: 1 });
      }
      this.startTickTimer();
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void this.acquireWakeLock();
      }
    } else if (state === 'paused') {
      if (prevState !== 'paused' || this.lastRealPauseAt === 0) {
        this.lastRealPauseAt = Date.now();
      }
      this.clearTransitionFailsafeTimer();
      this.transitioningChapter = false;
      this.registerMediaSessionHandlers();
      if (this.lastMetadata) {
        this.updateMetadata(this.lastMetadata);
      }
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'paused';
        } catch {
          // Ignore
        }
      }
      if (this.lastPositionState) {
        this.updatePositionState(this.lastPositionState);
      }
      this.stopTickTimer();
      this.releaseWakeLock();
    } else {
      this.clearTransitionFailsafeTimer();
      this.transitioningChapter = false;
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'none';
        } catch {
          // Ignore
        }
      }
      this.lastPositionState = null;
      this.stopTickTimer();
      this.releaseWakeLock();
    }
  }
}

export const FenrirMediaSession = new MediaSessionManager();
