import { api, newEventId } from "../api/client";

const STORAGE_KEY = "broadsheet_pending_external_read";
const MIN_READ_SECONDS = 5;
const DEEP_READ_MIN_SECONDS = 20;
const DEEP_READ_MAX_SECONDS = 15 * 60; // 15 minutes
const CAPPED_FALLBACK_DWELL_SECONDS = 10;

interface PendingExternalRead {
  articleId: string;
  openedAt: number;
}

let hasLeftSinceStart = false;

function readPending(): PendingExternalRead | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingExternalRead>;
    if (typeof parsed.articleId === "string" && typeof parsed.openedAt === "number") {
      return { articleId: parsed.articleId, openedAt: parsed.openedAt };
    }
    return null;
  } catch {
    return null;
  }
}

function clearPending(): void {
  hasLeftSinceStart = false;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

/**
 * Record that the user just opened an article in an external browser window
 * (e.g., paywalled link-only article or "Open original" in the reader).
 * Persisted to localStorage so it survives iOS/Android PWA suspension or reload.
 */
export function trackExternalReadStart(articleId: string): void {
  hasLeftSinceStart = false;
  try {
    const payload: PendingExternalRead = {
      articleId,
      openedAt: Date.now(),
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

function flushPendingExternalRead(): void {
  const pending = readPending();
  if (!pending) return;
  clearPending();

  const elapsedSeconds = Math.round((Date.now() - pending.openedAt) / 1000);
  if (elapsedSeconds < MIN_READ_SECONDS) {
    // Returned immediately (e.g., hit a hard paywall or accidental tap): 0.0 signal
    return;
  }

  const isDeepRead =
    elapsedSeconds >= DEEP_READ_MIN_SECONDS && elapsedSeconds <= DEEP_READ_MAX_SECONDS;

  // Map away-time onto the API's read_progress tiers:
  // - 20s..15m away => +1.0 (deep read)
  // - 5s..19s or >15m away => +0.4 (base click-through / Brass Tacks equivalent, capped dwell)
  const dwellSecondsDelta = isDeepRead
    ? elapsedSeconds
    : Math.min(elapsedSeconds, CAPPED_FALLBACK_DWELL_SECONDS);
  const maxScrollDepth = isDeepRead ? 0.75 : 0;

  api
    .sendEvents([
      {
        event_id: newEventId(),
        article_id: pending.articleId,
        occurred_at: new Date().toISOString(),
        type: "read_progress",
        dwell_seconds_delta: dwellSecondsDelta,
        max_scroll_depth: maxScrollDepth,
      },
    ])
    .catch(() => {});
}

/**
 * Subscribe to visibility/focus transitions to measure time spent away in an
 * external browser window and flush any pending external read from before a reload.
 */
export function initExternalReadTracker(): () => void {
  // If the PWA was suspended/reloaded while the user was in the browser, flush now
  if (readPending() && document.visibilityState === "visible") {
    flushPendingExternalRead();
  }

  const onBlur = () => {
    if (readPending()) {
      hasLeftSinceStart = true;
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      if (readPending()) {
        hasLeftSinceStart = true;
      }
    } else if (document.visibilityState === "visible" && hasLeftSinceStart) {
      flushPendingExternalRead();
    }
  };

  const onFocus = () => {
    if (hasLeftSinceStart && document.visibilityState === "visible") {
      flushPendingExternalRead();
    }
  };

  window.addEventListener("blur", onBlur);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisibilityChange);

  return () => {
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
