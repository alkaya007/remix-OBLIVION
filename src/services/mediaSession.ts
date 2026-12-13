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
  onExternalAudioPause?: () => void;
  shouldSuppressExternalPause?: () => boolean;
}

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

/**
 * Generates a 30-second 16kHz 16-bit mono PCM WAV Blob URL with an
 * imperceptible 20 Hz sub-audible sine wave (~ -82dB after volume scaling).
 *
 * Why 30s + non-zero 20Hz PCM:
 * - Android Chrome's MediaSession service ignores audio shorter than 5 seconds
 *   when deciding whether to promote playback to a Notification Shade & Lock Screen
 *   media control card.
 * - Pure digital zero (or +-1 LSB * volume 0.02 which quantizes to 0 in 16-bit mixers)
 *   is detected as silence by OS audio pipelines and dropped when the screen turns off.
 * - A smooth 20 Hz sine wave at +-32 PCM amplitude with volume 0.08 produces ~+-2.5 LSB
 *   non-zero energy (~ -82dB), physically inaudible on phone speakers/headphones while
 *   keeping AudioFocus, background execution, and Media Notification rock-solid.
 */
function createKeepAliveWavBlobUrl(): string {
  const sampleRate = 16000;
  const durationSec = 30;
  const numSamples = sampleRate * durationSec;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // Audio format = PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeString(36, 'data');
  view.setUint32(40, dataBytes, true);

  const twoPiFreq = 2 * Math.PI * 20;
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((twoPiFreq * i) / sampleRate) * 32);
    view.setInt16(44 + i * 2, sample, true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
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
  private keepAliveAudio: HTMLAudioElement | null = null;
  private keepAliveUrl: string | null = null;
  private silentWebAudioCtx: AudioContext | null = null;
  private silentSourceNode: AudioBufferSourceNode | null = null;
  private silentGainNode: GainNode | null = null;
  private wakeLockSentinel: WakeLockSentinelLike | null = null;
  private visibilityListenerBound = false;

  private handlers: MediaSessionActionHandlers = {};
  private tickListeners = new Set<() => void>();
  private stopGraceTimer: number | null = null;
  private pauseRecoveryTimer: number | null = null;
  private pauseRecoveryAttempts = 0;
  private currentPlaybackState: 'playing' | 'paused' | 'none' = 'none';
  private expectedKeepAlivePause = false;
  private transitioningChapter = false;
  private lastVisibilityChangeAt = 0;
  private lastMetadata: MediaSessionMetadataInput | null = null;
  private lastPositionState: MediaSessionPositionInput | null = null;

  private clearStopGraceTimer(): void {
    if (this.stopGraceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.stopGraceTimer);
      this.stopGraceTimer = null;
    }
  }

  private clearPauseRecoveryTimer(): void {
    if (this.pauseRecoveryTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.pauseRecoveryTimer);
      this.pauseRecoveryTimer = null;
    }
    this.pauseRecoveryAttempts = 0;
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
      this.lastVisibilityChangeAt = Date.now();
      if (this.currentPlaybackState !== 'playing' && !this.transitioningChapter) return;

      if (document.visibilityState === 'visible') {
        void this.acquireWakeLock();
      }

      this.reinforcePlayingState();

      // On BOTH screen-off ('hidden') and screen-on ('visible'), keep audio pipeline active
      this.registerMediaSessionHandlers();
      this.startWebAudioKeepAlive();
      if (this.keepAliveAudio && this.keepAliveAudio.paused) {
        this.expectedKeepAlivePause = false;
        void this.keepAliveAudio.play().catch(() => {});
      }
      if (this.lastPositionState) {
        this.updatePositionState(this.lastPositionState);
      }
      this.emitKeepAliveTicks();
    });
  }

  private async acquireWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;
    if (this.wakeLockSentinel && !this.wakeLockSentinel.released) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      if (this.currentPlaybackState !== 'playing') {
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
      // WakeLock may be unavailable when tab is backgrounded or low-battery mode is active
    }
  }

  private releaseWakeLock(): void {
    const sentinel = this.wakeLockSentinel;
    this.wakeLockSentinel = null;
    if (sentinel && !sentinel.released) {
      void sentinel.release().catch(() => {});
    }
  }

  private startWebAudioKeepAlive(): void {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      if (!this.silentWebAudioCtx) {
        this.silentWebAudioCtx = new AudioCtx();
      }
      if (this.silentWebAudioCtx.state === 'suspended') {
        void this.silentWebAudioCtx.resume().catch(() => {});
      }

      if (!this.silentSourceNode) {
        const sr = this.silentWebAudioCtx.sampleRate;
        const buffer = this.silentWebAudioCtx.createBuffer(1, sr, sr);
        const data = buffer.getChannelData(0);
        const twoPiFreq = 2 * Math.PI * 20;
        for (let i = 0; i < data.length; i++) {
          data[i] = Math.sin((twoPiFreq * i) / sr) * 0.0008;
        }

        const gain = this.silentWebAudioCtx.createGain();
        gain.gain.value = 0.05;
        gain.connect(this.silentWebAudioCtx.destination);

        const source = this.silentWebAudioCtx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(gain);
        source.start(0);

        this.silentGainNode = gain;
        this.silentSourceNode = source;
      }
    } catch {
      // Ignore Web Audio errors
    }
  }

  private stopWebAudioKeepAlive(): void {
    if (this.silentSourceNode) {
      try {
        this.silentSourceNode.stop();
        this.silentSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.silentSourceNode = null;
    }
    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // Ignore
      }
      this.silentGainNode = null;
    }
    if (this.silentWebAudioCtx && this.silentWebAudioCtx.state === 'running') {
      void this.silentWebAudioCtx.suspend().catch(() => {});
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

  private schedulePauseRecovery(): void {
    if (typeof window === 'undefined') return;
    if (this.pauseRecoveryTimer !== null) {
      window.clearTimeout(this.pauseRecoveryTimer);
      this.pauseRecoveryTimer = null;
    }

    const delays = [180, 500, 1200];
    const attemptIdx = this.pauseRecoveryAttempts;
    const delay = delays[Math.min(attemptIdx, delays.length - 1)];

    this.pauseRecoveryTimer = window.setTimeout(() => {
      this.pauseRecoveryTimer = null;
      if (this.expectedKeepAlivePause || this.currentPlaybackState !== 'playing') {
        this.pauseRecoveryAttempts = 0;
        return;
      }
      if (!this.keepAliveAudio || !this.keepAliveAudio.paused) {
        this.pauseRecoveryAttempts = 0;
        return;
      }

      const isHiddenOrTransitioning =
        Date.now() - this.lastVisibilityChangeAt < 5000 ||
        (typeof document !== 'undefined' && document.visibilityState === 'hidden');
      const suppressedByEngine = Boolean(this.handlers.shouldSuppressExternalPause?.());

      this.keepAliveAudio
        .play()
        .then(() => {
          this.pauseRecoveryAttempts = 0;
        })
        .catch(() => {
          if (this.expectedKeepAlivePause || this.currentPlaybackState !== 'playing') {
            this.pauseRecoveryAttempts = 0;
            return;
          }
          this.pauseRecoveryAttempts++;
          if (this.pauseRecoveryAttempts < 3) {
            this.schedulePauseRecovery();
            return;
          }
          this.pauseRecoveryAttempts = 0;
          // Never misclassify a screen-off OS pause as headphone disconnect
          if (!isHiddenOrTransitioning && !suppressedByEngine) {
            this.handlers.onExternalAudioPause?.();
          }
        });
    }, delay);
  }

  private ensureKeepAliveAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null;
    if (!this.keepAliveAudio) {
      if (!this.keepAliveUrl) {
        this.keepAliveUrl = createKeepAliveWavBlobUrl();
      }
      const audio = document.createElement('audio');
      audio.src = this.keepAliveUrl;
      audio.loop = true;
      audio.volume = 0.08;
      audio.preload = 'auto';
      audio.setAttribute('playsinline', '');
      audio.setAttribute('webkit-playsinline', '');
      audio.setAttribute('aria-hidden', 'true');
      audio.style.position = 'fixed';
      audio.style.left = '-9999px';
      audio.style.top = '-9999px';
      audio.style.width = '1px';
      audio.style.height = '1px';
      audio.style.opacity = '0';
      audio.style.pointerEvents = 'none';

      audio.addEventListener('playing', () => {
        this.pauseRecoveryAttempts = 0;
        this.reinforcePlayingState();
        if (this.currentPlaybackState === 'playing' && this.lastPositionState) {
          this.updatePositionState(this.lastPositionState);
        }
      });

      audio.addEventListener('loadedmetadata', () => {
        this.reinforcePlayingState();
        if (this.currentPlaybackState === 'playing' && this.lastPositionState) {
          this.updatePositionState(this.lastPositionState);
        }
      });

      audio.addEventListener('timeupdate', () => {
        if (this.currentPlaybackState === 'playing' || this.transitioningChapter) {
          this.reinforcePlayingState();
          this.emitKeepAliveTicks();
        }
      });

      audio.addEventListener('pause', () => {
        if (this.expectedKeepAlivePause) return;
        if (this.currentPlaybackState !== 'playing' && !this.transitioningChapter) return;
        this.reinforcePlayingState();
        if (this.handlers.shouldSuppressExternalPause?.()) {
          void audio.play().catch(() => {});
          return;
        }
        this.schedulePauseRecovery();
      });

      if (document.body) {
        document.body.appendChild(audio);
      }
      this.keepAliveAudio = audio;
    } else if (document.body && !audioAttachedToDom(this.keepAliveAudio)) {
      document.body.appendChild(this.keepAliveAudio);
    }
    return this.keepAliveAudio;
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
   * Call synchronously inside any Play/Resume user click handler before async fetches
   * so Android Chrome unlocks audio focus & Media Notification immediately.
   */
  primePlayback(): void {
    this.clearStopGraceTimer();
    this.clearPauseRecoveryTimer();
    this.expectedKeepAlivePause = false;
    this.bindVisibilityListener();
    this.startKeepAlive();
    this.startWebAudioKeepAlive();
    this.registerMediaSessionHandlers();
    if (this.lastMetadata) {
      this.updateMetadata(this.lastMetadata);
    }
    if (this.lastPositionState) {
      this.updatePositionState(this.lastPositionState);
    }
  }

  beginChapterTransition(): void {
    this.transitioningChapter = true;
    this.clearStopGraceTimer();
    this.startKeepAlive();
    this.startWebAudioKeepAlive();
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

    const icon192 = resolveAbsoluteUrl('/icon-192.png');
    const icon512 = resolveAbsoluteUrl('/icon-512.png');
    const artwork: MediaImage[] = [];

    if (meta.coverSrc) {
      const resolvedCover = resolveAbsoluteUrl(meta.coverSrc);
      if (resolvedCover) {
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
        title: meta.title || 'OBLIVION',
        artist: meta.artist || 'Sesli Okuma',
        album: meta.album || 'OBLIVION',
        artwork
      });
    } catch {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: meta.title || 'OBLIVION',
          artist: meta.artist || 'Sesli Okuma',
          album: meta.album || 'OBLIVION',
          artwork: [
            { src: icon512, sizes: '512x512', type: 'image/png' },
            { src: icon192, sizes: '192x192', type: 'image/png' }
          ]
        });
      } catch {
        // Ignore on unsupported browsers
      }
    }
  }

  updatePositionState(input: MediaSessionPositionInput): void {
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

    this.clearStopGraceTimer();
    this.clearPauseRecoveryTimer();
    this.currentPlaybackState = state;
    this.bindVisibilityListener();

    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = state;
      } catch {
        // Ignore
      }
    }

    if (state === 'playing') {
      this.transitioningChapter = false;
      this.startKeepAlive();
      this.startWebAudioKeepAlive();
      this.registerMediaSessionHandlers();
      this.reinforcePlayingState();
      if (this.lastMetadata) {
        this.updateMetadata(this.lastMetadata);
      }
      if (this.lastPositionState) {
        this.updatePositionState(this.lastPositionState);
      }
      void this.acquireWakeLock();
    } else if (state === 'paused') {
      this.transitioningChapter = false;
      this.registerMediaSessionHandlers();
      // Keep keepAliveAudio paused (do not clear metadata) so lock screen & shade controls stay visible for Resume
      this.pauseKeepAlive();
      this.stopWebAudioKeepAlive();
      this.releaseWakeLock();
    } else if (typeof window !== 'undefined') {
      this.lastPositionState = null;
      // Delay stopping silent keepalive slightly so rapid play/seek never drops OS audio focus
      this.stopGraceTimer = window.setTimeout(() => {
        this.stopGraceTimer = null;
        if (this.currentPlaybackState === 'playing' || this.transitioningChapter) return;
        this.stopKeepAlive();
        this.stopWebAudioKeepAlive();
        this.releaseWakeLock();
      }, 1500);
    } else {
      this.lastPositionState = null;
      this.stopKeepAlive();
      this.stopWebAudioKeepAlive();
      this.releaseWakeLock();
    }
  }

  startKeepAlive(): void {
    this.clearStopGraceTimer();
    this.expectedKeepAlivePause = false;
    const audio = this.ensureKeepAliveAudio();
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch(() => {
        // Autoplay may be blocked before user gesture
      });
    }
  }

  pauseKeepAlive(): void {
    this.clearStopGraceTimer();
    this.clearPauseRecoveryTimer();
    if (this.keepAliveAudio && !this.keepAliveAudio.paused) {
      this.expectedKeepAlivePause = true;
      try {
        this.keepAliveAudio.pause();
      } catch {
        // Ignore
      } finally {
        window.setTimeout(() => {
          this.expectedKeepAlivePause = false;
        }, 80);
      }
    }
  }

  stopKeepAlive(): void {
    this.clearStopGraceTimer();
    this.clearPauseRecoveryTimer();
    if (this.keepAliveAudio) {
      this.expectedKeepAlivePause = true;
      try {
        this.keepAliveAudio.pause();
        this.keepAliveAudio.currentTime = 0;
      } catch {
        // Ignore
      } finally {
        window.setTimeout(() => {
          this.expectedKeepAlivePause = false;
        }, 80);
      }
    }
  }
}

function audioAttachedToDom(el: HTMLAudioElement): boolean {
  return typeof document !== 'undefined' && document.body.contains(el);
}

export const FenrirMediaSession = new MediaSessionManager();
