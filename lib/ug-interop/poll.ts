/**
 * The poll rate this module polls UG's position at while playing (design.md decision 8: TabSpot,
 * not UG or Spotify, owns discontinuity detection, via the pull `requestPlaybackSecond()`).
 *
 * Chosen at 250 ms (4 Hz):
 *  - Group 1 measured UG's own push cadence at a median of 201 ms (~5 Hz); polling at a comparable
 *    order of magnitude adds no meaningful traffic beyond what UG's own lyrics-timer dispatch already
 *    produces on every page, playing or not (design.md §8) — the pull is not side-effect-free, so
 *    matching rather than exceeding UG's own rate keeps the added Redux dispatch load low.
 *  - It is well under human reaction time: block 1B's example rewind moved ~94 seconds in one click,
 *    so even one missed poll before detection is imperceptible against a click-and-look interaction.
 *  - It is comfortably faster than the push stream's measured worst-case stall (1625.9 ms), so the
 *    poll does not inherit the push's stall as a detection blind spot.
 *
 * The Product Owner judges this by feel during block 3B's live check; this is a proposal, not a
 * measured fact.
 */
export const POLL_INTERVAL_MS = 250;

/**
 * A backwards jump in elapsed seconds larger than one poll interval should plausibly produce is
 * treated as a rewind (design.md decision 7, verbatim). Derived from `POLL_INTERVAL_MS` rather than
 * chosen independently, so the two constants cannot drift apart.
 */
export const REWIND_THRESHOLD_SECONDS = POLL_INTERVAL_MS / 1000;

export interface PositionDiscontinuity {
  readonly fromSeconds: number;
  readonly toSeconds: number;
}

/**
 * Classifies the step from one measured elapsed-seconds value to the next. A backwards step whose
 * magnitude exceeds `REWIND_THRESHOLD_SECONDS` is a rewind; anything else — including forward
 * advance of any size, and small backward jitter at or below the threshold — is not.
 *
 * This is a single-step classifier only: it detects one discontinuity between two consecutive
 * samples, not ongoing drift correction, matching decision 7's "single re-alignment, not ongoing
 * correction".
 */
export function detectRewind(
  previousSeconds: number,
  currentSeconds: number,
): PositionDiscontinuity | undefined {
  const backwardDelta = previousSeconds - currentSeconds;
  if (backwardDelta > REWIND_THRESHOLD_SECONDS) {
    return { fromSeconds: previousSeconds, toSeconds: currentSeconds };
  }
  return undefined;
}

/**
 * Owns the one piece of state `detectRewind` needs but does not itself hold: the previously polled
 * position. Without an explicit owner, a stop/start cycle would leave that state either stale
 * (comparing a fresh start against a position from before the pause, misreading a normal resume as a
 * rewind) or silently reset by whichever caller happens to construct a new comparison — decision 8
 * says the module owns the poll loop and its lifecycle, and this is the stateful half of that.
 */
export interface RewindWatcher {
  /** Feeds one polled elapsed-seconds reading. Returns the discontinuity if this step is a rewind. */
  observe(currentSeconds: number): PositionDiscontinuity | undefined;
  /**
   * Forgets the previously observed position. Call this on every stop/pause, not only on a rewind.
   *
   * A rewind that happens while paused is then invisible to this watcher — that is correct, not a
   * gap: `specs/synchronized-playback/spec.md` requires that every start aligns the tab and the
   * recording, so the next play already re-reads UG's position and seeks Spotify through the normal
   * start path. This watcher exists only to catch a discontinuity *during* playback, which the start
   * path cannot see; resetting on pause hands that case back to the path already responsible for it,
   * instead of this watcher comparing across a gap it wasn't measuring.
   */
  reset(): void;
}

export function createRewindWatcher(): RewindWatcher {
  let previousSeconds: number | undefined;

  return {
    observe(currentSeconds) {
      const discontinuity =
        previousSeconds === undefined
          ? undefined
          : detectRewind(previousSeconds, currentSeconds);
      previousSeconds = currentSeconds;
      return discontinuity;
    },
    reset() {
      previousSeconds = undefined;
    },
  };
}
