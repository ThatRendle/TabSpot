import { describe, expect, it } from 'vitest';
import {
  createRewindWatcher,
  detectRewind,
  POLL_INTERVAL_MS,
  REWIND_THRESHOLD_SECONDS,
} from './poll.ts';

describe('REWIND_THRESHOLD_SECONDS', () => {
  it('is derived from POLL_INTERVAL_MS, not an independent guess', () => {
    expect(REWIND_THRESHOLD_SECONDS).toBe(POLL_INTERVAL_MS / 1000);
  });
});

describe('detectRewind', () => {
  it('flags a large backward jump as a rewind', () => {
    // Block 1B's live example: ~94 seconds back in one click, roughly landing at 15.910s.
    const result = detectRewind(110.5, 15.91);

    expect(result).toEqual({ fromSeconds: 110.5, toSeconds: 15.91 });
  });

  it('does not flag ordinary forward advance, of any size', () => {
    expect(detectRewind(10, 10.25)).toBeUndefined();
    expect(detectRewind(10, 1000)).toBeUndefined();
  });

  it('does not flag a stationary reading', () => {
    expect(detectRewind(10, 10)).toBeUndefined();
  });

  describe('boundary at the threshold', () => {
    it('a backward jump exactly at the threshold is not a rewind ("larger than", not "at least")', () => {
      const previous = 10 + REWIND_THRESHOLD_SECONDS;
      expect(detectRewind(previous, 10)).toBeUndefined();
    });

    it('a backward jump one millisecond past the threshold is a rewind', () => {
      const previous = 10 + REWIND_THRESHOLD_SECONDS + 0.001;
      expect(detectRewind(previous, 10)).toEqual({
        fromSeconds: previous,
        toSeconds: 10,
      });
    });

    it('a backward jump one millisecond short of the threshold is not a rewind', () => {
      const previous = 10 + REWIND_THRESHOLD_SECONDS - 0.001;
      expect(detectRewind(previous, 10)).toBeUndefined();
    });
  });
});

describe('createRewindWatcher', () => {
  it('does not flag the first observation — there is no previous reading to compare against', () => {
    const watcher = createRewindWatcher();

    expect(watcher.observe(110.5)).toBeUndefined();
  });

  it('flags a rewind across two consecutive observations', () => {
    const watcher = createRewindWatcher();

    watcher.observe(110.5);
    const result = watcher.observe(15.91);

    expect(result).toEqual({ fromSeconds: 110.5, toSeconds: 15.91 });
  });

  it('does not flag ordinary forward advance across observations', () => {
    const watcher = createRewindWatcher();

    watcher.observe(10);
    expect(watcher.observe(10.25)).toBeUndefined();
    expect(watcher.observe(20)).toBeUndefined();
  });

  it('reports a detected rewind once — the poll after a rewind is ordinary forward advance, not a re-flag', () => {
    // decision 7: a single re-alignment, not ongoing correction. Without updating state on the
    // discontinuity branch too, every subsequent poll would re-diff against the pre-rewind position
    // and re-flag forever, re-seeking Spotify every poll instead of once.
    const watcher = createRewindWatcher();

    watcher.observe(110.5); // baseline
    expect(watcher.observe(15.91)).toEqual({
      fromSeconds: 110.5,
      toSeconds: 15.91,
    }); // flags the rewind
    expect(watcher.observe(16.16)).toBeUndefined(); // normal forward advance from the new position, not a re-flag
  });

  it('reset() forgets the previous reading, so the next observe() cannot be flagged against it', () => {
    const watcher = createRewindWatcher();

    watcher.observe(110.5);
    watcher.reset();

    // Without reset(), resuming at 15.91 after a pause would misread as a 94.6s rewind.
    expect(watcher.observe(15.91)).toBeUndefined();
  });

  it('a rewind while paused is invisible across a reset — the next start realigns instead (spec: every start aligns)', () => {
    const watcher = createRewindWatcher();

    watcher.observe(110.5); // playing, position at 110.5s
    watcher.reset(); // pause
    // UG's position silently moves to 15.91s while paused — nothing observes it.
    const result = watcher.observe(15.91); // the next start's first poll

    expect(result).toBeUndefined();
  });

  it('detects a genuine rewind resuming after a reset, once two readings exist again', () => {
    const watcher = createRewindWatcher();

    watcher.observe(110.5);
    watcher.reset();
    watcher.observe(15.91); // first reading after reset — never flagged, per above
    const result = watcher.observe(2); // a further rewind, now with a previous reading to compare against

    expect(result).toEqual({ fromSeconds: 15.91, toSeconds: 2 });
  });

  it("does not carry a previous cycle's position across reset — a no-op reset() would misflag the next cycle", () => {
    // Each cycle's starting position is far lower than the previous cycle's, well past the
    // threshold. A no-op reset() would leave the prior cycle's final reading in place, so the next
    // cycle's first observe() would be wrongly flagged as a rewind — pinning that reset() actually
    // clears state, not just that intervals don't stack (poll-loop.test.ts covers that separately).
    const watcher = createRewindWatcher();

    for (let cycle = 0; cycle < 5; cycle++) {
      watcher.reset();
      const cycleStartSeconds = 500 - cycle * 50;
      expect(watcher.observe(cycleStartSeconds)).toBeUndefined();
      expect(watcher.observe(cycleStartSeconds + 0.1)).toBeUndefined();
    }
  });
});
