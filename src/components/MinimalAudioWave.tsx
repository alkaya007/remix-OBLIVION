import { memo, useEffect, useState, type CSSProperties } from 'react';
import type { AppTheme } from '../utils/theme';

export type MinimalAudioWaveState = 'playing' | 'loading' | 'paused' | 'idle';

export interface MinimalAudioWaveProps {
  state: MinimalAudioWaveState;
  rate: number;
  variant: 'hero' | 'mini';
  accentRgb: string | null;
  secondaryRgb: string | null;
  theme: AppTheme;
  className?: string;
}

interface WaveBarSpec {
  minScale: number;
  maxScale: number;
  restScale: number;
  durationFactor: number;
  phaseRatio: number; // 0..1 negative delay phase
}

// 21-bar symmetric organic wave profile (higher toward center, softly tapering to edges)
const HERO_BARS: readonly WaveBarSpec[] = [
  { minScale: 0.16, maxScale: 0.30, restScale: 0.18, durationFactor: 1.12, phaseRatio: 0.05 },
  { minScale: 0.17, maxScale: 0.42, restScale: 0.22, durationFactor: 0.96, phaseRatio: 0.22 },
  { minScale: 0.18, maxScale: 0.54, restScale: 0.26, durationFactor: 1.08, phaseRatio: 0.41 },
  { minScale: 0.20, maxScale: 0.66, restScale: 0.30, durationFactor: 0.88, phaseRatio: 0.63 },
  { minScale: 0.19, maxScale: 0.56, restScale: 0.27, durationFactor: 1.15, phaseRatio: 0.14 },
  { minScale: 0.22, maxScale: 0.78, restScale: 0.34, durationFactor: 0.92, phaseRatio: 0.77 },
  { minScale: 0.24, maxScale: 0.88, restScale: 0.38, durationFactor: 1.04, phaseRatio: 0.31 },
  { minScale: 0.22, maxScale: 0.74, restScale: 0.34, durationFactor: 0.86, phaseRatio: 0.54 },
  { minScale: 0.26, maxScale: 0.94, restScale: 0.42, durationFactor: 1.09, phaseRatio: 0.88 },
  { minScale: 0.28, maxScale: 0.98, restScale: 0.46, durationFactor: 0.94, phaseRatio: 0.19 },
  { minScale: 0.30, maxScale: 1.00, restScale: 0.50, durationFactor: 1.00, phaseRatio: 0.46 },
  { minScale: 0.28, maxScale: 0.96, restScale: 0.46, durationFactor: 0.91, phaseRatio: 0.71 },
  { minScale: 0.25, maxScale: 0.90, restScale: 0.42, durationFactor: 1.07, phaseRatio: 0.09 },
  { minScale: 0.22, maxScale: 0.76, restScale: 0.34, durationFactor: 0.89, phaseRatio: 0.36 },
  { minScale: 0.24, maxScale: 0.84, restScale: 0.38, durationFactor: 1.13, phaseRatio: 0.62 },
  { minScale: 0.21, maxScale: 0.72, restScale: 0.33, durationFactor: 0.95, phaseRatio: 0.84 },
  { minScale: 0.19, maxScale: 0.58, restScale: 0.28, durationFactor: 1.05, phaseRatio: 0.26 },
  { minScale: 0.20, maxScale: 0.62, restScale: 0.29, durationFactor: 0.90, phaseRatio: 0.51 },
  { minScale: 0.18, maxScale: 0.48, restScale: 0.25, durationFactor: 1.11, phaseRatio: 0.74 },
  { minScale: 0.17, maxScale: 0.38, restScale: 0.21, durationFactor: 0.97, phaseRatio: 0.17 },
  { minScale: 0.16, maxScale: 0.30, restScale: 0.18, durationFactor: 1.06, phaseRatio: 0.43 }
];

// 4-bar refined mini equalizer profile
const MINI_BARS: readonly WaveBarSpec[] = [
  { minScale: 0.22, maxScale: 0.72, restScale: 0.26, durationFactor: 1.06, phaseRatio: 0.12 },
  { minScale: 0.28, maxScale: 1.00, restScale: 0.36, durationFactor: 0.88, phaseRatio: 0.48 },
  { minScale: 0.24, maxScale: 0.86, restScale: 0.30, durationFactor: 1.12, phaseRatio: 0.76 },
  { minScale: 0.20, maxScale: 0.64, restScale: 0.24, durationFactor: 0.94, phaseRatio: 0.29 }
];

function computeRateBaseDurationSec(rate: number): number {
  const safeRate = Number.isFinite(rate) ? Math.max(0.75, Math.min(3.5, rate)) : 1;
  // 1x -> ~1.05s, 2x -> ~0.72s, 3x -> ~0.56s, 3.5x -> ~0.48s
  if (safeRate <= 1) {
    return 1.05 + (1 - safeRate) * 0.35;
  }
  if (safeRate <= 2) {
    return 1.05 - (safeRate - 1) * 0.33;
  }
  return Math.max(0.48, 0.72 - (safeRate - 2) * 0.16);
}

function getThemeFallbackRgb(theme: AppTheme): { primary: string; secondary: string } {
  switch (theme) {
    case 'cream':
      return { primary: '109, 40, 217', secondary: '76, 29, 149' };
    case 'neon-green':
      return { primary: '0, 230, 118', secondary: '45, 212, 191' };
    case 'oled':
      return { primary: '168, 85, 247', secondary: '139, 92, 246' };
    case 'oblivion':
    default:
      return { primary: '139, 92, 246', secondary: '192, 132, 252' };
  }
}

/**
 * Lightweight GPU-only (transform: scaleY) audio wave indicator.
 * Never touches Web Audio API or the singleton <audio> element so lock-screen
 * playback and AVRCP hardware controls stay 100% isolated.
 */
export const MinimalAudioWave = memo(function MinimalAudioWave({
  state,
  rate,
  variant,
  accentRgb,
  secondaryRgb,
  theme,
  className = ''
}: MinimalAudioWaveProps) {
  const [isDocHidden, setIsDocHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      setIsDocHidden(document.visibilityState === 'hidden');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const bars = variant === 'hero' ? HERO_BARS : MINI_BARS;
  const fallback = getThemeFallbackRgb(theme);
  const primary = accentRgb || fallback.primary;
  const secondary = secondaryRgb || accentRgb || fallback.secondary;

  const baseDuration = computeRateBaseDurationSec(rate);
  const isPlaying = state === 'playing';
  const isLoading = state === 'loading';
  const isResting = !isPlaying && !isLoading;

  return (
    <div
      aria-hidden="true"
      data-wave-state={state}
      data-wave-variant={variant}
      className={`oblivion-audio-wave inline-flex items-center justify-center select-none pointer-events-none ${
        variant === 'hero' ? 'h-[30px] gap-[4.5px] sm:gap-[5.5px]' : 'h-3 gap-[2px]'
      } ${className}`}
    >
      {bars.map((bar, idx) => {
        const positionMix = bars.length > 1 ? idx / (bars.length - 1) : 0.5;
        const centerProximity = 1 - Math.abs(positionMix - 0.5) * 2;
        const durationSec = Number((baseDuration * bar.durationFactor).toFixed(3));
        const delaySec = isLoading
          ? Number((-idx * (variant === 'hero' ? 0.065 : 0.16)).toFixed(3))
          : Number((-bar.phaseRatio * durationSec).toFixed(3));

        const barStyle: Record<string, string | number> = {
          '--wave-min': bar.minScale,
          '--wave-max': bar.maxScale,
          '--wave-rest': bar.restScale,
          backgroundImage: `linear-gradient(180deg, rgba(${primary}, ${
            theme === 'cream' ? 0.96 : 0.98
          }) 0%, rgba(${secondary}, ${
            theme === 'cream' ? 0.82 : 0.72 + centerProximity * 0.24
          }) 100%)`,
          opacity: isResting
            ? theme === 'cream'
              ? 0.44
              : 0.42
            : isLoading
            ? 0.72
            : 0.76 + centerProximity * 0.24
        };

        if (isPlaying) {
          barStyle.animationName = 'oblivionWavePlay';
          barStyle.animationDuration = `${durationSec}s`;
          barStyle.animationDelay = `${delaySec}s`;
          barStyle.animationTimingFunction = 'cubic-bezier(0.42, 0, 0.58, 1)';
          barStyle.animationIterationCount = 'infinite';
          barStyle.animationPlayState = isDocHidden ? 'paused' : 'running';
        } else if (isLoading) {
          barStyle.animationName = 'oblivionWaveLoad';
          barStyle.animationDuration = '1.35s';
          barStyle.animationDelay = `${delaySec}s`;
          barStyle.animationTimingFunction = 'ease-in-out';
          barStyle.animationIterationCount = 'infinite';
          barStyle.animationPlayState = isDocHidden ? 'paused' : 'running';
        } else {
          barStyle.transform = 'scaleY(0.18)';
        }

        return (
          <span
            key={idx}
            className={`oblivion-audio-wave-bar block h-full rounded-full origin-center transition-[transform,opacity] duration-[260ms] ease-out will-change-transform ${
              variant === 'hero' ? 'w-[2.5px]' : 'w-[2px]'
            }`}
            style={barStyle as CSSProperties}
          />
        );
      })}
    </div>
  );
});
