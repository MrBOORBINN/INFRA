export const FIRST_CHUNK_MIN_DELAY_MS = 600;

export function formatCountdownHHMMSS(ms: number): string {
  const safeSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export interface StreamRevealController {
  isRevealed: () => boolean;
  hasContentArrived: () => boolean;
  notifyFirstContent: () => void;
  waitUntilRevealed: (signal?: AbortSignal) => Promise<void>;
  cancel: () => void;
}

/**
 * Buffers only the first visible text token reveal up to `minDelayMs` (default 600ms)
 * from request start so quick bursts transition smoothly from "INFRA is thinking..."
 * without flicker. Subsequent chunks stream immediately with zero extra delay.
 */
export function createStreamRevealController(
  onReveal: () => void,
  minDelayMs: number = FIRST_CHUNK_MIN_DELAY_MS,
  startMs: number = Date.now()
): StreamRevealController {
  let revealed = false;
  let contentArrived = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const waiters: Array<() => void> = [];

  const flushWaiters = () => {
    while (waiters.length > 0) {
      const resolve = waiters.shift();
      resolve?.();
    }
  };

  const triggerReveal = () => {
    if (revealed) return;
    revealed = true;
    timer = null;
    try {
      onReveal();
    } finally {
      flushWaiters();
    }
  };

  const notifyFirstContent = () => {
    contentArrived = true;
    if (revealed || timer !== null) return;
    const elapsed = Math.max(0, Date.now() - startMs);
    const remaining = Math.max(0, minDelayMs - elapsed);
    if (remaining === 0) {
      triggerReveal();
    } else {
      timer = setTimeout(triggerReveal, remaining);
    }
  };

  const waitUntilRevealed = (signal?: AbortSignal): Promise<void> => {
    if (revealed || !contentArrived || signal?.aborted) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const onAbort = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        resolve();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiters.push(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      });
    });
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    flushWaiters();
  };

  return {
    isRevealed: () => revealed,
    hasContentArrived: () => contentArrived,
    notifyFirstContent,
    waitUntilRevealed,
    cancel,
  };
}
