import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { EyeOff, Lock, LockOpen } from 'lucide-react';
import { useAppTheme, type AppTheme } from '../utils/theme';

interface SecretPullRevealProps {
  enabled: boolean;
  onReveal: () => void;
  children: ReactNode;
}

const DEAD_ZONE_PX = 28;
const PULL_RANGE_PX = 145;
const DIRECTION_SLOP_PX = 8;
const SNAP_BACK_MS = 280;
const RING_RADIUS = 20;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

type CurtainPhase = 'idle' | 'entering' | 'fading';

function hasOpenModal(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"][aria-modal="true"]:not([aria-hidden="true"]), [role="alertdialog"][aria-modal="true"]:not([aria-hidden="true"])'
    )
  );
}

function hasActiveSelection(): boolean {
  if (typeof window === 'undefined') return false;
  const sel = window.getSelection();
  return Boolean(sel && sel.toString().trim().length > 0);
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function findVerticalScrollContainer(el: HTMLElement | null): HTMLElement {
  let node: HTMLElement | null = el?.parentElement || null;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    if (
      style.overflowY === 'auto' ||
      style.overflowY === 'scroll' ||
      style.overflowY === 'overlay'
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return (document.scrollingElement as HTMLElement) || document.documentElement;
}

function safeVibrate(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore vibration errors on unsupported browsers
  }
}

function getThemePalette(theme: AppTheme) {
  switch (theme) {
    case 'oled':
      return {
        line: '#C4B5FD',
        lineGlow: '0 0 14px rgba(196, 181, 253, 0.7)',
        ringTrack: 'rgba(148, 163, 184, 0.16)',
        ringStroke: '#E2E8F0',
        ringReadyStroke: '#A855F7',
        iconColor: '#E2E8F0',
        iconReadyColor: '#F8FAFC',
        labelColor: '#CBD5E1',
        readyLabelColor: '#F8FAFC',
        orbBg: 'rgba(12, 11, 20, 0.88)',
        orbBorder: 'rgba(196, 181, 253, 0.28)',
        orbReadyGlow: '0 0 26px rgba(168, 85, 247, 0.55), inset 0 0 14px rgba(168, 85, 247, 0.25)',
        curtainBg:
          'radial-gradient(ellipse 85% 65% at 50% 0%, rgba(139, 92, 246, 0.22), rgba(0, 0, 0, 0.96) 62%, #000000 100%)',
        slotBackdrop: 'linear-gradient(180deg, rgba(0, 0, 0, 0.92) 0%, rgba(0, 0, 0, 0) 100%)'
      };
    case 'cream':
      return {
        line: '#6D28D9',
        lineGlow: '0 0 12px rgba(109, 40, 217, 0.45)',
        ringTrack: 'rgba(109, 40, 217, 0.16)',
        ringStroke: '#7C3AED',
        ringReadyStroke: '#5B21B6',
        iconColor: '#5B21B6',
        iconReadyColor: '#4C1D95',
        labelColor: '#574C43',
        readyLabelColor: '#4C1D95',
        orbBg: 'rgba(246, 240, 228, 0.94)',
        orbBorder: 'rgba(109, 40, 217, 0.32)',
        orbReadyGlow: '0 6px 24px rgba(109, 40, 217, 0.28), inset 0 0 12px rgba(124, 58, 237, 0.14)',
        curtainBg:
          'radial-gradient(ellipse 85% 65% at 50% 0%, rgba(124, 58, 237, 0.18), rgba(246, 240, 228, 0.97) 60%, #F6F0E4 100%)',
        slotBackdrop:
          'linear-gradient(180deg, rgba(246, 240, 228, 0.94) 0%, rgba(246, 240, 228, 0) 100%)'
      };
    case 'neon-green':
      return {
        line: '#00E676',
        lineGlow: '0 0 16px rgba(0, 230, 118, 0.72)',
        ringTrack: 'rgba(0, 230, 118, 0.15)',
        ringStroke: '#00E676',
        ringReadyStroke: '#2DD4BF',
        iconColor: '#00E676',
        iconReadyColor: '#E8F3EC',
        labelColor: '#8AA696',
        readyLabelColor: '#00E676',
        orbBg: 'rgba(8, 15, 12, 0.9)',
        orbBorder: 'rgba(0, 230, 118, 0.34)',
        orbReadyGlow: '0 0 28px rgba(0, 230, 118, 0.5), inset 0 0 14px rgba(45, 212, 191, 0.22)',
        curtainBg:
          'radial-gradient(ellipse 85% 65% at 50% 0%, rgba(0, 230, 118, 0.22), rgba(5, 10, 8, 0.96) 62%, #050A08 100%)',
        slotBackdrop: 'linear-gradient(180deg, rgba(5, 10, 8, 0.92) 0%, rgba(5, 10, 8, 0) 100%)'
      };
    case 'oblivion':
    default:
      return {
        line: '#A855F7',
        lineGlow: '0 0 16px rgba(168, 85, 247, 0.75)',
        ringTrack: 'rgba(139, 92, 246, 0.18)',
        ringStroke: '#A855F7',
        ringReadyStroke: '#C4B5FD',
        iconColor: '#C4B5FD',
        iconReadyColor: '#F5F3FF',
        labelColor: '#94A3B8',
        readyLabelColor: '#E9D5FF',
        orbBg: 'rgba(15, 11, 28, 0.9)',
        orbBorder: 'rgba(139, 92, 246, 0.36)',
        orbReadyGlow: '0 0 28px rgba(139, 92, 246, 0.58), inset 0 0 14px rgba(168, 85, 247, 0.26)',
        curtainBg:
          'radial-gradient(ellipse 85% 65% at 50% 0%, rgba(139, 92, 246, 0.28), rgba(7, 5, 14, 0.96) 62%, #07050E 100%)',
        slotBackdrop: 'linear-gradient(180deg, rgba(7, 5, 14, 0.92) 0%, rgba(7, 5, 14, 0) 100%)'
      };
  }
}

export function SecretPullReveal({ enabled, onReveal, children }: SecretPullRevealProps) {
  const [appTheme] = useAppTheme();
  const palette = getThemePalette(appTheme);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // Portal slot visual refs (updated imperatively for 60 FPS drag without React re-renders)
  const slotRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<HTMLDivElement>(null);
  const ringProgressRef = useRef<SVGCircleElement>(null);
  const ringWrapRef = useRef<SVGSVGElement>(null);
  const faintIconRef = useRef<HTMLSpanElement>(null);
  const lockedIconRef = useRef<HTMLSpanElement>(null);
  const readyIconRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);

  const enabledRef = useRef(enabled);
  const onRevealRef = useRef(onReveal);
  const paletteRef = useRef(palette);
  const curtainActiveRef = useRef(false);
  const snapBackTimerRef = useRef<number | null>(null);
  const curtainTimersRef = useRef<number[]>([]);

  enabledRef.current = enabled;
  onRevealRef.current = onReveal;
  paletteRef.current = palette;

  const clearCurtainTimers = useCallback(() => {
    curtainTimersRef.current.forEach((id) => window.clearTimeout(id));
    curtainTimersRef.current = [];
  }, []);

  const clearSnapBackTimer = useCallback(() => {
    if (snapBackTimerRef.current !== null) {
      window.clearTimeout(snapBackTimerRef.current);
      snapBackTimerRef.current = null;
    }
  }, []);

  const hideSlotImmediately = useCallback(() => {
    const slot = slotRef.current;
    if (slot) {
      slot.style.transition = 'none';
      slot.style.opacity = '0';
      slot.style.transform = 'translate3d(0, -14px, 0)';
    }
    const line = lineRef.current;
    if (line) {
      line.style.opacity = '0';
      line.style.transform = 'scaleX(0.15)';
    }
    const label = labelRef.current;
    if (label) {
      label.style.opacity = '0';
      label.textContent = '';
    }
  }, []);

  const resetContentImmediately = useCallback(() => {
    clearSnapBackTimer();
    const content = contentRef.current;
    if (content) {
      content.style.transition = '';
      content.style.transform = '';
    }
    hideSlotImmediately();
  }, [clearSnapBackTimer, hideSlotImmediately]);

  const animateSnapBack = useCallback(() => {
    clearSnapBackTimer();
    const reduced = prefersReducedMotion();
    const content = contentRef.current;
    const slot = slotRef.current;

    if (content) {
      content.style.transition = reduced
        ? 'none'
        : `transform ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      content.style.transform = 'translate3d(0, 0, 0)';
    }
    if (slot) {
      slot.style.transition = reduced
        ? 'none'
        : `opacity ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      slot.style.opacity = '0';
      slot.style.transform = 'translate3d(0, -14px, 0)';
    }

    if (reduced) {
      resetContentImmediately();
      return;
    }

    snapBackTimerRef.current = window.setTimeout(() => {
      snapBackTimerRef.current = null;
      resetContentImmediately();
    }, SNAP_BACK_MS + 16);
  }, [clearSnapBackTimer, resetContentImmediately]);

  const applyPullVisual = useCallback((visualPull: number, progress: number) => {
    const content = contentRef.current;
    const slot = slotRef.current;
    const line = lineRef.current;
    const orb = orbRef.current;
    const ringProgress = ringProgressRef.current;
    const ringWrap = ringWrapRef.current;
    const faintIcon = faintIconRef.current;
    const lockedIcon = lockedIconRef.current;
    const readyIcon = readyIconRef.current;
    const label = labelRef.current;
    const pal = paletteRef.current;

    if (content) {
      content.style.transition = 'none';
      content.style.transform = visualPull > 0 ? `translate3d(0, ${visualPull}px, 0)` : '';
    }

    if (!slot) return;

    if (progress <= 0.001) {
      slot.style.transition = 'none';
      slot.style.opacity = '0';
      slot.style.transform = 'translate3d(0, -14px, 0)';
      return;
    }

    const isReady = progress >= 1;
    const slotOpacity = Math.min(1, progress * 3.4);
    const slotTranslateY = Math.min(0, -14 + Math.min(14, visualPull * 0.4));

    slot.style.transition = 'none';
    slot.style.opacity = String(slotOpacity);
    slot.style.transform = `translate3d(0, ${slotTranslateY}px, 0)`;

    if (line) {
      const scaleX = Math.min(1, 0.16 + progress * 0.84);
      line.style.opacity = String(Math.min(1, 0.35 + progress * 0.65));
      line.style.transform = `scaleX(${scaleX})`;
    }

    if (orb) {
      const orbScale = isReady ? 1.09 : progress < 0.25 ? 0.78 + progress * 0.45 : 0.89 + progress * 0.14;
      const orbOpacity = progress < 0.25 ? Math.max(0.25, progress * 3.2) : 1;
      orb.style.opacity = String(orbOpacity);
      orb.style.transform = `scale(${orbScale})`;
      orb.style.boxShadow = isReady ? pal.orbReadyGlow : 'none';
      orb.style.borderColor = isReady ? pal.line : pal.orbBorder;
    }

    if (ringWrap && ringProgress) {
      if (progress < 0.25) {
        ringWrap.style.opacity = '0';
      } else {
        const ringAlpha = Math.min(1, (progress - 0.25) / 0.14);
        ringWrap.style.opacity = String(ringAlpha);
        const offset = RING_CIRCUMFERENCE * (1 - Math.min(1, progress));
        ringProgress.style.strokeDashoffset = String(offset);
        ringProgress.style.stroke = isReady ? pal.ringReadyStroke : pal.ringStroke;
      }
    }

    if (faintIcon && lockedIcon && readyIcon) {
      if (progress < 0.25) {
        faintIcon.style.opacity = String(Math.min(0.85, progress * 3.4));
        lockedIcon.style.opacity = '0';
        readyIcon.style.opacity = '0';
      } else if (!isReady) {
        faintIcon.style.opacity = '0';
        lockedIcon.style.opacity = '1';
        readyIcon.style.opacity = '0';
      } else {
        faintIcon.style.opacity = '0';
        lockedIcon.style.opacity = '0';
        readyIcon.style.opacity = '1';
      }
    }

    if (label) {
      if (progress < 0.45) {
        label.style.opacity = '0';
        label.style.transform = 'translate3d(0, 4px, 0)';
      } else {
        const labelAlpha = Math.min(1, (progress - 0.45) / 0.18);
        label.style.opacity = String(labelAlpha);
        label.style.transform = 'translate3d(0, 0, 0)';
        label.style.color = isReady ? pal.readyLabelColor : pal.labelColor;
        const nextText = isReady
          ? 'Bırak — Özel Raf Açılıyor'
          : 'Özel alan için çekmeye devam et...';
        if (label.textContent !== nextText) {
          label.textContent = nextText;
        }
      }
    }
  }, []);

  const triggerEntranceTransition = useCallback(() => {
    if (curtainActiveRef.current) return;
    curtainActiveRef.current = true;
    clearCurtainTimers();
    hideSlotImmediately();

    onRevealRef.current();

    const tReset = window.setTimeout(() => {
      curtainActiveRef.current = false;
      resetContentImmediately();
    }, 320);

    curtainTimersRef.current = [tReset];
  }, [clearCurtainTimers, hideSlotImmediately, resetContentImmediately]);

  // Touch pull-down gesture bound to wrapper with scrollContainer inspection
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    let mode: 'idle' | 'undecided' | 'pull' | 'ignored' = 'idle';
    let scrollContainer: HTMLElement | null = null;
    let startX = 0;
    let startY = 0;
    let lastProgress = 0;
    let halfHapticFired = false;
    let readyHapticFired = false;

    const cancelPull = () => {
      const wasPulling = mode === 'pull' && lastProgress > 0;
      mode = 'idle';
      lastProgress = 0;
      halfHapticFired = false;
      readyHapticFired = false;
      if (wasPulling) {
        animateSnapBack();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      mode = 'idle';
      lastProgress = 0;
      halfHapticFired = false;
      readyHapticFired = false;

      if (!enabledRef.current || curtainActiveRef.current) return;
      if (e.touches.length !== 1) return;
      if (hasOpenModal()) return;
      if (hasActiveSelection()) return;

      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="slider"], [role="menu"]'
        )
      ) {
        return;
      }

      scrollContainer = findVerticalScrollContainer(wrapper);
      if (scrollContainer.scrollTop > 1) return;

      clearSnapBackTimer();
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      mode = 'undecided';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'ignored') return;
      if (!enabledRef.current || curtainActiveRef.current || e.touches.length !== 1) {
        cancelPull();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (mode === 'undecided') {
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX < DIRECTION_SLOP_PX && absY < DIRECTION_SLOP_PX) {
          return;
        }

        // Strict vertical-downward lock so horizontal MainTabPager swipes NEVER conflict
        if (
          dy > 0 &&
          absY > absX * 1.45 &&
          (!scrollContainer || scrollContainer.scrollTop <= 1)
        ) {
          mode = 'pull';
        } else {
          mode = 'ignored';
          return;
        }
      }

      if (mode === 'pull') {
        if (scrollContainer && scrollContainer.scrollTop > 1) {
          cancelPull();
          return;
        }

        if (dy <= DEAD_ZONE_PX) {
          if (lastProgress > 0) {
            lastProgress = 0;
            applyPullVisual(0, 0);
          }
          return;
        }

        if (e.cancelable) {
          e.preventDefault();
        }

        const effectiveDy = dy - DEAD_ZONE_PX;
        const visualPull = Math.min(110, Math.pow(effectiveDy, 0.78) * 1.65);
        const progress = Math.max(0, Math.min(1, effectiveDy / PULL_RANGE_PX));
        lastProgress = progress;

        if (progress >= 0.5 && !halfHapticFired) {
          halfHapticFired = true;
          safeVibrate(10);
        }
        if (progress >= 1 && !readyHapticFired) {
          readyHapticFired = true;
          safeVibrate([14, 30, 20]);
        }

        applyPullVisual(visualPull, progress);
      }
    };

    const onTouchEnd = () => {
      if (mode !== 'pull') {
        mode = 'idle';
        return;
      }
      const reachedThreshold = lastProgress >= 1;
      mode = 'idle';
      lastProgress = 0;
      halfHapticFired = false;
      readyHapticFired = false;

      if (reachedThreshold && enabledRef.current && !hasOpenModal()) {
        triggerEntranceTransition();
      } else {
        animateSnapBack();
      }
    };

    const onTouchCancel = () => cancelPull();
    const onWindowBlur = () => cancelPull();
    const onVisibilityChange = () => {
      if (document.hidden) cancelPull();
    };

    // Desktop silent shortcut: Alt + Shift + S when at top of library
    const onKeyDown = (e: KeyboardEvent) => {
      if (!enabledRef.current || curtainActiveRef.current) return;
      if (!e.altKey || !e.shiftKey) return;
      if (e.code !== 'KeyS' && e.key.toLowerCase() !== 's') return;
      if (hasOpenModal()) return;

      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }

      const sc = findVerticalScrollContainer(wrapper);
      if (sc.scrollTop > 1) return;

      e.preventDefault();
      triggerEntranceTransition();
    };

    wrapper.addEventListener('touchstart', onTouchStart, { passive: true });
    wrapper.addEventListener('touchmove', onTouchMove, { passive: false });
    wrapper.addEventListener('touchend', onTouchEnd, { passive: true });
    wrapper.addEventListener('touchcancel', onTouchCancel, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      wrapper.removeEventListener('touchstart', onTouchStart);
      wrapper.removeEventListener('touchmove', onTouchMove);
      wrapper.removeEventListener('touchend', onTouchEnd);
      wrapper.removeEventListener('touchcancel', onTouchCancel);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('keydown', onKeyDown);
      clearSnapBackTimer();
    };
  }, [
    animateSnapBack,
    applyPullVisual,
    clearSnapBackTimer,
    triggerEntranceTransition
  ]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      clearCurtainTimers();
      clearSnapBackTimer();
    };
  }, [clearCurtainTimers, clearSnapBackTimer]);

  return (
    <div ref={wrapperRef} className="relative w-full min-h-full">
      <div ref={contentRef} className="w-full min-h-full will-change-transform">
        {children}
      </div>

      {/* Top Hidden Compartment Pull Indicator (Portal pinned cleanly above transformed track) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={slotRef}
            aria-hidden="true"
            className="fixed top-0 left-0 right-0 z-[60] pointer-events-none flex flex-col items-center pt-[calc(var(--safe-top)+6px)] pb-3 will-change-transform"
            style={{
              opacity: 0,
              transform: 'translate3d(0, -14px, 0)',
              background: palette.slotBackdrop
            }}
          >
            {/* 2px top theme-aware glowing hairline */}
            <div
              ref={lineRef}
              className="fixed top-0 left-0 right-0 h-[2px] origin-center will-change-transform"
              style={{
                background: `linear-gradient(90deg, transparent 0%, ${palette.line} 50%, transparent 100%)`,
                boxShadow: palette.lineGlow,
                opacity: 0,
                transform: 'scaleX(0.15)'
              }}
            />

            {/* Circular SVG progress ring + central seal icon */}
            <div
              ref={orbRef}
              className="relative w-12 h-12 rounded-full flex items-center justify-center backdrop-blur-md border transition-shadow duration-150 will-change-transform mt-2"
              style={{
                backgroundColor: palette.orbBg,
                borderColor: palette.orbBorder
              }}
            >
              <svg
                ref={ringWrapRef}
                width="48"
                height="48"
                viewBox="0 0 48 48"
                className="absolute inset-0 -rotate-90"
                style={{ opacity: 0 }}
              >
                <circle
                  cx="24"
                  cy="24"
                  r={RING_RADIUS}
                  fill="none"
                  stroke={palette.ringTrack}
                  strokeWidth="2.25"
                />
                <circle
                  ref={ringProgressRef}
                  cx="24"
                  cy="24"
                  r={RING_RADIUS}
                  fill="none"
                  stroke={palette.ringStroke}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeDasharray={RING_CIRCUMFERENCE}
                  strokeDashoffset={RING_CIRCUMFERENCE}
                />
              </svg>

              <span
                ref={faintIconRef}
                className="absolute inset-0 flex items-center justify-center"
                style={{ opacity: 0, color: palette.iconColor }}
              >
                <EyeOff className="w-4 h-4" />
              </span>

              <span
                ref={lockedIconRef}
                className="absolute inset-0 flex items-center justify-center"
                style={{ opacity: 0, color: palette.iconColor }}
              >
                <Lock className="w-4 h-4" />
              </span>

              <span
                ref={readyIconRef}
                className="absolute inset-0 flex items-center justify-center"
                style={{ opacity: 0, color: palette.iconReadyColor }}
              >
                <LockOpen className="w-4 h-4" />
              </span>
            </div>

            {/* Subtle reveal prompt */}
            <div
              ref={labelRef}
              className="mt-2 text-[11px] font-medium tracking-wide text-center px-4 will-change-transform"
              style={{
                opacity: 0,
                color: palette.labelColor,
                transform: 'translate3d(0, 4px, 0)'
              }}
            />
          </div>,
          document.body
        )}
    </div>
  );
}

interface SecretEntranceCurtainProps {
  triggerNonce: number;
  onPeak: () => void;
}

export function SecretEntranceCurtain({ triggerNonce, onPeak }: SecretEntranceCurtainProps) {
  const [appTheme] = useAppTheme();
  const palette = getThemePalette(appTheme);
  const onPeakRef = useRef(onPeak);
  onPeakRef.current = onPeak;

  const [phase, setPhase] = useState<CurtainPhase>('idle');
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (triggerNonce <= 0) return;
    const reduced = prefersReducedMotion();
    const enterDuration = reduced ? 140 : 210;
    const holdDuration = reduced ? 20 : 30;
    const fadeDuration = reduced ? 140 : 200;

    setPhase('entering');
    setExpanded(false);

    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setExpanded(true);
      });
    });

    const tPeak = window.setTimeout(() => {
      onPeakRef.current();
    }, enterDuration);

    const tFade = window.setTimeout(() => {
      setPhase('fading');
    }, enterDuration + holdDuration);

    const tDone = window.setTimeout(() => {
      setPhase('idle');
      setExpanded(false);
    }, enterDuration + holdDuration + fadeDuration + 20);

    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      window.clearTimeout(tPeak);
      window.clearTimeout(tFade);
      window.clearTimeout(tDone);
    };
  }, [triggerNonce]);

  if (phase === 'idle' || typeof document === 'undefined') {
    return null;
  }

  const reduced = prefersReducedMotion();

  return createPortal(
    <div
      aria-hidden="true"
      className="fixed inset-0 z-[92] pointer-events-none backdrop-blur-xl will-change-transform"
      style={{
        background: palette.curtainBg,
        clipPath: reduced
          ? 'none'
          : expanded
          ? 'circle(155% at 50% 0%)'
          : 'circle(0% at 50% 0%)',
        opacity: phase === 'fading' ? 0 : expanded ? 1 : 0.18,
        transition: reduced
          ? 'opacity 140ms ease-out'
          : phase === 'fading'
          ? 'opacity 200ms cubic-bezier(0.22, 1, 0.36, 1)'
          : 'clip-path 210ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out'
      }}
    />,
    document.body
  );
}
