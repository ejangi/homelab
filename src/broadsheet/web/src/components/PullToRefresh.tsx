import { RefreshCw } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";

const MAX_PULL = 92;
const TRIGGER_PULL = 58;
const HOLD_PULL = 48;

export interface PullToRefreshState {
  pullDistance: number;
  isPulling: boolean;
  isRefreshing: boolean;
  isArmed: boolean;
}

export function usePullToRefresh(
  enabled: boolean,
  onRefresh: () => Promise<void>
): PullToRefreshState {
  const [pullDistance, setPullDistance] = useState(0);
  const [isPulling, setIsPulling] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const enabledRef = useRef(enabled);
  const onRefreshRef = useRef(onRefresh);
  const refreshingRef = useRef(false);
  const pullRef = useRef(0);

  enabledRef.current = enabled;
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    let tracking = false;
    let pulling = false;
    let startY = 0;
    let startX = 0;

    const getScrollTop = () =>
      window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;

    const onTouchStart = (e: TouchEvent) => {
      if (!enabledRef.current || refreshingRef.current) return;
      if (e.touches.length !== 1) return;
      if (getScrollTop() > 0) return;

      const t = e.touches[0];
      startY = t.clientY;
      startX = t.clientX;
      tracking = true;
      pulling = false;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || refreshingRef.current) return;
      if (e.touches.length !== 1) {
        tracking = false;
        pulling = false;
        pullRef.current = 0;
        setPullDistance(0);
        setIsPulling(false);
        return;
      }

      const t = e.touches[0];
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;

      if (!pulling) {
        if (getScrollTop() > 0 || dy < 0 || Math.abs(dx) > Math.abs(dy)) {
          tracking = false;
          return;
        }
        if (dy > 8) {
          pulling = true;
          setIsPulling(true);
        } else {
          return;
        }
      }

      if (dy <= 0) {
        pullRef.current = 0;
        setPullDistance(0);
        return;
      }

      if (e.cancelable) {
        e.preventDefault();
      }

      const eased = MAX_PULL * (1 - Math.exp(-dy / 165));
      pullRef.current = eased;
      setPullDistance(eased);
    };

    const finishGesture = async () => {
      if (!tracking && !pulling) return;
      const distance = pullRef.current;
      tracking = false;
      pulling = false;
      setIsPulling(false);

      if (distance >= TRIGGER_PULL && !refreshingRef.current) {
        refreshingRef.current = true;
        setIsRefreshing(true);
        pullRef.current = HOLD_PULL;
        setPullDistance(HOLD_PULL);
        const started = Date.now();
        try {
          await onRefreshRef.current();
        } catch {
          // ignore refresh errors; UI keeps existing stories
        } finally {
          const elapsed = Date.now() - started;
          if (elapsed < 350) {
            await new Promise((r) => setTimeout(r, 350 - elapsed));
          }
          refreshingRef.current = false;
          setIsRefreshing(false);
          pullRef.current = 0;
          setPullDistance(0);
        }
      } else {
        pullRef.current = 0;
        setPullDistance(0);
      }
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", finishGesture, { passive: true });
    window.addEventListener("touchcancel", finishGesture, { passive: true });

    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", finishGesture);
      window.removeEventListener("touchcancel", finishGesture);
    };
  }, []);

  return {
    pullDistance,
    isPulling,
    isRefreshing,
    isArmed: pullDistance >= TRIGGER_PULL,
  };
}

interface IndicatorProps {
  pullDistance: number;
  isPulling: boolean;
  isRefreshing: boolean;
  isArmed: boolean;
}

export const PullToRefreshIndicator: React.FC<IndicatorProps> = ({
  pullDistance,
  isPulling,
  isRefreshing,
  isArmed,
}) => {
  const visible = pullDistance > 4 || isRefreshing;
  const progress = Math.min(1, pullDistance / TRIGGER_PULL);
  const translateY = isRefreshing ? 10 : Math.max(-24, pullDistance - 42);
  const opacity = isRefreshing ? 1 : Math.min(1, progress * 1.15);
  const scale = isRefreshing ? 1 : 0.86 + 0.14 * progress;
  const rotation = pullDistance * 3.4;

  return (
    <div
      className={`ptr-indicator ${visible ? "visible" : ""} ${isPulling ? "pulling" : ""} ${
        isArmed ? "armed" : ""
      } ${isRefreshing ? "refreshing" : ""}`}
      style={{
        opacity: visible ? opacity : 0,
        transform: `translate3d(-50%, ${translateY}px, 0) scale(${scale})`,
      }}
      aria-live="polite"
      aria-hidden={!visible}
    >
      <RefreshCw
        size={15}
        className={isRefreshing ? "spin" : undefined}
        style={isRefreshing ? undefined : { transform: `rotate(${rotation}deg)` }}
      />
      <span>
        {isRefreshing
          ? "Refreshing…"
          : isArmed
            ? "Release to refresh"
            : "Pull to refresh"}
      </span>
    </div>
  );
};
