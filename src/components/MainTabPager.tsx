import { useEffect, useRef, type ReactNode } from 'react';
import type { MainTab } from './MainTabBar';

interface MainTabPagerProps {
  activeTab: MainTab;
  onChangeTab: (tab: MainTab) => void;
  disabled?: boolean;
  bottomSpacerHeight?: number;
  libraryPanel: ReactNode;
  scraperPanel: ReactNode;
}

const SLIDE_TRANSITION = 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';
const DIRECTION_LOCK_PX = 12;
const EDGE_GUARD_PX = 16;

function hasOpenModal(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"][aria-modal="true"]:not([aria-hidden="true"]), [role="alertdialog"][aria-modal="true"]:not([aria-hidden="true"])'
    )
  );
}

function isInsideHorizontalScrollable(
  target: HTMLElement | null,
  boundary: HTMLElement | null
): boolean {
  let node: HTMLElement | null = target;
  while (node && node !== boundary && node !== document.body) {
    if (node.scrollWidth > node.clientWidth + 4) {
      const style = window.getComputedStyle(node);
      if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function MainTabPager({
  activeTab,
  onChangeTab,
  disabled = false,
  bottomSpacerHeight = 0,
  libraryPanel,
  scraperPanel
}: MainTabPagerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<MainTab>(activeTab);
  const onChangeTabRef = useRef(onChangeTab);
  const disabledRef = useRef(disabled);

  const isInitialSyncRef = useRef(true);

  activeTabRef.current = activeTab;
  onChangeTabRef.current = onChangeTab;
  disabledRef.current = disabled;

  // Sync smooth slide transform whenever activeTab changes (from buttons, back key, or swipe)
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const skipTransition = isInitialSyncRef.current || prefersReducedMotion();
    isInitialSyncRef.current = false;
    track.style.transition = skipTransition ? 'none' : SLIDE_TRANSITION;
    track.style.transform =
      activeTab === 'library' ? 'translate3d(0%, 0, 0)' : 'translate3d(-50%, 0, 0)';
  }, [activeTab]);

  // Bidirectional finger-tracking horizontal pager gesture with strict vertical scroll protection
  useEffect(() => {
    const container = containerRef.current;
    const track = trackRef.current;
    if (!container || !track) return;

    let mode: 'idle' | 'undecided' | 'horizontal' | 'vertical' = 'idle';
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lockOffsetX = 0;
    let lastDeltaX = 0;
    let viewportW = 0;
    let startIndex = 0;

    const resetVisualToTab = (tab: MainTab) => {
      track.style.transition = prefersReducedMotion() ? 'none' : SLIDE_TRANSITION;
      track.style.transform =
        tab === 'library' ? 'translate3d(0%, 0, 0)' : 'translate3d(-50%, 0, 0)';
    };

    const onTouchStart = (e: TouchEvent) => {
      mode = 'idle';
      if (disabledRef.current) return;
      if (e.touches.length !== 1) return;
      if (hasOpenModal()) return;

      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;

      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="slider"], [role="menu"], [data-swipe-ignore="true"]'
        )
      ) {
        return;
      }

      if (isInsideHorizontalScrollable(target, container)) {
        return;
      }

      const rect = container.getBoundingClientRect();
      viewportW = rect.width || window.innerWidth || document.documentElement.clientWidth || 0;
      if (viewportW <= 0) return;

      const touch = e.touches[0];
      if (touch.clientX < EDGE_GUARD_PX || touch.clientX > viewportW - EDGE_GUARD_PX) {
        return;
      }

      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      lockOffsetX = 0;
      lastDeltaX = 0;
      startIndex = activeTabRef.current === 'library' ? 0 : 1;
      mode = 'undecided';
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'vertical') return;
      if (disabledRef.current || e.touches.length !== 1) {
        if (mode === 'horizontal') {
          resetVisualToTab(activeTabRef.current);
        }
        mode = 'idle';
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (mode === 'undecided') {
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (absX < DIRECTION_LOCK_PX && absY < DIRECTION_LOCK_PX) {
          return;
        }

        // Strict vertical-first lock so scrolling lists never stutters
        if (absY >= absX) {
          mode = 'vertical';
          return;
        }

        // Only allow dragging toward the adjacent screen (left on Library, right on Scraper)
        const draggingTowardAdjacent =
          (startIndex === 0 && dx < 0) || (startIndex === 1 && dx > 0);
        if (!draggingTowardAdjacent) {
          mode = 'vertical';
          return;
        }

        mode = 'horizontal';
        lockOffsetX = dx;
        track.style.transition = 'none';
      }

      if (mode === 'horizontal') {
        if (e.cancelable) {
          e.preventDefault();
        }
        const dragDx = dx - lockOffsetX;
        lastDeltaX = dragDx;
        const basePx = startIndex === 0 ? 0 : -viewportW;
        const clampedPx = Math.max(-viewportW, Math.min(0, basePx + dragDx));
        track.style.transform = `translate3d(${clampedPx}px, 0, 0)`;
      }
    };

    const finishDrag = (cancelled: boolean) => {
      if (mode !== 'horizontal') {
        mode = 'idle';
        return;
      }
      mode = 'idle';

      const elapsedMs = Math.max(1, Date.now() - startTime);
      const distanceThreshold = Math.min(70, Math.round(viewportW * 0.2));
      const isQuickFlick = Math.abs(lastDeltaX) >= 38 && elapsedMs < 260;

      let nextTab: MainTab = startIndex === 0 ? 'library' : 'scraper';
      if (!cancelled && !disabledRef.current && !hasOpenModal()) {
        if (
          startIndex === 0 &&
          (lastDeltaX <= -distanceThreshold || (lastDeltaX < 0 && isQuickFlick))
        ) {
          nextTab = 'scraper';
        } else if (
          startIndex === 1 &&
          (lastDeltaX >= distanceThreshold || (lastDeltaX > 0 && isQuickFlick))
        ) {
          nextTab = 'library';
        }
      }

      resetVisualToTab(nextTab);
      if (nextTab !== activeTabRef.current) {
        onChangeTabRef.current(nextTab);
      }
    };

    const cancelActiveDrag = () => {
      if (mode === 'horizontal') {
        mode = 'idle';
        resetVisualToTab(activeTabRef.current);
        return;
      }
      mode = 'idle';
    };

    const onTouchEnd = () => finishDrag(false);
    const onTouchCancel = () => finishDrag(true);
    const onWindowBlur = () => cancelActiveDrag();
    const onVisibilityChange = () => {
      if (document.hidden) cancelActiveDrag();
    };

    container.addEventListener('touchstart', onTouchStart, { passive: true });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd, { passive: true });
    container.addEventListener('touchcancel', onTouchCancel, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', onTouchCancel);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-dvh overflow-hidden touch-pan-y"
    >
      <div
        ref={trackRef}
        className="flex w-[200%] h-full will-change-transform"
      >
        <div
          className="w-1/2 h-full shrink-0 overflow-y-auto overflow-x-hidden overscroll-y-contain"
          aria-hidden={activeTab !== 'library'}
          inert={activeTab !== 'library'}
        >
          {libraryPanel}
          {bottomSpacerHeight > 0 && (
            <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />
          )}
        </div>

        <div
          className="w-1/2 h-full shrink-0 overflow-y-auto overflow-x-hidden overscroll-y-contain"
          aria-hidden={activeTab !== 'scraper'}
          inert={activeTab !== 'scraper'}
        >
          {scraperPanel}
          {bottomSpacerHeight > 0 && (
            <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />
          )}
        </div>
      </div>
    </div>
  );
}
