import type { PlaybackPositionSample } from './types.ts';

/** The variant `decodePlaybackPositionEvent` always produces — this decoder only ever sees the push. */
type PushPositionSample = Extract<
  PlaybackPositionSample,
  { readonly source: 'push' }
>;

/**
 * `onPlaybackPositionChanged` fires with six positional arguments, decoded live from 119 events
 * (DEVLOG.md, group 3 opening brief). Only args 0 and 3 have a confirmed meaning:
 *
 *   0: elapsed seconds (1:1 with the wall clock)     3: measure index
 *   1: position within the measure — unused here     4: monotonic event counter — unused here
 *   2: constant 0, unidentified — do not model it     5: page index — unused here
 *
 * Args 1, 2, 4, 5 are read from live samples but have no established meaning TabSpot depends on, so
 * this module does not surface them. Decoding only takes the arguments this module models.
 */
export type DecodePositionResult =
  | { readonly ok: true; readonly sample: PushPositionSample }
  | { readonly ok: false; readonly reason: string };

const ELAPSED_SECONDS_INDEX = 0;
const MEASURE_INDEX_INDEX = 3;

/**
 * The arity group 1 measured across 119 live events. `decodePlaybackPositionEvent` only asserts
 * `args.length > MEASURE_INDEX_INDEX`, so a UG reshape to exactly 4 differently-meaning arguments
 * would pass that check and silently read the wrong bar index forever (block 3.5, D2). This is a
 * separate, independently-callable check rather than folded into the decoder's own result, so a
 * caller can warn on an unexpected arity even though the decode itself still succeeds — arity 6 is an
 * observation to watch, not a requirement the decoder enforces.
 */
export const EXPECTED_POSITION_EVENT_ARITY = 6;

/**
 * Returns a description of the mismatch when `argsLength` is not the measured arity, or `undefined`
 * when it matches. Pure, so a caller (`create-ug-interop.ts`) can decide how often to act on it —
 * this event fires ~119 times a minute, so the caller must warn once per episode, not per call.
 */
export function describePositionEventArityMismatch(
  argsLength: number,
): string | undefined {
  if (argsLength === EXPECTED_POSITION_EVENT_ARITY) {
    return undefined;
  }
  return `onPlaybackPositionChanged: expected ${EXPECTED_POSITION_EVENT_ARITY} arguments, observed ${argsLength}`;
}

export function decodePlaybackPositionEvent(
  args: readonly unknown[],
): DecodePositionResult {
  if (args.length <= MEASURE_INDEX_INDEX) {
    return {
      ok: false,
      reason: `expected at least ${MEASURE_INDEX_INDEX + 1} arguments, got ${args.length}`,
    };
  }

  const elapsedSeconds = args[ELAPSED_SECONDS_INDEX];
  const measureIndex = args[MEASURE_INDEX_INDEX];

  if (typeof elapsedSeconds !== 'number' || !Number.isFinite(elapsedSeconds)) {
    return {
      ok: false,
      reason: `arg ${ELAPSED_SECONDS_INDEX} (elapsedSeconds) was not a finite number`,
    };
  }
  if (typeof measureIndex !== 'number' || !Number.isFinite(measureIndex)) {
    return {
      ok: false,
      reason: `arg ${MEASURE_INDEX_INDEX} (measureIndex) was not a finite number`,
    };
  }

  return { ok: true, sample: { source: 'push', elapsedSeconds, measureIndex } };
}
