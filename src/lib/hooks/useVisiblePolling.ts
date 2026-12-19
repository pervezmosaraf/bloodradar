"use client";

import { useEffect, useRef, useState, useCallback } from "react";

export interface UseVisiblePollingOptions {
  /** Base polling interval in milliseconds when tab is visible and healthy. Default: 15000ms. */
  intervalMs?: number;
  /** Maximum backoff interval in milliseconds after consecutive errors. Default: 120000ms. */
  maxBackoffMs?: number;
  /** Whether background polling is currently enabled. */
  enabled?: boolean;
  /** Async fetcher callback; returning false marks an error for backoff calculation. */
  onPoll: () => Promise<boolean>;
}

/**
 * Reliable tab-visibility-aware polling hook:
 * - Polls at base interval while the browser tab is visible
 * - Pauses timer scheduling when tab is hidden
 * - Triggers an immediate catch-up poll when the tab becomes active again
 * - Prevents overlapping concurrent requests via an in-flight ref lock
 * - Applies bounded exponential backoff on errors and resets on recovery
 */
export function useVisiblePolling({
  intervalMs = 15000,
  maxBackoffMs = 120000,
  enabled = true,
  onPoll,
}: UseVisiblePollingOptions) {
  const onPollRef = useRef(onPoll);
  const inFlightRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const errorStreakRef = useRef(0);
  const unmountedRef = useRef(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>(() => Date.now());
  const [isPolling, setIsPolling] = useState(false);

  useEffect(() => {
    onPollRef.current = onPoll;
  }, [onPoll]);

  const clearScheduledTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const executePoll = useCallback(async () => {
    // The enabled option governs the timer. An explicit refresh must also work
    // for an empty list, a terminal request or a failed initial load.
    if (unmountedRef.current || inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    setIsPolling(true);
    let ok = false;

    try {
      ok = await onPollRef.current();
    } catch {
      ok = false;
    } finally {
      inFlightRef.current = false;
      if (!unmountedRef.current) {
        setIsPolling(false);
        if (ok) {
          errorStreakRef.current = 0;
          setLastSyncedAt(Date.now());
        } else {
          errorStreakRef.current = Math.min(errorStreakRef.current + 1, 6);
        }
      }
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;

    if (!enabled) {
      clearScheduledTimer();
      return () => {
        unmountedRef.current = true;
        clearScheduledTimer();
      };
    }

    // A previous effect may still be awaiting a poll after enabled changes.
    let disposed = false;
    const scheduleNext = () => {
      if (disposed) return;
      clearScheduledTimer();
      if (unmountedRef.current || typeof document === "undefined") return;
      if (document.visibilityState !== "visible") return;

      const backoffMultiplier =
        errorStreakRef.current > 0 ? Math.pow(2, errorStreakRef.current) : 1;
      const delayMs = Math.min(maxBackoffMs, intervalMs * backoffMultiplier);

      timerRef.current = setTimeout(async () => {
        await executePoll();
        scheduleNext();
      }, delayMs);
    };

    const handleVisibilityChange = async () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "visible") {
        clearScheduledTimer();
        await executePoll();
        scheduleNext();
      } else {
        clearScheduledTimer();
      }
    };

    scheduleNext();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      disposed = true;
      unmountedRef.current = true;
      clearScheduledTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [enabled, intervalMs, maxBackoffMs, executePoll, clearScheduledTimer]);

  const triggerNow = useCallback(async () => {
    await executePoll();
  }, [executePoll]);

  return {
    isPolling,
    lastSyncedAt,
    triggerNow,
  };
}
