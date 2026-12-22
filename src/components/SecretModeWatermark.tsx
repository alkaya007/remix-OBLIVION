import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppTheme, type AppTheme } from '../utils/theme';

interface SecretModeWatermarkProps {
  visible: boolean;
  ttsMiniVisible?: boolean;
  onExitSecretMode: () => void;
}

const HOLD_DURATION_MS = 850;
const SHORT_TAP_MAX_MS = 220;
const DRAG_CANCEL_PX = 16;
const RETRACT_MS = 260;
const PEAK_HOLD_MS = 110;
const DISSOLVE_MS = 320;
const REDUCED_FADE_MS = 180;
const HINT_DURATION_MS = 1800;

type OverlayPhase = 'idle' | 'holding' | 'retracting' | 'peak' | 'dissolving';

interface WaveGeometry {
  cx: number;
  cy: number;
  maxRadius: number;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function safeVibrate(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore unsupported vibration
  }
}

function WatermarkSealIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 2.75 4.75 5.8v5.55c0 4.82 3.07 9.16 7.25 10.4 4.18-1.24 7.25-5.58 7.25-10.4V5.8L12 2.75Z" />
      <circle cx="12" cy="10.75" r="2.1" />
      <path d="M12 12.85v2.9" />
    </svg>
  );
}

function getWatermarkPalette(theme: AppTheme) {
  switch (theme) {
    case 'oled':
      return {
        badgeBg: 'rgba(11, 10, 18, 0.78)',
        badgeBorder: 'rgba(196, 181, 253, 0.24)',
        badgeInnerGlow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 10px 28px rgba(0, 0, 0, 0.65)',
        badgeText: '#E2E8F0',
        iconColor: '#C4B5FD',
        strokeColor: '#A855F7',
        hintBg: 'rgba(11, 10, 18, 0.94)',
        hintBorder: 'rgba(196, 181, 253, 0.26)',
        hintText: '#E2E8F0',
        waveBg: '#000000',
        waveRingShadow:
          '0 0 0 1.5px rgba(168, 85, 247, 0.5), 0 0 42px rgba(139, 92, 246, 0.42), inset 0 0 64px rgba(139, 92, 246, 0.16)'
      };
    case 'cream':
      return {
        badgeBg: 'rgba(246, 240, 228, 0.84)',
        badgeBorder: 'rgba(109, 40, 217, 0.26)',
        badgeInnerGlow:
          'inset 0 1px 0 rgba(255, 255, 255, 0.72), 0 10px 26px rgba(68, 53, 36, 0.14)',
        badgeText: '#3B3129',
        iconColor: '#6D28D9',
        strokeColor: '#6D28D9',
        hintBg: 'rgba(251, 247, 240, 0.96)',
        hintBorder: 'rgba(109, 40, 217, 0.26)',
        hintText: '#241E1A',
        waveBg: '#FBF7F0',
        waveRingShadow:
          '0 0 0 1.5px rgba(109, 40, 217, 0.38), 0 0 38px rgba(124, 58, 237, 0.24), inset 0 0 60px rgba(212, 181, 140, 0.2)'
      };
    case 'neon-green':
      return {
        badgeBg: 'rgba(11, 20, 16, 0.8)',
        badgeBorder: 'rgba(0, 230, 118, 0.28)',
        badgeInnerGlow:
          'inset 0 1px 0 rgba(0, 230, 118, 0.14), 0 10px 28px rgba(0, 0, 0, 0.6)',
        badgeText: '#D6ECE0',
        iconColor: '#00E676',
        strokeColor: '#00E676',
        hintBg: 'rgba(11, 20, 16, 0.95)',
        hintBorder: 'rgba(0, 230, 118, 0.32)',
        hintText: '#E8F3EC',
        waveBg: '#070C0A',
        waveRingShadow:
          '0 0 0 1.5px rgba(0, 230, 118, 0.55), 0 0 44px rgba(0, 230, 118, 0.36), inset 0 0 64px rgba(45, 212, 191, 0.14)'
      };
    case 'oblivion':
    default:
      return {
        badgeBg: 'rgba(17, 13, 30, 0.78)',
        badgeBorder: 'rgba(139, 92, 246, 0.32)',
        badgeInnerGlow:
          'inset 0 1px 0 rgba(196, 181, 253, 0.14), 0 10px 30px rgba(0, 0, 0, 0.55)',
        badgeText: '#DDD6FE',
        iconColor: '#C4B5FD',
        strokeColor: '#A855F7',
        hintBg: 'rgba(18, 16, 30, 0.95)',
        hintBorder: 'rgba(139, 92, 246, 0.36)',
        hintText: '#EDE9FE',
        waveBg: '#09080E',
        waveRingShadow:
          '0 0 0 1.5px rgba(168, 85, 247, 0.52), 0 0 46px rgba(139, 92, 246, 0.44), inset 0 0 68px rgba(139, 92, 246, 0.18)'
      };
  }
}

export function SecretModeWatermark({
  visible,
  ttsMiniVisible = false,
  onExitSecretMode
}: SecretModeWatermarkProps) {
  const [appTheme] = useAppTheme();
  const palette = getWatermarkPalette(appTheme);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const progressRectRef = useRef<SVGRectElement>(null);
  const waveRef = useRef<HTMLDivElement>(null);

  const onExitRef = useRef(onExitSecretMode);
  onExitRef.current = onExitSecretMode;

  const [overlayPhase, setOverlayPhase] = useState<OverlayPhase>('idle');
  const [waveGeo, setWaveGeo] = useState<WaveGeometry | null>(null);
  const [badgeSize, setBadgeSize] = useState<{ w: number; h: number }>({ w: 128, h: 44 });
  const [reducedFadeOpacity, setReducedFadeOpacity] = useState(0);
  const [showHint, setShowHint] = useState(false);

  const holdingRef = useRef(false);
  const completingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const startTimeRef = useRef(0);
  const startPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const midHapticFiredRef = useRef(false);
  const geoRef = useRef<WaveGeometry | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const timersRef = useRef<number[]>([]);
  const hintTimerRef = useRef<number | null>(null);

  const clearScheduledTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  }, []);

  const stopRaf = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const resetBadgeVisuals = useCallback(() => {
    const btn = buttonRef.current;
    if (btn) {
      btn.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
      btn.style.transform = 'scale(1)';
    }
    const rect = progressRectRef.current;
    if (rect) {
      rect.style.transition = 'stroke-dashoffset 200ms ease-out, opacity 200ms ease-out';
      rect.style.strokeDashoffset = '100';
      rect.style.opacity = '0';
    }
  }, []);

  const triggerShortTapHint = useCallback(() => {
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    setShowHint(true);
    hintTimerRef.current = window.setTimeout(() => {
      hintTimerRef.current = null;
      setShowHint(false);
    }, HINT_DURATION_MS);
  }, []);

  const cancelHoldAndRetract = useCallback(
    (allowHint: boolean) => {
      if (!holdingRef.current || completingRef.current) return;
      holdingRef.current = false;
      activePointerIdRef.current = null;
      stopRaf();
      clearScheduledTimers();

      const elapsed = performance.now() - startTimeRef.current;
      resetBadgeVisuals();

      const reduced = prefersReducedMotion();
      const wave = waveRef.current;
      const geo = geoRef.current;

      if (!reduced && wave && geo) {
        setOverlayPhase('retracting');
        wave.style.transition = `transform ${RETRACT_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${RETRACT_MS}ms ease-out`;
        wave.style.transform = `translate3d(${geo.cx - geo.maxRadius}px, ${geo.cy - geo.maxRadius}px, 0) scale(0.001)`;
        wave.style.opacity = '0';

        const tDone = window.setTimeout(() => {
          setOverlayPhase('idle');
          setWaveGeo(null);
          geoRef.current = null;
        }, RETRACT_MS + 20);
        timersRef.current = [tDone];
      } else {
        setOverlayPhase('idle');
        setWaveGeo(null);
        geoRef.current = null;
      }

      if (allowHint && elapsed < SHORT_TAP_MAX_MS) {
        triggerShortTapHint();
      }
    },
    [clearScheduledTimers, resetBadgeVisuals, stopRaf, triggerShortTapHint]
  );

  const completeExitTransition = useCallback(() => {
    if (completingRef.current) return;
    completingRef.current = true;
    holdingRef.current = false;
    activePointerIdRef.current = null;
    stopRaf();
    clearScheduledTimers();

    safeVibrate([14, 26]);
    resetBadgeVisuals();
    setShowHint(false);

    const reduced = prefersReducedMotion();
    if (reduced) {
      setOverlayPhase('peak');
      setReducedFadeOpacity(0);
      const raf1 = window.requestAnimationFrame(() => {
        setReducedFadeOpacity(1);
      });
      const tSwitch = window.setTimeout(() => {
        onExitRef.current();
        setOverlayPhase('dissolving');
        setReducedFadeOpacity(0);
      }, REDUCED_FADE_MS + 20);
      const tCleanup = window.setTimeout(() => {
        completingRef.current = false;
        setOverlayPhase('idle');
        setWaveGeo(null);
        geoRef.current = null;
      }, REDUCED_FADE_MS * 2 + 50);
      timersRef.current = [tSwitch, tCleanup];
      rafIdRef.current = raf1;
      return;
    }

    const wave = waveRef.current;
    const geo = geoRef.current;
    if (wave && geo) {
      wave.style.transition = 'transform 90ms ease-out, opacity 90ms ease-out';
      wave.style.transform = `translate3d(${geo.cx - geo.maxRadius}px, ${geo.cy - geo.maxRadius}px, 0) scale(1)`;
      wave.style.opacity = '1';
    }
    setOverlayPhase('peak');

    const tExit = window.setTimeout(() => {
      onExitRef.current();
    }, PEAK_HOLD_MS);

    const tDissolve = window.setTimeout(() => {
      setOverlayPhase('dissolving');
      if (waveRef.current) {
        waveRef.current.style.transition = `opacity ${DISSOLVE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
        waveRef.current.style.opacity = '0';
      }
    }, PEAK_HOLD_MS + 24);

    const tCleanup = window.setTimeout(() => {
      completingRef.current = false;
      setOverlayPhase('idle');
      setWaveGeo(null);
      geoRef.current = null;
    }, PEAK_HOLD_MS + 24 + DISSOLVE_MS + 30);

    timersRef.current = [tExit, tDissolve, tCleanup];
  }, [clearScheduledTimers, resetBadgeVisuals, stopRaf]);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!visible || completingRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.preventDefault();
    clearScheduledTimers();
    stopRaf();

    const btn = buttonRef.current;
    if (!btn) return;

    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure
    }

    const rect = btn.getBoundingClientRect();
    setBadgeSize({
      w: Math.max(44, Math.round(rect.width)),
      h: Math.max(44, Math.round(rect.height))
    });
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const vw = window.innerWidth || document.documentElement.clientWidth || 390;
    const vh = window.innerHeight || document.documentElement.clientHeight || 844;
    const maxRadius = Math.hypot(Math.max(cx, vw - cx), Math.max(cy, vh - cy)) + 32;
    const geo: WaveGeometry = { cx, cy, maxRadius };

    geoRef.current = geo;
    holdingRef.current = true;
    activePointerIdRef.current = e.pointerId;
    startTimeRef.current = performance.now();
    startPosRef.current = { x: e.clientX, y: e.clientY };
    midHapticFiredRef.current = false;

    const reduced = prefersReducedMotion();
    if (!reduced) {
      setWaveGeo(geo);
      setOverlayPhase('holding');
    }

    safeVibrate(10);

    const tick = (now: number) => {
      if (!holdingRef.current || completingRef.current) return;

      const raw = Math.max(0, Math.min(1, (now - startTimeRef.current) / HOLD_DURATION_MS));
      const smooth = raw * raw * (3 - 2 * raw);

      if (raw >= 0.6 && !midHapticFiredRef.current) {
        midHapticFiredRef.current = true;
        safeVibrate(10);
      }

      const currentBtn = buttonRef.current;
      if (currentBtn) {
        currentBtn.style.transition = 'none';
        currentBtn.style.transform = `scale(${1 + smooth * 0.07})`;
      }

      const progressRect = progressRectRef.current;
      if (progressRect) {
        progressRect.style.transition = 'none';
        progressRect.style.opacity = raw > 0.02 ? '1' : '0';
        progressRect.style.strokeDashoffset = String(100 * (1 - raw));
      }

      if (!reduced) {
        const wave = waveRef.current;
        const activeGeo = geoRef.current;
        if (wave && activeGeo) {
          const waveScale = Math.max(0.001, smooth);
          wave.style.transition = 'none';
          wave.style.transform = `translate3d(${activeGeo.cx - activeGeo.maxRadius}px, ${activeGeo.cy - activeGeo.maxRadius}px, 0) scale(${waveScale})`;
          wave.style.opacity = String(Math.min(1, 0.3 + raw * 0.85));
        }
      }

      if (raw >= 1) {
        completeExitTransition();
        return;
      }

      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!holdingRef.current || activePointerIdRef.current !== e.pointerId) return;
    const dist = Math.hypot(
      e.clientX - startPosRef.current.x,
      e.clientY - startPosRef.current.y
    );
    if (dist > DRAG_CANCEL_PX) {
      cancelHoldAndRetract(false);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    cancelHoldAndRetract(true);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    cancelHoldAndRetract(false);
  };

  // Guard against window blur / tab switch while holding
  useEffect(() => {
    const onBlur = () => cancelHoldAndRetract(false);
    const onVisChange = () => {
      if (document.hidden) cancelHoldAndRetract(false);
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [cancelHoldAndRetract]);

  // If visible flips false externally (e.g. Android back key or auto-lock) while not completing, reset cleanly
  useEffect(() => {
    if (!visible && !completingRef.current) {
      holdingRef.current = false;
      activePointerIdRef.current = null;
      stopRaf();
      clearScheduledTimers();
      setOverlayPhase('idle');
      setWaveGeo(null);
      geoRef.current = null;
      setShowHint(false);
    }
  }, [clearScheduledTimers, stopRaf, visible]);

  // Full cleanup on unmount
  useEffect(() => {
    return () => {
      stopRaf();
      clearScheduledTimers();
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
    };
  }, [clearScheduledTimers, stopRaf]);

  if (!visible && overlayPhase === 'idle') {
    return null;
  }

  const reduced = prefersReducedMotion();

  return (
    <>
      {visible && (
        <div
          className="fixed left-1/2 bottom-[calc(22px+var(--safe-bottom))] z-[65] flex flex-col items-center transition-transform duration-200 will-change-transform"
          style={{
            transform: ttsMiniVisible
              ? 'translate3d(-50%, -72px, 0)'
              : 'translate3d(-50%, 0, 0)'
          }}
        >
          {/* Short-tap subtle floating hint */}
          <div
            role="status"
            aria-live="polite"
            className="mb-2.5 px-3 py-1.5 rounded-xl border text-[11px] font-medium whitespace-nowrap backdrop-blur-xl pointer-events-none will-change-transform"
            style={{
              backgroundColor: palette.hintBg,
              borderColor: palette.hintBorder,
              color: palette.hintText,
              opacity: showHint ? 1 : 0,
              transform: showHint ? 'translate3d(0, 0, 0)' : 'translate3d(0, 6px, 0)',
              transition: 'opacity 180ms ease-out, transform 180ms ease-out'
            }}
          >
            Normal moda dönmek için basılı tutun
          </div>

          {/* Translucent Embossed Medallion Watermark */}
          <button
            ref={buttonRef}
            type="button"
            aria-label="Özel Raf — normal moda dönmek için basılı tutun"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onContextMenu={(e) => e.preventDefault()}
            className="relative min-h-[44px] px-4 rounded-full border backdrop-blur-xl inline-flex items-center justify-center gap-2 touch-none select-none cursor-pointer will-change-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#8B5CF6]"
            style={{
              backgroundColor: palette.badgeBg,
              borderColor: palette.badgeBorder,
              boxShadow: palette.badgeInnerGlow,
              color: palette.badgeText,
              WebkitTouchCallout: 'none',
              WebkitUserSelect: 'none'
            }}
          >
            {/* Perimeter progress energy ring */}
            <svg
              aria-hidden="true"
              viewBox={`0 0 ${badgeSize.w} ${badgeSize.h}`}
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
            >
              <rect
                ref={progressRectRef}
                x="1.25"
                y="1.25"
                rx={(badgeSize.h - 2.5) / 2}
                ry={(badgeSize.h - 2.5) / 2}
                width={Math.max(1, badgeSize.w - 2.5)}
                height={Math.max(1, badgeSize.h - 2.5)}
                fill="none"
                stroke={palette.strokeColor}
                strokeWidth="2.4"
                strokeLinecap="round"
                pathLength={100}
                strokeDasharray="100"
                strokeDashoffset="100"
                style={{ opacity: 0 }}
              />
            </svg>

            <span style={{ color: palette.iconColor }} className="shrink-0">
              <WatermarkSealIcon className="w-3.5 h-3.5" />
            </span>
            <span className="text-[11px] font-semibold tracking-[0.16em] whitespace-nowrap">
              ÖZEL RAF
            </span>
          </button>
        </div>
      )}

      {/* Full-Screen Expanding Circular Wave / Reduced-Motion Fade Portal */}
      {typeof document !== 'undefined' &&
        overlayPhase !== 'idle' &&
        createPortal(
          reduced ? (
            <div
              aria-hidden="true"
              className="fixed inset-0 z-[95] pointer-events-none"
              style={{
                backgroundColor: palette.waveBg,
                opacity: reducedFadeOpacity,
                transition: `opacity ${REDUCED_FADE_MS}ms ease-out`
              }}
            />
          ) : waveGeo ? (
            <div
              aria-hidden="true"
              className="fixed inset-0 z-[95] pointer-events-none overflow-hidden"
            >
              <div
                ref={waveRef}
                className="absolute top-0 left-0 rounded-full will-change-transform"
                style={{
                  width: waveGeo.maxRadius * 2,
                  height: waveGeo.maxRadius * 2,
                  backgroundColor: palette.waveBg,
                  boxShadow: palette.waveRingShadow,
                  opacity: 0.3,
                  transform: `translate3d(${waveGeo.cx - waveGeo.maxRadius}px, ${waveGeo.cy - waveGeo.maxRadius}px, 0) scale(0.001)`
                }}
              />
            </div>
          ) : null,
          document.body
        )}
    </>
  );
}
