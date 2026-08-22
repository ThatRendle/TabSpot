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
