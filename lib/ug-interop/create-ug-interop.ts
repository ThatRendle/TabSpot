import {
  decodePlaybackPositionEvent,
  describePositionEventArityMismatch,
} from './decode-position.ts';
import { findXtzApi } from './find-xtz-api.ts';
import { consoleLogger, type Logger } from './logger.ts';
import { createRewindWatcher, POLL_INTERVAL_MS } from './poll.ts';
import { createPositionPollLoop, type PollScheduler } from './poll-loop.ts';
import { createSynthMuteController } from './synth-mute.ts';
import { decodeTransportSignal } from './transport.ts';
import type {
  PlaybackPositionUpdate,
  PlaybackTransportState,
  UgInterop,
  UgInteropFailure,
  Unsubscribe,
} from './types.ts';
import {
  describeCallbackIssue,
  getWasmModule,
  hookWasmCallback,
  validateWasmCallbacks,
  type WasmModule,
  type XtzCallbackName,
} from './xtz-hooks.ts';

export type CreateUgInteropResult =
  | { readonly ok: true; readonly interop: UgInterop }
  | { readonly ok: false; readonly reason: string };

/** Methods this module calls on `xtzApi` — every other member is deliberately left unaccessed. */
interface XtzApiControls {
  requestPlaybackSecond(): void;
  setGeneralVolume(volume: number): void;
  setPlayPositionByTime(seconds: number): void;
}

type GetXtzApiControlsResult =
  | { readonly ok: true; readonly controls: XtzApiControls }
  | { readonly ok: false; readonly reason: string };

const XTZ_API_CONTROL_NAMES = [
  'requestPlaybackSecond',
  'setGeneralVolume',
  'setPlayPositionByTime',
] as const;

/** Names which of `XTZ_API_CONTROL_NAMES` is missing or not a function, rather than reporting all three regardless (block 3.5, D1). */
function getXtzApiControls(xtzApi: object): GetXtzApiControlsResult {
  const record = xtzApi as Record<string, unknown>;
  const missing = XTZ_API_CONTROL_NAMES.filter(
    (name) => typeof record[name] !== 'function',
  );
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `xtzApi is missing ${missing.join(', ')}`,
    };
  }
  const requestPlaybackSecond = record.requestPlaybackSecond as () => void;
  const setGeneralVolume = record.setGeneralVolume as (volume: number) => void;
  const setPlayPositionByTime = record.setPlayPositionByTime as (
    seconds: number,
  ) => void;
  return {
    ok: true,
    controls: {
      requestPlaybackSecond: () => requestPlaybackSecond.call(xtzApi),
      setGeneralVolume: (volume) => setGeneralVolume.call(xtzApi, volume),
      setPlayPositionByTime: (seconds) =>
        setPlayPositionByTime.call(xtzApi, seconds),
    },
  };
}

/**
 * Assembles the live `UgInterop` implementation: locates `xtzApi` (`find-xtz-api.ts`), hooks the four
 * `_xtzMainWasmModule` callbacks this module needs (`xtz-hooks.ts`), and wires them to 3A's pure core
 * — decoding, rewind detection, the poll loop, and the watcher it drives.
 *
 * **Composition this function owns, not the caller:** the poll loop starts on `playing` and stops on
 * `paused`, and every stop also resets the rewind watcher, so a subsequent play re-aligns through the
 * normal start path instead of comparing across the gap (see `poll.ts`'s `RewindWatcher.reset` doc).
 */
export interface CreateUgInteropOptions {
  readonly logger?: Logger;
  /** Injectable so tests can drive the poll loop deterministically, without real timers. */
  readonly scheduler?: PollScheduler;
  /**
   * Injectable so tests can drive the presence probe deterministically, without real timers — its own
   * `PollScheduler`, independent of `scheduler`, because both loops run concurrently once playback
   * starts (block 3.5, round 2).
   */
  readonly presenceScheduler?: PollScheduler;
}

export function createUgInterop(
  document: Document,
  options: CreateUgInteropOptions = {},
): CreateUgInteropResult {
  const logger = options.logger ?? consoleLogger;
  const found = findXtzApi(document);
  if (!found.ok) {
    return { ok: false, reason: `could not locate xtzApi: ${found.reason}` };
  }
  // Captured as its own const, not `found.xtzApi`: narrowing of a `const` *does* survive into an
  // arrow-function closure; it is a *hoisted function declaration* referencing it that TS can't prove
  // runs after the guard (confirmed with an isolated repro, tsc 5.9.3 --strict — review, block 3.5
  // round 2). `checkXtzApiReachable` below is declared with `function`, so it needs this binding
  // rather than `found.xtzApi` directly.
  const attachedXtzApi = found.xtzApi;

  const wasmModuleResult = getWasmModule(found.xtzApi);
  if (!wasmModuleResult.ok) {
    return {
      ok: false,
      reason: `could not locate _xtzMainWasmModule: ${wasmModuleResult.reason}`,
    };
  }
  const wasmModule: WasmModule = wasmModuleResult.module;

  // D1: fail attach() outright rather than hook a module missing (or wrongly-typed) a callback this
  // module needs — a partially-hooked interop that reports success and then never fires silently is
  // the worst outcome available.
  const callbackValidation = validateWasmCallbacks(wasmModule);
  if (!callbackValidation.ok) {
    return { ok: false, reason: callbackValidation.reason };
  }

  const controlsResult = getXtzApiControls(found.xtzApi);
  if (!controlsResult.ok) {
    return { ok: false, reason: controlsResult.reason };
  }
  const controls = controlsResult.controls;

  // D1, decoupled (block 3.5, round 2): not attach-fatal — see REQUIRED_CALLBACK_NAMES's doc in
  // xtz-hooks.ts for why. Computed once, from the module state at attach time; reported through
  // onFailure on the presence probe below so a caller that subscribes right after construction still
  // sees it.
  const muteCallbackIssue = describeCallbackIssue(
    wasmModule,
    'onGeneralAudioStateChanged',
  );

  const transportListeners = new Set<(state: PlaybackTransportState) => void>();
  const positionListeners = new Set<(update: PlaybackPositionUpdate) => void>();
  const failureListeners = new Set<(failure: UgInteropFailure) => void>();
  const rewindWatcher = createRewindWatcher();

  /**
   * D3 escalation: `requestPlaybackSecond()` not answering synchronously is warned every tick
   * already (below), but a single missed pull is not itself a failure — the live run measured zero
   * such warnings across a full session, so any *sustained* run of them is real. 8 consecutive ticks
   * at the 250 ms poll rate is 2 s: comfortably past the push stream's measured worst-case stall
   * (1625.9 ms), so this isn't tripped by an ordinary stutter, yet short enough to surface well
   * within a bar of playback.
   */
  const PULL_UNRESPONSIVE_ESCALATION_TICKS = 8;

  /**
   * The reachability probe's own cadence, decoupled from the 250 ms position poll (block 3.5, round 2
   * — Product Owner ruling). It runs whenever this interop is alive, playing or paused: decision 11's
   * PRO/CHORDS toggle happens on a loaded, *idle* page, and the position poll only runs while
   * playing, so tying reachability to it would leave the one scenario decision 11 describes
   * permanently unwatched. ~2 s keeps a full-document `querySelectorAll('*')` plus the Preact vnode
   * walk off a clock four times faster than the cost was ever measured against.
   */
  const PRESENCE_CHECK_INTERVAL_MS = 2000;

  let latestPulledSeconds: number | undefined;
  let pullReceived = false;
  let consecutivePullFailures = 0;
  let pullUnresponsiveNotified = false;
  let arityWarned = false;
  let xtzApiUnreachableNotified = false;
  let hookUninstalledNotified = false;
  let muteCallbackNotified = false;

  function notifyFailure(failure: UgInteropFailure): void {
    for (const listener of failureListeners) {
      try {
        listener(failure);
      } catch (error) {
        logger.warn(
          'onFailure listener threw; other listeners still ran',
          error,
        );
      }
    }
  }

  /**
   * D3, symptom 1: re-checked every presence tick via find-xtz-api.ts's own scan, never a cached
   * shape. Guarded (medium 2, block 3.5 round 2): a throw out of the scan or the vnode walk (a
   * getter, a proxy, a torn-down document) must not take the presence loop down — a diagnostic must
   * not be able to cause the failure it exists to report.
   */
  function checkXtzApiReachable(): void {
    let rescan: ReturnType<typeof findXtzApi>;
    try {
      rescan = findXtzApi(document);
    } catch (error) {
      logger.warn(
        'xtz-api-unreachable probe threw scanning the page; skipping this round rather than taking the presence loop down with it',
        error,
      );
      return;
    }
    const reachable = rescan.ok && rescan.xtzApi === attachedXtzApi;
    if (reachable) {
      xtzApiUnreachableNotified = false;
      return;
    }
    if (!xtzApiUnreachableNotified) {
      xtzApiUnreachableNotified = true;
      notifyFailure({
        kind: 'xtz-api-unreachable',
        reason: rescan.ok
          ? 'a fresh scan found an xtzApi that is not the object attach() hooked'
          : `a fresh scan no longer reaches xtzApi: ${rescan.reason}`,
      });
    }
  }

  /**
   * D1, decoupled: reports a missing/wrong-typed `onGeneralAudioStateChanged` through `onFailure`
   * once the interop is alive, rather than at attach — so a caller that only subscribes after
   * `createUgInterop` returns still sees it. Never resets: nothing in this module re-derives
   * `wasmModule`, so once observed missing at attach time it stays missing for the interop's life.
   */
  function checkMuteCallbackAvailability(): void {
    if (muteCallbackIssue === undefined || muteCallbackNotified) {
      return;
    }
    muteCallbackNotified = true;
    notifyFailure({
      kind: 'mute-callback-unavailable',
      reason: `_xtzMainWasmModule has ${muteCallbackIssue}; muting is unavailable for this session`,
    });
  }

  const presenceLoop = createPositionPollLoop({
    intervalMs: PRESENCE_CHECK_INTERVAL_MS,
    scheduler: options.presenceScheduler,
    onTick: () => {
      checkXtzApiReachable();
      checkMuteCallbackAvailability();
    },
  });
  presenceLoop.start(); // alive from construction, playing or paused — see the constant's doc above.

  /**
   * D3, symptom 2: `module[name]` compared against the exact wrapper reference `attach()` installed.
   * Stays on the position poll tick (block 3.5 round 2 ruling) — cheap, and only meaningful while
   * playing. Guarded like `checkXtzApiReachable`: a throw here must not silently end position
   * tracking (medium 2).
   */
  function checkHooksInstalled(): void {
    let uninstalled: [XtzCallbackName, unknown][];
    try {
      uninstalled = [...hookedWrapped].filter(
        ([name, wrapped]) => wasmModule[name] !== wrapped,
      );
    } catch (error) {
      logger.warn(
        'hook-uninstalled probe threw reading _xtzMainWasmModule; skipping this round rather than taking the poll loop down with it',
        error,
      );
      return;
    }
    if (uninstalled.length === 0) {
      hookUninstalledNotified = false;
      return;
    }
    if (!hookUninstalledNotified) {
      hookUninstalledNotified = true;
      notifyFailure({
        kind: 'hook-uninstalled',
        reason: `_xtzMainWasmModule.${uninstalled.map(([name]) => name).join(', ')} is no longer the wrapper attach() installed`,
      });
    }
  }

  const positionPollLoop = createPositionPollLoop({
    intervalMs: POLL_INTERVAL_MS,
    scheduler: options.scheduler,
    onTick: () => {
      checkHooksInstalled();

      pullReceived = false;
      controls.requestPlaybackSecond();
      if (!pullReceived || latestPulledSeconds === undefined) {
        consecutivePullFailures += 1;
        // Round-1 nit 9: guarded by the same once-per-episode flag as the escalation below, so a
        // dead pull warns at most once per tick until escalated (never forever at the 250 ms poll
        // rate) — matching D2's "warn once per episode, not per event" pattern.
        if (!pullUnresponsiveNotified) {
          logger.warn(
            'requestPlaybackSecond() produced no synchronous onPlaybackSecondResponse',
          );
        }
        if (
          consecutivePullFailures >= PULL_UNRESPONSIVE_ESCALATION_TICKS &&
          !pullUnresponsiveNotified
        ) {
          pullUnresponsiveNotified = true;
          notifyFailure({
            kind: 'pull-unresponsive',
            reason: `requestPlaybackSecond() produced no synchronous onPlaybackSecondResponse for ${consecutivePullFailures} consecutive polls`,
          });
        }
        return;
      }
      consecutivePullFailures = 0;
      pullUnresponsiveNotified = false;
      const pulledSeconds = latestPulledSeconds;
      const discontinuity = rewindWatcher.observe(pulledSeconds);
      if (discontinuity !== undefined) {
        notifyPosition({
          kind: 'rewind',
          sample: { source: 'pull', elapsedSeconds: pulledSeconds },
          fromSeconds: discontinuity.fromSeconds,
        });
      }
    },
  });

  function notifyTransport(state: PlaybackTransportState): void {
    for (const listener of transportListeners) {
      try {
        listener(state);
      } catch (error) {
        logger.warn(
          'onTransportStateChange listener threw; other listeners still ran',
          error,
        );
      }
    }
  }

  function notifyPosition(update: PlaybackPositionUpdate): void {
    for (const listener of positionListeners) {
      try {
        listener(update);
      } catch (error) {
        logger.warn(
          'onPositionUpdate listener threw; other listeners still ran',
          error,
        );
      }
    }
  }

  const unhooks: Unsubscribe[] = [
    hookWasmCallback(
      wasmModule,
      'onPlaybackStatusChanged',
      (args) => {
        const decoded = decodeTransportSignal(args[0]);
        if (!decoded.ok) {
          logger.warn(`onPlaybackStatusChanged: ${decoded.reason}`, args);
          return;
        }
        if (decoded.state === 'paused') {
          positionPollLoop.stop();
          rewindWatcher.reset();
          // Medium 1 (block 3.5, round 2): episode state must not survive a pause/play cycle — a
          // count of misses or a "notified" flag left standing across a pause lets an escalation span
          // playback sessions it never actually observed consecutively. `hookUninstalledNotified` and
          // `pullUnresponsiveNotified` are genuinely properties of an active playback session, so both
          // reset here — the poll loop that detects them stops on this same pause, so nothing
          // accumulates across it either way.
          //
          // `xtzApiUnreachableNotified` deliberately does NOT reset here (block 3.5, round 3 — Product
          // Owner ruling): the presence probe that detects it runs whenever the interop is alive,
          // playing or paused (ruling 1) — its episode must follow that same decoupled lifecycle, or a
          // continuously unreachable xtzApi would re-notify once per pause for an unchanged condition.
          // It resets only when the probe itself observes the page reachable again
          // (`checkXtzApiReachable`), matching `mute-callback-unavailable`'s already-transport-free
          // episode.
          consecutivePullFailures = 0;
          pullUnresponsiveNotified = false;
          hookUninstalledNotified = false;
        } else {
          positionPollLoop.start();
        }
        notifyTransport(decoded.state);
      },
      logger,
    ),

    hookWasmCallback(
      wasmModule,
      'onPlaybackPositionChanged',
      (args) => {
        // D2: warned once per episode, not per event — this fires ~119 times a minute.
        const arityMismatch = describePositionEventArityMismatch(args.length);
        if (arityMismatch !== undefined && !arityWarned) {
          arityWarned = true;
          logger.warn(arityMismatch, args);
        } else if (arityMismatch === undefined) {
          arityWarned = false;
        }

        const decoded = decodePlaybackPositionEvent(args);
        if (!decoded.ok) {
          logger.warn(`onPlaybackPositionChanged: ${decoded.reason}`, args);
          return;
        }
        notifyPosition({ kind: 'advance', sample: decoded.sample });
      },
      logger,
    ),

    hookWasmCallback(
      wasmModule,
      'onPlaybackSecondResponse',
      (args) => {
        const value = args[0];
        if (typeof value === 'number' && Number.isFinite(value)) {
          latestPulledSeconds = value;
          pullReceived = true;
        }
      },
      logger,
    ),
  ];

  // D3, symptom 2's baseline: the exact wrapper reference `hookWasmCallback` installed for each of
  // the three callbacks this module owns directly, captured right after hooking so `checkHooksInstalled`
  // compares against the real value, never a re-derived shape or a hard-coded assumption.
  //
  // Round-1 nit 7: `checkHooksInstalled` (declared above) closes over this `const`, which is
  // declared after it — safe only because `checkHooksInstalled` is invoked exclusively from
  // `positionPollLoop`'s `onTick`, which cannot fire before `positionPollLoop.start()` is called,
  // which itself only happens on a `playing` transport signal fired well after this synchronous
  // function body — and this declaration — has finished running.
  const hookedWrapped: ReadonlyMap<XtzCallbackName, unknown> = new Map([
    ['onPlaybackStatusChanged', wasmModule.onPlaybackStatusChanged],
    ['onPlaybackPositionChanged', wasmModule.onPlaybackPositionChanged],
    ['onPlaybackSecondResponse', wasmModule.onPlaybackSecondResponse],
  ]);

  const muteController = createSynthMuteController(
    {
      setGeneralVolume: controls.setGeneralVolume,
      onGeneralAudioStateChanged(listener) {
        // Blocker (block 3.5 round 3): when `muteCallbackIssue` is set, `onGeneralAudioStateChanged`
        // is either absent or not a function on `wasmModule` — do NOT call `hookWasmCallback` in
        // either case. Hooking a *missing* name would add a property `_xtzMainWasmModule` never
        // defined to an object whose own doc (above) records the WASM function-pointer table looks
        // names up dynamically at call time; hooking a *wrong-typed* one would have `dispose()`
        // restore `undefined`, destroying UG's original value unrecoverably. Installing nothing
        // leaves `wasmModule` exactly as attach() found it, at the cost of `mute()` never observing
        // a volume — which it already refuses to act on (`synth-mute.ts`'s "no volume has ever been
        // observed" guard), so the user is refused rather than stranded.
        if (muteCallbackIssue !== undefined) {
          return () => {};
        }
        return hookWasmCallback(
          wasmModule,
          'onGeneralAudioStateChanged',
          (args) => {
            const volume = args[0];
            if (typeof volume === 'number' && Number.isFinite(volume)) {
              listener(volume);
            }
          },
          logger,
        );
      },
    },
    logger,
  );

  const interop: UgInterop = {
    onTransportStateChange(listener) {
      transportListeners.add(listener);
      return () => transportListeners.delete(listener);
    },
    onPositionUpdate(listener) {
      positionListeners.add(listener);
      return () => positionListeners.delete(listener);
    },
    onFailure(listener) {
      failureListeners.add(listener);
      return () => failureListeners.delete(listener);
    },
    setSynthMuted(muted) {
      if (muted) {
        muteController.mute();
      } else {
        muteController.restore();
      }
    },
    seekTo(seconds) {
      controls.setPlayPositionByTime(seconds);
    },
    dispose() {
      positionPollLoop.stop();
      presenceLoop.stop(); // a leaked 2 s timer walking the vnode tree forever is worse than the bug it detects
      rewindWatcher.reset();
      transportListeners.clear();
      positionListeners.clear();
      failureListeners.clear();
      muteController.restore(); // a mute outlives TabSpot's interest in it; dispose must not leave UG silently muted
      muteController.dispose();
      for (const unhook of unhooks) {
        unhook();
      }
    },
  };

  return { ok: true, interop };
}
