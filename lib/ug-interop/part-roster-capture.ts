import { findXtzApi } from './find-xtz-api.ts';
import type { Logger } from './logger.ts';
import {
  createPartRosterTracker,
  type PartRosterBridge,
  parseRosterJson,
} from './part-roster.ts';
import { createPositionPollLoop, type PollScheduler } from './poll-loop.ts';
import {
  getWasmModule,
  hookWasmCallback,
  type WasmModule,
} from './xtz-hooks.ts';

/**
 * Decision 13's "different lifecycle from `attach()`": polls from `document_start` until
 * `_xtzMainWasmModule` appears, then hooks exactly `onScoreLoaded` and `onPartAudioStateChanged` —
 * nothing else — and feeds both into a `PartRosterTracker` (`part-roster.ts`). Read-only for the whole
 * page's life: it wraps and forwards (`hookWasmCallback`'s discipline), never calls a UG setter, and
 * runs whether or not the tab is ever linked, per `specs/tab-track-linking/spec.md`'s "Capturing state
 * that is broadcast only once".
 *
 * Wired to the page by `entrypoints/part-roster.content.ts`, which publishes the returned bridge on
 * `window.__tabspotPartRoster` — the one channel a later, separate `attach()` (a different content
 * script entrypoint, `entrypoints/content.ts`) can read it through. This module itself never touches
 * `window`, so it stays testable under a synthetic `document` with no real page around it.
 */

/** Fast enough to hook before onScoreLoaded fires (measured ~1s into load); see MAX_ELAPSED_MS' doc. */
export const PART_ROSTER_CAPTURE_POLL_INTERVAL_MS = 25;
/**
 * A defensive floor against runaway polling if the interval math ever misbehaves — not the ceiling a
 * dormant page actually hits. That ceiling is `PART_ROSTER_CAPTURE_MAX_ELAPSED_MS`, below. Deliberately
 * far above any real poll count so it never fires before the elapsed-time ceiling does.
 */
export const PART_ROSTER_CAPTURE_MAX_POLLS = 400000;

/**
 * The real ceiling (block 3F round 3, R20): capture gives up after this many milliseconds of the
 * page's lifetime, not after a fixed number of polls. Round 2's `maxPolls`-only bound stated a "~10s
 * ceiling" that the backoff (below) did not actually enforce — the backoff changes polling's *rate*,
 * and a poll-count budget spent mostly at the slow rate stretches the wall-clock span it claims to
 * bound (measured: 400 polls over ~91s, 9x the stated ceiling). Bounding elapsed time directly closes
 * that gap regardless of how the interval is spent between the fast and slow phases.
 */
export const PART_ROSTER_CAPTURE_MAX_ELAPSED_MS = 10000;

/**
 * N5 (block 3F round 2): `findXtzApi` is a full `querySelectorAll('*')` plus a Preact vnode walk
 * (~3446 vnodes measured) — decision 13 licensed read-only capture, not that much work every 25 ms
 * for the full budget on every UG page, linked or not. The 25 ms interval belongs to the *load*
 * window, where the measured hook times actually land (~500 ms–1 s); polling belongs to it only for
 * the first second, comfortably past that. After `FAST_POLL_COUNT` attempts, the remaining budget
 * (bounded by `maxElapsedMs`, not poll count) runs at `SLOW_POLL_INTERVAL_MS` instead — a late load
 * still gets caught inside the same wall-clock ceiling, at roughly a fifth of the full-document scans
 * per unit time.
 */
export const PART_ROSTER_CAPTURE_FAST_POLL_COUNT = 40;
export const PART_ROSTER_CAPTURE_SLOW_POLL_INTERVAL_MS = 250;

export interface StartPartRosterCaptureOptions {
  readonly document: Document;
  readonly logger: Logger;
  readonly scheduler?: PollScheduler;
  readonly pollIntervalMs?: number;
  readonly maxPolls?: number;
  readonly maxElapsedMs?: number;
}

export interface PartRosterCapture extends PartRosterBridge {
  /** Stops polling (if still in progress) and unhooks both callbacks. Safe to call more than once. */
  dispose(): void;
}

const TARGET_CALLBACK_NAMES = [
  'onScoreLoaded',
  'onPartAudioStateChanged',
] as const;

export function startPartRosterCapture(
  options: StartPartRosterCaptureOptions,
): PartRosterCapture {
  const logger = options.logger;
  const maxPolls = options.maxPolls ?? PART_ROSTER_CAPTURE_MAX_POLLS;
  const maxElapsedMs =
    options.maxElapsedMs ?? PART_ROSTER_CAPTURE_MAX_ELAPSED_MS;
  const tracker = createPartRosterTracker();

  let pollsAttempted = 0;
  let elapsedMs = 0;
  let currentIntervalMs =
    options.pollIntervalMs ?? PART_ROSTER_CAPTURE_POLL_INTERVAL_MS;
  let isFirstPoll = true;
  let moduleRef: WasmModule | undefined;
  const hookedNames = new Set<string>();
  const unhooks: Array<() => void> = [];
  let gaveUpWarned = false;

  function handleScoreLoaded(args: readonly unknown[]): void {
    const json = args[1];
    if (typeof json !== 'string') {
      logger.warn(
        `onScoreLoaded: expected a JSON string as argument 1, got ${typeof json}`,
      );
      return;
    }
    const result = parseRosterJson(json);
    if (!result.ok) {
      logger.warn(`part-roster-capture: ${result.reason}`);
      return;
    }
    tracker.applyBaseline(result.parts);
  }

  function handlePartAudioStateChanged(args: readonly unknown[]): void {
    const [partIndex, volume] = args;
    if (typeof partIndex !== 'number' || typeof volume !== 'number') {
      return; // not the measured (index, volume, ?, ?) shape — ignore rather than guess at intent
    }
    const result = tracker.applyUpdate(partIndex, volume);
    if (!result.ok) {
      logger.warn(
        `part-roster-capture: onPartAudioStateChanged: ${result.reason}`,
      );
    }
  }

  const onCallByName: Readonly<
    Record<
      (typeof TARGET_CALLBACK_NAMES)[number],
      (args: readonly unknown[]) => void
    >
  > = {
    onScoreLoaded: handleScoreLoaded,
    onPartAudioStateChanged: handlePartAudioStateChanged,
  };

  /**
   * Hooks `name` if it is present as a plain, function-valued own property — never an accessor
   * (reading it would invoke UG's own getter, a mutation this capture must not cause; matches
   * `hookAllOnCallbacks`'s discipline in `load-recorder.ts`). Absent or wrongly-typed just means "not
   * there yet" here — retried on the next poll rather than treated as a failure, since the module may
   * still be assembling its callback properties when first found.
   */
  function hookIfPresent(
    module: WasmModule,
    name: (typeof TARGET_CALLBACK_NAMES)[number],
  ): void {
    if (hookedNames.has(name)) {
      return;
    }
    const descriptor = Object.getOwnPropertyDescriptor(module, name);
    if (
      descriptor === undefined ||
      !('value' in descriptor) ||
      typeof descriptor.value !== 'function'
    ) {
      return;
    }
    unhooks.push(hookWasmCallback(module, name, onCallByName[name], logger));
    hookedNames.add(name);
  }

  // Only backed off when running on the default interval — an explicit `pollIntervalMs` override is
  // an explicit choice about cadence, kept literally rather than second-guessed by this module.
  const usingDefaultInterval = options.pollIntervalMs === undefined;
  let backedOff = !usingDefaultInterval;
  // Assigned a real (not-yet-started) loop up front so `poll()` — which the very first, synchronous
  // call below can resolve inside — always has one to call `stop()` on, even before any loop starts.
  let activeLoop = createPositionPollLoop({
    intervalMs: options.pollIntervalMs ?? PART_ROSTER_CAPTURE_POLL_INTERVAL_MS,
    scheduler: options.scheduler,
    onTick: () => poll(),
  });

  function startLoop(intervalMs: number): void {
    currentIntervalMs = intervalMs;
    activeLoop = createPositionPollLoop({
      intervalMs,
      scheduler: options.scheduler,
      onTick: () => poll(),
    });
    activeLoop.start();
  }

  function poll(): void {
    // The very first call is synchronous, fired at t=0 below (before any interval has elapsed);
    // every call after it is a scheduled tick, which only fires after `currentIntervalMs` — the
    // interval belonging to whichever loop (fast or slow) scheduled it — has passed.
    if (isFirstPoll) {
      isFirstPoll = false;
    } else {
      elapsedMs += currentIntervalMs;
    }
    pollsAttempted += 1;

    if (moduleRef === undefined) {
      const found = findXtzApi(options.document);
      if (found.ok) {
        const wasmResult = getWasmModule(found.xtzApi);
        if (wasmResult.ok) {
          moduleRef = wasmResult.module;
        }
      }
    }

    if (moduleRef !== undefined) {
      for (const name of TARGET_CALLBACK_NAMES) {
        hookIfPresent(moduleRef, name);
      }
    }

    if (hookedNames.size === TARGET_CALLBACK_NAMES.length) {
      activeLoop.stop();
      return;
    }
    if (pollsAttempted >= maxPolls || elapsedMs >= maxElapsedMs) {
      activeLoop.stop();
      if (!gaveUpWarned) {
        gaveUpWarned = true;
        // N4 (block 3F round 2): _xtzMainWasmModule never appearing at all is the NORMAL state on
        // every non-tab page under tabs.ultimate-guitar.com/* — warning about it would make the
        // console noisy on every ordinary visit. Only the partial-hook case (the module appeared, but
        // one or both target callbacks never did) is a real signal worth surfacing.
        if (moduleRef !== undefined) {
          logger.warn(
            `part-roster-capture: gave up after ${pollsAttempted} polls (${elapsedMs}ms) without hooking both ${TARGET_CALLBACK_NAMES.join(' and ')} — only hooked: ${[...hookedNames].join(', ') || 'none'}`,
          );
        }
      }
      return;
    }
    if (!backedOff && pollsAttempted >= PART_ROSTER_CAPTURE_FAST_POLL_COUNT) {
      backedOff = true;
      activeLoop.stop();
      startLoop(PART_ROSTER_CAPTURE_SLOW_POLL_INTERVAL_MS);
    }
  }

  poll(); // fires once immediately, rather than waiting a full interval before the first attempt
  if (
    hookedNames.size < TARGET_CALLBACK_NAMES.length &&
    pollsAttempted < maxPolls &&
    elapsedMs < maxElapsedMs
  ) {
    startLoop(options.pollIntervalMs ?? PART_ROSTER_CAPTURE_POLL_INTERVAL_MS);
  }

  return {
    getRoster: () => tracker.getRoster(),
    expectOwnWrite: (partIndex, volume) =>
      tracker.expectOwnWrite(partIndex, volume),
    withdrawOwnWrite: (partIndex, volume) =>
      tracker.withdrawOwnWrite(partIndex, volume),
    onExternalChange: (listener) => tracker.onExternalChange(listener),
    dispose() {
      activeLoop.stop();
      for (const unhook of unhooks) {
        unhook();
      }
    },
  };
}
