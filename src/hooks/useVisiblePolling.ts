import { useEffect, useRef } from 'react';

/**
 * Polls live school data only while the tab is visible and the browser is online.
 * Prevents overlapping requests and refreshes immediately when the user returns.
 */
export function useVisiblePolling(
  callback: () => void | Promise<void>,
  intervalMs = 10000,
  enabled = true,
): void {
  const callbackRef = useRef(callback);
  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled) return;

    let inFlight = false;
    const run = () => {
      if (inFlight || !navigator.onLine || document.visibilityState !== 'visible') return;
      inFlight = true;
      Promise.resolve(callbackRef.current())
        .catch(() => {
          // Keep the last successful data visible during transient connection failures.
        })
        .finally(() => {
          inFlight = false;
        });
    };

    const timer = window.setInterval(run, intervalMs);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') run();
    };

    window.addEventListener('online', run);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [intervalMs, enabled]);
}
