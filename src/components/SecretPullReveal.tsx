import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw } from 'lucide-react';
import { useAppTheme, type AppTheme } from '../utils/theme';

interface SecretPullRevealProps {
  enabled: boolean;
  onReveal: () => void;
  onRefresh?: () => void | Promise<void>;
  children: ReactNode;
}

const DEAD_ZONE_PX = 26;
const DIRECTION_SLOP_PX = 8;
const CAPSULE_SETTLE_DY_PX = 130;
const CAPSULE_HIDDEN_Y_PX = -48;
const CAPSULE_REST_Y_PX = 64;
const NORMAL_REFRESH_MIN_DY_PX = 85;
const START_Y_MAX_RATIO = 0.36;
const BREAK_MIN_DY_PX = 400;
const BREAK_MIN_DY_RATIO = 0.64;
const BREAK_MIN_Y_RATIO = 0.78;
const MAX_BASE_SHIFT_PX = 38;
const BREAK_GIVE_EXTRA_PX = 9;
const SNAP_BACK_MS = 240;
const REFRESH_SPIN_MS = 450;
const REFRESH_DISMISS_MS = 220;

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

function getCamouflageThemeTokens(theme: AppTheme) {
  switch (theme) {
    case 'oled':
      return {
        capsuleBg: 'rgba(14, 14, 18, 0.96)',
        capsuleBorder: 'rgba(255, 255, 255, 0.16)',
        capsuleShadow: '0 6px 22px rgba(0, 0, 0, 0.78)',
        iconColor: '#CBD5E1',
        breakBorder: 'rgba(196, 181, 253, 0.68)',
        breakShadow:
          '0 8px 24px rgba(168, 85, 247, 0.34), 0 0 0 1px rgba(196, 181, 253, 0.28)',
        curtainBg:
          'radial-gradient(ellipse 90% 70% at 50% 42%, rgba(28, 22, 46, 0.96) 0%, rgba(0, 0, 0, 0.98) 68%, #000000 100%)'
      };
    case 'cream':
      return {
        capsuleBg: 'rgba(255, 252, 246, 0.96)',
        capsuleBorder: 'rgba(180, 164, 140, 0.5)',
        capsuleShadow: '0 6px 18px rgba(36, 30, 26, 0.14)',
        iconColor: '#574C43',
        breakBorder: 'rgba(109, 40, 217, 0.54)',
        breakShadow:
          '0 8px 22px rgba(109, 40, 217, 0.22), 0 0 0 1px rgba(109, 40, 217, 0.22)',
        curtainBg:
          'radial-gradient(ellipse 90% 70% at 50% 42%, rgba(236, 226, 210, 0.96) 0%, rgba(246, 240, 228, 0.98) 68%, #F6F0E4 100%)'
      };
    case 'neon-green':
      return {
        capsuleBg: 'rgba(10, 18, 14, 0.95)',
        capsuleBorder: 'rgba(0, 230, 118, 0.24)',
        capsuleShadow: '0 6px 20px rgba(0, 0, 0, 0.58)',
        iconColor: '#A7C9B5',
        breakBorder: 'rgba(0, 230, 118, 0.72)',
        breakShadow:
          '0 8px 24px rgba(0, 230, 118, 0.32), 0 0 0 1px rgba(0, 230, 118, 0.32)',
        curtainBg:
          'radial-gradient(ellipse 90% 70% at 50% 42%, rgba(10, 26, 19, 0.96) 0%, rgba(5, 10, 8, 0.98) 68%, #050A08 100%)'
      };
    case 'oblivion':
    default:
      return {
        capsuleBg: 'rgba(20, 16, 36, 0.94)',
        capsuleBorder: 'rgba(148, 163, 184, 0.22)',
        capsuleShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
        iconColor: '#CBD5E1',
        breakBorder: 'rgba(167, 139, 250, 0.72)',
        breakShadow:
          '0 8px 24px rgba(139, 92, 246, 0.36), 0 0 0 1px rgba(167, 139, 250, 0.32)',
        curtainBg:
          'radial-gradient(ellipse 90% 70% at 50% 42%, rgba(24, 17, 46, 0.96) 0%, rgba(7, 5, 14, 0.98) 68%, #07050E 100%)'
      };
  }
}

export function SecretPullReveal({
  enabled,
  onReveal,
  onRefresh,
  children
}: SecretPullRevealProps) {
  const [appTheme] = useAppTheme();
  const tokens = getCamouflageThemeTokens(appTheme);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // Portal refresh capsule refs (imperatively updated at 60 FPS with zero React re-renders)
  const capsuleWrapRef = useRef<HTMLDivElement>(null);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const iconWrapRef = useRef<HTMLSpanElement>(null);

  const enabledRef = useRef(enabled);
  const onRevealRef = useRef(onReveal);
  const onRefreshRef = useRef(onRefresh);
  const tokensRef = useRef(tokens);

  const curtainActiveRef = useRef(false);
  const refreshingRef = useRef(false);
  const breakGiveUntilRef = useRef(0);
  const snapBackTimerRef = useRef<number | null>(null);
  const refreshSpinTimerRef = useRef<number | null>(null);
  const refreshDismissTimerRef = useRef<number | null>(null);
  const breakBounceTimerRef = useRef<number | null>(null);
  const curtainResetTimerRef = useRef<number | null>(null);

  enabledRef.current = enabled;
  onRevealRef.current = onReveal;
  onRefreshRef.current = onRefresh;
  tokensRef.current = tokens;

  const clearAllTimers = useCallback(() => {
    if (snapBackTimerRef.current !== null) {
      window.clearTimeout(snapBackTimerRef.current);
      snapBackTimerRef.current = null;
    }
    if (refreshSpinTimerRef.current !== null) {
      window.clearTimeout(refreshSpinTimerRef.current);
      refreshSpinTimerRef.current = null;
    }
    if (refreshDismissTimerRef.current !== null) {
      window.clearTimeout(refreshDismissTimerRef.current);
      refreshDismissTimerRef.current = null;
    }
    if (breakBounceTimerRef.current !== null) {
      window.clearTimeout(breakBounceTimerRef.current);
      breakBounceTimerRef.current = null;
    }
    if (curtainResetTimerRef.current !== null) {
      window.clearTimeout(curtainResetTimerRef.current);
      curtainResetTimerRef.current = null;
    }
  }, []);

  const hideCapsuleImmediately = useCallback(() => {
    const wrap = capsuleWrapRef.current;
    const capsule = capsuleRef.current;
    const iconWrap = iconWrapRef.current;
    const tk = tokensRef.current;

    if (wrap) {
      wrap.style.transition = 'none';
      wrap.style.opacity = '0';
      wrap.style.transform = `translate3d(-50%, ${CAPSULE_HIDDEN_Y_PX}px, 0) scale(0.86)`;
    }
    if (capsule) {
      capsule.style.transition = 'none';
      capsule.style.transform = 'scale(1)';
      capsule.style.borderColor = tk.capsuleBorder;
      capsule.style.boxShadow = tk.capsuleShadow;
    }
    if (iconWrap) {
      iconWrap.classList.remove('animate-spin');
      iconWrap.style.transform = 'rotate(0deg)';
    }
  }, []);

  const resetAllVisualsImmediately = useCallback(() => {
    clearAllTimers();
    refreshingRef.current = false;
    curtainActiveRef.current = false;
    breakGiveUntilRef.current = 0;
    const content = contentRef.current;
    if (content) {
      content.style.transition = '';
      content.style.transform = '';
    }
    hideCapsuleImmediately();
  }, [clearAllTimers, hideCapsuleImmediately]);

  // Case A: Short pull (< 85px) or cancelled pull — quietly snap back
  const animateSnapBack = useCallback(() => {
    if (snapBackTimerRef.current !== null) {
      window.clearTimeout(snapBackTimerRef.current);
      snapBackTimerRef.current = null;
    }
    if (breakBounceTimerRef.current !== null) {
      window.clearTimeout(breakBounceTimerRef.current);
      breakBounceTimerRef.current = null;
    }

    const reduced = prefersReducedMotion();
    const content = contentRef.current;
    const wrap = capsuleWrapRef.current;
    const capsule = capsuleRef.current;
    const tk = tokensRef.current;

    if (content) {
      content.style.transition = reduced
        ? 'none'
        : `transform ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      content.style.transform = 'translate3d(0, 0, 0)';
    }
    if (wrap) {
      wrap.style.transition = reduced
        ? 'none'
        : `opacity ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      wrap.style.opacity = '0';
      wrap.style.transform = `translate3d(-50%, ${CAPSULE_HIDDEN_Y_PX}px, 0) scale(0.86)`;
    }
    if (capsule) {
      capsule.style.transition = reduced
        ? 'none'
        : `transform ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease, box-shadow 180ms ease`;
      capsule.style.transform = 'scale(1)';
      capsule.style.borderColor = tk.capsuleBorder;
      capsule.style.boxShadow = tk.capsuleShadow;
    }

    if (reduced) {
      resetAllVisualsImmediately();
      return;
    }

    snapBackTimerRef.current = window.setTimeout(() => {
      snapBackTimerRef.current = null;
      const c = contentRef.current;
      if (c) {
        c.style.transition = '';
        c.style.transform = '';
      }
      hideCapsuleImmediately();
    }, SNAP_BACK_MS + 20);
  }, [hideCapsuleImmediately, resetAllVisualsImmediately]);

  // Case B: Normal pull (>= 85px and NOT broken) — full camouflaged pull-to-refresh spin
  const runCamouflagedRefresh = useCallback(() => {
    clearAllTimers();
    refreshingRef.current = true;

    const reduced = prefersReducedMotion();
    const content = contentRef.current;
    const wrap = capsuleWrapRef.current;
    const capsule = capsuleRef.current;
    const iconWrap = iconWrapRef.current;
    const tk = tokensRef.current;

    // Smoothly return library surface to rest while spinner stays at top
    if (content) {
      content.style.transition = reduced
        ? 'none'
        : `transform ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      content.style.transform = 'translate3d(0, 0, 0)';
    }

    if (wrap) {
      wrap.style.transition = reduced
        ? 'none'
        : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease-out';
      wrap.style.opacity = '1';
      wrap.style.transform = `translate3d(-50%, ${CAPSULE_REST_Y_PX}px, 0) scale(1)`;
    }

    if (capsule) {
      capsule.style.transition = 'transform 160ms ease-out, border-color 160ms ease, box-shadow 160ms ease';
      capsule.style.transform = 'scale(1)';
      capsule.style.borderColor = tk.capsuleBorder;
      capsule.style.boxShadow = tk.capsuleShadow;
    }

    if (iconWrap) {
      iconWrap.style.transform = '';
      if (!reduced) {
        iconWrap.classList.add('animate-spin');
      }
    }

    // Silently refresh library data behind the camouflaged spinner
    try {
      void onRefreshRef.current?.();
    } catch {
      // Ignore refresh errors
    }

    const spinDuration = reduced ? 180 : REFRESH_SPIN_MS;
    const dismissDuration = reduced ? 120 : REFRESH_DISMISS_MS;

    refreshSpinTimerRef.current = window.setTimeout(() => {
      refreshSpinTimerRef.current = null;
      const w = capsuleWrapRef.current;
      if (w) {
        w.style.transition = reduced
          ? 'none'
          : `opacity ${dismissDuration}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${dismissDuration}ms cubic-bezier(0.22, 1, 0.36, 1)`;
        w.style.opacity = '0';
        w.style.transform = `translate3d(-50%, ${CAPSULE_REST_Y_PX - 26}px, 0) scale(0.68)`;
      }

      refreshDismissTimerRef.current = window.setTimeout(() => {
        refreshDismissTimerRef.current = null;
        refreshingRef.current = false;
        const c = contentRef.current;
        if (c) {
          c.style.transition = '';
          c.style.transform = '';
        }
        hideCapsuleImmediately();
      }, dismissDuration + 20);
    }, spinDuration);
  }, [clearAllTimers, hideCapsuleImmediately]);

  // Case C: Break reached & released — dissolve cleanly into Secret Vault
  const triggerEntranceTransition = useCallback(() => {
    if (curtainActiveRef.current) return;
    clearAllTimers();
    refreshingRef.current = false;
    curtainActiveRef.current = true;
    hideCapsuleImmediately();

    onRevealRef.current();

    curtainResetTimerRef.current = window.setTimeout(() => {
      curtainResetTimerRef.current = null;
      curtainActiveRef.current = false;
      const content = contentRef.current;
      if (content) {
        content.style.transition = '';
        content.style.transform = '';
      }
      hideCapsuleImmediately();
    }, 440);
  }, [clearAllTimers, hideCapsuleImmediately]);

  const applyPullVisual = useCallback(
    (dy: number, isBreakReached: boolean, breakJustChanged: 'entered' | 'exited' | 'none') => {
      const content = contentRef.current;
      const wrap = capsuleWrapRef.current;
      const capsule = capsuleRef.current;
      const iconWrap = iconWrapRef.current;
      const tk = tokensRef.current;
      const reduced = prefersReducedMotion();

      if (dy <= DEAD_ZONE_PX) {
        if (content) {
          content.style.transition = 'none';
          content.style.transform = '';
        }
        hideCapsuleImmediately();
        return;
      }

      const effectiveDy = dy - DEAD_ZONE_PX;

      // Heavy rubber-band resistance: max ~38px even across full-screen pulls,
      // plus subtle +9px physical give when break threshold snaps open
      const baseShift = Math.min(MAX_BASE_SHIFT_PX, Math.pow(effectiveDy, 0.54) * 1.15);
      const visualShift = isBreakReached ? baseShift + BREAK_GIVE_EXTRA_PX : baseShift;

      if (breakJustChanged !== 'none' && !reduced) {
        breakGiveUntilRef.current = performance.now() + 145;
      }

      if (content) {
        if (!reduced && performance.now() < breakGiveUntilRef.current) {
          content.style.transition = 'transform 135ms cubic-bezier(0.22, 1, 0.36, 1)';
        } else {
          content.style.transition = 'none';
        }
        content.style.transform = `translate3d(0, ${visualShift}px, 0)`;
      }

      // Glide ordinary refresh capsule smoothly from top edge into top ~64px between 26..130px
      const glideProgress = Math.max(
        0,
        Math.min(1, effectiveDy / (CAPSULE_SETTLE_DY_PX - DEAD_ZONE_PX))
      );
      const capsuleY =
        CAPSULE_HIDDEN_Y_PX + (CAPSULE_REST_Y_PX - CAPSULE_HIDDEN_Y_PX) * glideProgress;
      const capsuleOpacity = Math.max(0, Math.min(1, effectiveDy / 56));

      if (wrap) {
        wrap.style.transition = 'none';
        wrap.style.opacity = String(capsuleOpacity);
        wrap.style.transform = `translate3d(-50%, ${capsuleY}px, 0) scale(1)`;
      }

      // Inner refresh arc rotates with progressively heavier angular resistance
      if (iconWrap) {
        iconWrap.classList.remove('animate-spin');
        const rotationDeg = Math.pow(effectiveDy, 0.72) * 3.8;
        iconWrap.style.transform = `rotate(${rotationDeg}deg)`;
      }

      if (capsule) {
        if (breakJustChanged === 'entered') {
          if (breakBounceTimerRef.current !== null) {
            window.clearTimeout(breakBounceTimerRef.current);
            breakBounceTimerRef.current = null;
          }
          capsule.style.borderColor = tk.breakBorder;
          capsule.style.boxShadow = tk.breakShadow;

          if (reduced) {
            capsule.style.transition = 'border-color 140ms ease, box-shadow 140ms ease';
            capsule.style.transform = 'scale(1.04)';
          } else {
            // Subtle tactile spring pop: 1 -> 1.14 -> 1.04
            capsule.style.transition =
              'transform 120ms cubic-bezier(0.22, 1, 0.36, 1), border-color 160ms ease, box-shadow 160ms ease';
            capsule.style.transform = 'scale(1.14)';
            breakBounceTimerRef.current = window.setTimeout(() => {
              breakBounceTimerRef.current = null;
              const cap = capsuleRef.current;
              if (!cap) return;
              cap.style.transition = 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)';
              cap.style.transform = 'scale(1.04)';
            }, 120);
          }
        } else if (breakJustChanged === 'exited') {
          if (breakBounceTimerRef.current !== null) {
            window.clearTimeout(breakBounceTimerRef.current);
            breakBounceTimerRef.current = null;
          }
          capsule.style.transition = reduced
            ? 'none'
            : 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), border-color 160ms ease, box-shadow 160ms ease';
          capsule.style.transform = 'scale(1)';
          capsule.style.borderColor = tk.capsuleBorder;
          capsule.style.boxShadow = tk.capsuleShadow;
        } else if (!isBreakReached) {
          capsule.style.borderColor = tk.capsuleBorder;
          capsule.style.boxShadow = tk.capsuleShadow;
        }
      }
    },
    [hideCapsuleImmediately]
  );

  // Reset immediately if disabled mid-interaction (e.g. tab switch, modal opens, secret mode changes)
  useEffect(() => {
    if (!enabled && !curtainActiveRef.current) {
      resetAllVisualsImmediately();
    }
  }, [enabled, resetAllVisualsImmediately]);

  // High-resistance full-viewport pull gesture bound to wrapper with scrollContainer inspection
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    let mode: 'idle' | 'undecided' | 'pull' | 'ignored' = 'idle';
    let scrollContainer: HTMLElement | null = null;
    let startX = 0;
    let startY = 0;
    let lastDy = 0;
    let isBreakReached = false;

    const cancelPull = () => {
      const wasActivePull = mode === 'pull' && lastDy > DEAD_ZONE_PX;
      mode = 'idle';
      lastDy = 0;
      isBreakReached = false;
      if (wasActivePull && !refreshingRef.current && !curtainActiveRef.current) {
        animateSnapBack();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      mode = 'idle';
      lastDy = 0;
      isBreakReached = false;

      if (!enabledRef.current || curtainActiveRef.current || refreshingRef.current) return;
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

      const touch = e.touches[0];
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if (vh <= 0) return;

      // Must start in the upper portion of the screen (<= 36% of viewport height)
      if (touch.clientY > vh * START_Y_MAX_RATIO) {
        return;
      }

      if (snapBackTimerRef.current !== null) {
        window.clearTimeout(snapBackTimerRef.current);
        snapBackTimerRef.current = null;
      }

      startX = touch.clientX;
      startY = touch.clientY;
      mode = 'undecided';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'ignored') return;
      if (
        !enabledRef.current ||
        curtainActiveRef.current ||
        refreshingRef.current ||
        e.touches.length !== 1
      ) {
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

        // Strict vertical-downward lock (> 1.5x horizontal) so MainTabPager swipes NEVER conflict
        if (
          dy > 0 &&
          absY > absX * 1.5 &&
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
          const hadPull = lastDy > DEAD_ZONE_PX;
          const hadBreak = isBreakReached;
          lastDy = Math.max(0, dy);
          isBreakReached = false;
          if (hadPull || hadBreak) {
            applyPullVisual(0, false, hadBreak ? 'exited' : 'none');
          }
          return;
        }

        if (e.cancelable) {
          e.preventDefault();
        }

        lastDy = dy;
        const vh = window.innerHeight || document.documentElement.clientHeight || 800;
        const breakMinDistance = Math.max(BREAK_MIN_DY_PX, Math.round(vh * BREAK_MIN_DY_RATIO));
        const breakMinCurrentY = vh * BREAK_MIN_Y_RATIO;
        const nextBreakReached = dy >= breakMinDistance && touch.clientY >= breakMinCurrentY;

        let breakChange: 'entered' | 'exited' | 'none' = 'none';
        if (nextBreakReached && !isBreakReached) {
          isBreakReached = true;
          breakChange = 'entered';
          safeVibrate([12, 26, 18]);
        } else if (!nextBreakReached && isBreakReached) {
          isBreakReached = false;
          breakChange = 'exited';
        }

        applyPullVisual(dy, isBreakReached, breakChange);
      }
    };

    const onTouchEnd = () => {
      if (mode !== 'pull') {
        mode = 'idle';
        return;
      }

      const finalDy = lastDy;
      const reachedBreak = isBreakReached;
      mode = 'idle';
      lastDy = 0;
      isBreakReached = false;

      if (!enabledRef.current || hasOpenModal()) {
        animateSnapBack();
        return;
      }

      if (reachedBreak) {
        // Case C: Resistance broken at bottom of viewport -> open Secret Vault
        triggerEntranceTransition();
      } else if (finalDy >= NORMAL_REFRESH_MIN_DY_PX) {
        // Case B: Normal pull-to-refresh -> camouflaged spin & silent library reload
        runCamouflagedRefresh();
      } else {
        // Case A: Short pull (< 85px) -> silently snap back
        animateSnapBack();
      }
    };

    const onTouchCancel = () => cancelPull();
    const onWindowBlur = () => {
      if (mode === 'pull' || refreshingRef.current) {
        mode = 'idle';
        lastDy = 0;
        isBreakReached = false;
        resetAllVisualsImmediately();
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        mode = 'idle';
        lastDy = 0;
        isBreakReached = false;
        resetAllVisualsImmediately();
      }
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
      clearAllTimers();
    };
  }, [
    animateSnapBack,
    applyPullVisual,
    clearAllTimers,
    resetAllVisualsImmediately,
    runCamouflagedRefresh,
    triggerEntranceTransition
  ]);

  // Final cleanup on unmount
  useEffect(() => {
    return () => {
      clearAllTimers();
    };
  }, [clearAllTimers]);

  return (
    <div ref={wrapperRef} className="relative w-full min-h-full">
      <div ref={contentRef} className="w-full min-h-full will-change-transform">
        {children}
      </div>

      {/* Ordinary, fully camouflaged circular pull-to-refresh capsule (zero locks, zero text) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={capsuleWrapRef}
            aria-hidden="true"
            className="fixed left-1/2 top-[var(--safe-top)] z-[60] pointer-events-none will-change-transform"
            style={{
              opacity: 0,
              transform: `translate3d(-50%, ${CAPSULE_HIDDEN_Y_PX}px, 0) scale(0.86)`
            }}
          >
            <div
              ref={capsuleRef}
              className="w-10 h-10 rounded-full border backdrop-blur-md flex items-center justify-center will-change-transform"
              style={{
                backgroundColor: tokens.capsuleBg,
                borderColor: tokens.capsuleBorder,
                boxShadow: tokens.capsuleShadow
              }}
            >
              <span
                ref={iconWrapRef}
                className="flex items-center justify-center will-change-transform"
                style={{ color: tokens.iconColor }}
              >
                <RefreshCw className="w-[18px] h-[18px]" strokeWidth={2.1} />
              </span>
            </div>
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
  const tokens = getCamouflageThemeTokens(appTheme);
  const onPeakRef = useRef(onPeak);
  onPeakRef.current = onPeak;

  const [phase, setPhase] = useState<CurtainPhase>('idle');
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (triggerNonce <= 0) return;
    const reduced = prefersReducedMotion();
    const enterDuration = reduced ? 130 : 200;
    const holdDuration = reduced ? 20 : 25;
    const fadeDuration = reduced ? 130 : 195;

    setPhase('entering');
    setVisible(false);

    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setVisible(true);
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
      setVisible(false);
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
      className="fixed inset-0 z-[92] pointer-events-none will-change-transform"
      style={{
        background: tokens.curtainBg,
        opacity: phase === 'fading' ? 0 : visible ? 1 : 0,
        transform: reduced
          ? 'none'
          : phase === 'fading'
          ? 'scale(1.02)'
          : visible
          ? 'scale(1)'
          : 'scale(0.96)',
        transition: reduced
          ? 'opacity 130ms ease-out'
          : phase === 'fading'
          ? 'opacity 195ms cubic-bezier(0.22, 1, 0.36, 1), transform 195ms cubic-bezier(0.22, 1, 0.36, 1)'
          : 'opacity 200ms cubic-bezier(0.22, 1, 0.36, 1), transform 200ms cubic-bezier(0.22, 1, 0.36, 1)'
      }}
    />,
    document.body
  );
}
