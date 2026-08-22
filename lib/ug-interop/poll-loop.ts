/**
 * The scheduler the poll loop drives, injectable so tests can assert lifecycle behaviour without
 * real timers. Defaults to the platform's `setInterval`/`clearInterval`.
 */
export interface PollScheduler {
  setInterval(
    callback: () => void,
    intervalMs: number,
  ): ReturnType<typeof setInterval>;
  clearInterval(handle: ReturnType<typeof setInterval>): void;
}

const defaultScheduler: PollScheduler = {
  setInterval: (callback, intervalMs) => setInterval(callback, intervalMs),
  clearInterval: (handle) => clearInterval(handle),
};

export interface PositionPollLoop {
  /** Starts polling on the configured interval. A no-op if already running — repeated starts do not stack intervals. */
  start(): void;
  /** Stops polling. A no-op if not running. */
  stop(): void;
  readonly isRunning: boolean;
}

export interface PositionPollLoopOptions {
  readonly intervalMs: number;
  readonly onTick: () => void;
  readonly scheduler?: PollScheduler;
}

/**
 * Owns the poll loop's lifecycle (design.md decision 8): started on play, stopped on pause/unload,
 * with no accumulation across repeated stop/start cycles — a session with many stop/start cycles
 * (spec: "every start aligns, not just the first") must not end up running two intervals at once.
 *
 * An `onTick` that throws stops the loop before the error propagates, rather than letting the
 * scheduler call it again on the next tick — failing loudly once is not the same as failing loudly
 * every `intervalMs` for as long as the tab stays open.
 */
export function createPositionPollLoop(
  options: PositionPollLoopOptions,
): PositionPollLoop {
  const scheduler = options.scheduler ?? defaultScheduler;
  let handle: ReturnType<typeof setInterval> | undefined;

  function stop(): void {
    if (handle === undefined) {
      return;
    }
    scheduler.clearInterval(handle);
    handle = undefined;
  }

  function tick(): void {
    try {
      options.onTick();
    } catch (error) {
      stop();
      throw error;
    }
  }

  return {
    start() {
      if (handle !== undefined) {
        return;
      }
      handle = scheduler.setInterval(tick, options.intervalMs);
    },
    stop,
    get isRunning() {
      return handle !== undefined;
    },
  };
}
