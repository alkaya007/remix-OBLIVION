export interface MediaSessionMetadataInput {
  title: string;
  artist: string;
  album?: string;
  coverSrc?: string | null;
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

class MediaSessionManager {
  private wakeLockSentinel: WakeLockSentinelLike | null = null;
  private visibilityListenerBound = false;

  private handlers: MediaSessionActionHandlers = {};
  private tickListeners = new Set<() => void>();
  private tickTimerId: number | null = null;
  private currentPlaybackState: 'playing' | 'paused' | 'none' = 'none';
  private transitioningChapter = false;
  private lastMetadata: MediaSessionMetadataInput | null = null;
  private lastAppliedMetadataSignature: string | null = null;
  private lastPositionState: MediaSessionPositionInput | null = null;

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

      if (this.currentPlaybackState !== 'playing' && !this.transitioningChapter) return;

      this.registerMediaSessionHandlers();
      this.reinforcePlayingState();
      if (this.lastPositionState) {
        this.updatePositionState(this.lastPositionState);
      }
      this.emitKeepAliveTicks();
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

  triggerKeepAliveTick(): void {
    this.emitKeepAliveTicks();
  }

  private registerMediaSessionHandlers(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const ms = navigator.mediaSession;
    const bind = (
      action: MediaSessionAction,
      fn: ((details: MediaSessionActionDetails) => void) | undefined
    ) => {
      try {
        ms.setActionHandler(action, fn || null);
      } catch {
        // Unsupported MediaSessionAction in this browser
      }
    };

    bind('play', this.handlers.onPlay ? () => this.handlers.onPlay?.() : undefined);
    bind('pause', this.handlers.onPause ? () => this.handlers.onPause?.() : undefined);
    bind('stop', this.handlers.onStop ? () => this.handlers.onStop?.() : undefined);
    bind('nexttrack', this.handlers.onNextTrack ? () => this.handlers.onNextTrack?.() : undefined);
    bind(
      'previoustrack',
      this.handlers.onPreviousTrack ? () => this.handlers.onPreviousTrack?.() : undefined
    );
    bind(
      'seekforward',
      this.handlers.onSeekForward
        ? (details) => this.handlers.onSeekForward?.(details?.seekOffset)
        : undefined
    );
    bind(
      'seekbackward',
      this.handlers.onSeekBackward
        ? (details) => this.handlers.onSeekBackward?.(details?.seekOffset)
        : undefined
    );
    bind(
      'seekto',
      this.handlers.onSeekTo
        ? (details) => {
            if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
              this.handlers.onSeekTo?.(details.seekTime);
            }
          }
        : undefined
    );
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

  endChapterTransition(stillPlaying: boolean): void {
    this.transitioningChapter = false;
    if (!stillPlaying && this.currentPlaybackState !== 'paused') {
      this.setPlaybackState('none');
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

  clearHandlers(): void {
    this.handlers = {};
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const actions: MediaSessionAction[] = [
      'play',
      'pause',
      'stop',
      'nexttrack',
      'previoustrack',
      'seekforward',
      'seekbackward',
      'seekto'
    ];
    for (const action of actions) {
      try {
        navigator.mediaSession.setActionHandler(action, null);
      } catch {
        // Ignore
      }
    }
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
    const normAlbum = meta.album || 'OBLIVION';
    const normCover = meta.coverSrc || '';
    const signature = JSON.stringify([normTitle, normArtist, normAlbum, normCover]);

    if (this.lastAppliedMetadataSignature === signature && navigator.mediaSession.metadata !== null) {
      return;
    }

    const icon192 = resolveAbsoluteUrl('/icon-192.png');
    const icon512 = resolveAbsoluteUrl('/icon-512.png');
    const artwork: MediaImage[] = [];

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
          artwork: [
            { src: icon512, sizes: '512x512', type: 'image/png' },
            { src: icon192, sizes: '192x192', type: 'image/png' }
          ]
        });
        this.lastAppliedMetadataSignature = signature;
      } catch {
        // Ignore on unsupported browsers
      }
    }
  }

  updatePositionState(input: MediaSessionPositionInput): void {
    if (
      this.transitioningChapter &&
      (!Number.isFinite(input.duration) || input.duration <= 0) &&
      this.lastPositionState &&
      this.lastPositionState.duration > 0
    ) {
      return;
    }
    this.lastPositionState = input;
    if (
      typeof navigator === 'undefined' ||
      !('mediaSession' in navigator) ||
      typeof navigator.mediaSession.setPositionState !== 'function'
    ) {
      return;
    }

    const duration = Math.max(1, Number.isFinite(input.duration) ? input.duration : 1);
    const position = Math.min(
      duration,
      Math.max(0, Number.isFinite(input.position) ? input.position : 0)
    );
    const playbackRate =
      typeof input.playbackRate === 'number' && input.playbackRate > 0 ? input.playbackRate : 1;

    try {
      navigator.mediaSession.setPositionState({
        duration,
        position,
        playbackRate
      });
    } catch {
      // Ignore on browsers that don't support setPositionState
    }
  }

  setPlaybackState(state: 'playing' | 'paused' | 'none'): void {
    if (state === 'none' && this.transitioningChapter) {
      // Keep audio focus and Media Notification alive across async chapter transitions
      return;
    }

    this.currentPlaybackState = state;
    this.bindVisibilityListener();

    if (state === 'playing') {
      this.transitioningChapter = false;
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
      this.transitioningChapter = false;
      this.registerMediaSessionHandlers();
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'paused';
        } catch {
          // Ignore
        }
      }
      this.stopTickTimer();
      this.releaseWakeLock();
    } else {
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
