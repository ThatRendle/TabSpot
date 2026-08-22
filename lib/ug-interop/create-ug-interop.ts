import { decodePlaybackPositionEvent } from './decode-position.ts';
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
  Unsubscribe,
} from './types.ts';
import {
  getWasmModule,
  hookWasmCallback,
  type WasmModule,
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

function getXtzApiControls(xtzApi: object): XtzApiControls | undefined {
  const record = xtzApi as Record<string, unknown>;
  const requestPlaybackSecond = record.requestPlaybackSecond;
  const setGeneralVolume = record.setGeneralVolume;
  const setPlayPositionByTime = record.setPlayPositionByTime;
  if (
    typeof requestPlaybackSecond !== 'function' ||
    typeof setGeneralVolume !== 'function' ||
    typeof setPlayPositionByTime !== 'function'
  ) {
    return undefined;
  }
  return {
    requestPlaybackSecond: () => requestPlaybackSecond.call(xtzApi),
    setGeneralVolume: (volume) => setGeneralVolume.call(xtzApi, volume),
    setPlayPositionByTime: (seconds) =>
      setPlayPositionByTime.call(xtzApi, seconds),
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

  const wasmModuleResult = getWasmModule(found.xtzApi);
  if (!wasmModuleResult.ok) {
    return {
      ok: false,
      reason: `could not locate _xtzMainWasmModule: ${wasmModuleResult.reason}`,
    };
  }
  const wasmModule: WasmModule = wasmModuleResult.module;

  const controls = getXtzApiControls(found.xtzApi);
  if (controls === undefined) {
    return {
      ok: false,
      reason:
        'xtzApi is missing one of requestPlaybackSecond/setGeneralVolume/setPlayPositionByTime',
    };
  }

  const transportListeners = new Set<(state: PlaybackTransportState) => void>();
  const positionListeners = new Set<(update: PlaybackPositionUpdate) => void>();
  const rewindWatcher = createRewindWatcher();

  let latestPulledSeconds: number | undefined;
  let pullReceived = false;

  const positionPollLoop = createPositionPollLoop({
    intervalMs: POLL_INTERVAL_MS,
    scheduler: options.scheduler,
    onTick: () => {
      pullReceived = false;
      controls.requestPlaybackSecond();
      if (!pullReceived || latestPulledSeconds === undefined) {
        logger.warn(
          'requestPlaybackSecond() produced no synchronous onPlaybackSecondResponse',
        );
        return;
      }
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

  const muteController = createSynthMuteController(
    {
      setGeneralVolume: controls.setGeneralVolume,
      onGeneralAudioStateChanged(listener) {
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
      rewindWatcher.reset();
      transportListeners.clear();
      positionListeners.clear();
      muteController.restore(); // a mute outlives TabSpot's interest in it; dispose must not leave UG silently muted
      muteController.dispose();
      for (const unhook of unhooks) {
        unhook();
      }
    },
  };

  return { ok: true, interop };
}
