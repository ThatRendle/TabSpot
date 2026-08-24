import { describe, expect, it, vi } from 'vitest';
import type { Logger } from './logger.ts';
import {
  convertRoster,
  createPartRosterTracker,
  guardPartRosterBridge,
  isPartRosterBridge,
  isUnitVolume,
  type PartRosterBridge,
  parseRosterJson,
} from './part-roster.ts';
import type { Unsubscribe } from './types.ts';

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return { warnings, warn: vi.fn((message: string) => warnings.push(message)) };
}

const TEN_PART_ROSTER = JSON.stringify({
  parts: [
    { num: 0, partName: 'Vocal', volume: 1.0, mute: 0, show: 0 },
    {
      num: 1,
      partName: 'Lead Guitar',
      volume: 0.7952755689620972,
      mute: 0,
      show: 0,
    },
    { num: 5, partName: 'Bass Guitar', volume: 1.0, mute: 0, show: 0 },
    { num: 9, partName: 'Drums', volume: 0.4881889820098877, mute: 0, show: 0 },
  ],
  duration: 205.0,
});

describe('isUnitVolume', () => {
  it('accepts the measured 0-1 range, inclusive', () => {
    expect(isUnitVolume(0)).toBe(true);
    expect(isUnitVolume(1)).toBe(true);
    expect(isUnitVolume(0.488)).toBe(true);
  });

  it('rejects out-of-range, non-finite, and non-number values', () => {
    expect(isUnitVolume(-0.01)).toBe(false);
    expect(isUnitVolume(1.01)).toBe(false);
    expect(isUnitVolume(100)).toBe(false); // a guessed 0-100 scale would pass this if unchecked
    expect(isUnitVolume(Number.NaN)).toBe(false);
    expect(isUnitVolume(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isUnitVolume('0.8')).toBe(false);
    expect(isUnitVolume(undefined)).toBe(false);
  });
});

describe('parseRosterJson', () => {
  it('parses a well-formed roster, matching the measured shape', () => {
    const result = parseRosterJson(TEN_PART_ROSTER);

    expect(result).toEqual({
      ok: true,
      parts: [
        { num: 0, partName: 'Vocal', volume: 1.0 },
        { num: 1, partName: 'Lead Guitar', volume: 0.7952755689620972 },
        { num: 5, partName: 'Bass Guitar', volume: 1.0 },
        { num: 9, partName: 'Drums', volume: 0.4881889820098877 },
      ],
    });
  });

  it('fails, naming the JSON.parse error, on invalid JSON — and does not include the raw text', () => {
    const result = parseRosterJson('{not json');

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('failed to parse');
    expect(result.reason).not.toContain('{not json');
  });

  it('fails when the parsed value is not an object', () => {
    const result = parseRosterJson('42');

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('is not an object');
  });

  it('fails, naming the field, when "parts" is missing or not an array', () => {
    const result = parseRosterJson(JSON.stringify({ duration: 1 }));

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('no "parts" array');
  });

  it('fails on an empty "parts" array', () => {
    const result = parseRosterJson(JSON.stringify({ parts: [] }));

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('empty');
  });

  it('fails the whole parse, naming the index, when one entry has a non-integer num', () => {
    const result = parseRosterJson(
      JSON.stringify({
        parts: [
          { num: 0, partName: 'Vocal', volume: 1.0 },
          { num: 1.5, partName: 'Bad', volume: 0.5 },
        ],
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('parts[1].num');
  });

  it('fails the whole parse, naming the index, when one entry has a negative num', () => {
    const result = parseRosterJson(
      JSON.stringify({ parts: [{ num: -1, partName: 'Bad', volume: 0.5 }] }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('parts[0].num');
  });

  it('fails the whole parse, naming the index, when one entry has a non-string partName', () => {
    const result = parseRosterJson(
      JSON.stringify({ parts: [{ num: 0, partName: 7, volume: 0.5 }] }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('parts[0].partName');
  });

  it('fails the whole parse, naming the index, when one entry has a volume outside 0-1', () => {
    const result = parseRosterJson(
      JSON.stringify({
        parts: [
          { num: 0, partName: 'Vocal', volume: 1.0 },
          { num: 1, partName: 'Bad', volume: 100 }, // guessed-0-100 shape, exactly what must be rejected
        ],
      }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('parts[1].volume');
  });

  it('fails the whole parse when a part entry is not an object', () => {
    const result = parseRosterJson(JSON.stringify({ parts: [null] }));

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('parts[0]');
  });

  it('does not log or echo the roster JSON on a successful parse — the caller decides what to log', () => {
    // parseRosterJson itself performs no logging (pure function); this pins the *return value* shape
    // so a future change cannot smuggle the whole payload back out through, say, a debug field.
    const result = parseRosterJson(TEN_PART_ROSTER);
    if (!result.ok) throw new Error('expected success');
    expect(Object.keys(result)).toEqual(['ok', 'parts']);
  });
});

describe('createPartRosterTracker', () => {
  it('getRoster() is undefined until a baseline has been applied — "no roster" is not a sentinel value', () => {
    const tracker = createPartRosterTracker();

    expect(tracker.getRoster()).toBeUndefined();
  });

  it('applyBaseline() populates the roster from parsed parts', () => {
    const tracker = createPartRosterTracker();

    tracker.applyBaseline([
      { num: 0, partName: 'Vocal', volume: 1.0 },
      { num: 5, partName: 'Bass Guitar', volume: 1.0 },
    ]);

    expect(tracker.getRoster()).toEqual(
      new Map([
        [0, 1.0],
        [5, 1.0],
      ]),
    );
  });

  it('applyBaseline() replaces a prior baseline outright, not merges', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);

    tracker.applyBaseline([{ num: 1, partName: 'Bass', volume: 0.8 }]);

    expect(tracker.getRoster()).toEqual(new Map([[1, 0.8]]));
  });

  it('applyUpdate() rejects an update before any baseline exists — "no roster" discriminator', () => {
    const tracker = createPartRosterTracker();

    const result = tracker.applyUpdate(0, 0.5);

    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining('no roster to update'),
    });
    expect(tracker.getRoster()).toBeUndefined();
  });

  it('applyUpdate() rejects a part index the baseline never named — "is a part known" discriminator', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);

    const result = tracker.applyUpdate(7, 0.5);

    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining('part 7 is not in the observed roster'),
    });
    expect(tracker.getRoster()).toEqual(new Map([[0, 1.0]])); // untouched by the rejected update
  });

  it('applyUpdate() rejects a volume outside 0-1 for a known part — "is a volume in range" discriminator', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);

    const result = tracker.applyUpdate(0, 1.5);

    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining('is not a finite 0-1 float'),
    });
    expect(tracker.getRoster()).toEqual(new Map([[0, 1.0]])); // untouched — a bad update never wins
  });

  it('applyUpdate() applies a genuinely different volume for a known part', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);

    const result = tracker.applyUpdate(0, 0.6);

    expect(result).toEqual({ ok: true, changed: true });
    expect(tracker.getRoster()).toEqual(new Map([[0, 0.6]]));
  });

  it('applyUpdate() dedupes repeated identical values — the measured 3-5 duplicate emissions', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
    tracker.applyUpdate(0, 0.6);

    const results = [
      tracker.applyUpdate(0, 0.6),
      tracker.applyUpdate(0, 0.6),
      tracker.applyUpdate(0, 0.6),
    ];

    expect(results).toEqual([
      { ok: true, changed: false },
      { ok: true, changed: false },
      { ok: true, changed: false },
    ]);
    expect(tracker.getRoster()).toEqual(new Map([[0, 0.6]]));
  });

  it('getRoster() returns a snapshot, not a live view — mutating it must not affect the tracker', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);

    const snapshot = tracker.getRoster();
    (snapshot as Map<number, number>).set(0, 0);

    expect(tracker.getRoster()).toEqual(new Map([[0, 1.0]]));
  });

  it('N7: applyBaseline() clears stale outstanding expectations from the previous score — a second onScoreLoaded (tab/instrument switch)', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
    tracker.expectOwnWrite(0, 0); // e.g. mute() writes queued, echo not yet delivered

    // A second onScoreLoaded arrives (a different score, or a tab/instrument switch) before that
    // echo lands — the stale expectation must not outlive the roster it belonged to.
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 0.6 }]);

    // If the stale expectation had survived, this genuinely external update would be swallowed as
    // if it were the previous score's own echo, and the new baseline would never adopt it.
    const applied = tracker.applyUpdate(0, 0);
    expect(applied).toEqual({ ok: true, changed: true });
    expect(tracker.getRoster()).toEqual(new Map([[0, 0]]));
  });

  describe('attribution — expectOwnWrite / onExternalChange (block 3F round 2, ruling A2)', () => {
    it('a matched expectation is consumed — it does not linger to misattribute a later, unrelated external change to the same value', () => {
      // The queue entry for `expectOwnWrite(0, 0)` must be spent the first time an incoming update
      // matches it. If it lingers (a mutant that stops splicing the matched entry out), a completely
      // unrelated later external change that happens to land on the same value gets swallowed as if
      // it were an echo — the baseline never adopts it.
      const tracker = createPartRosterTracker();
      tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);

      tracker.expectOwnWrite(0, 0);
      expect(tracker.applyUpdate(0, 0)).toEqual({ ok: true, changed: true });
      expect(tracker.getRoster()).toEqual(new Map([[0, 1.0]])); // own write — baseline untouched

      // Move the baseline elsewhere via a genuine external change, with no expectation involved.
      expect(tracker.applyUpdate(0, 0.5)).toEqual({ ok: true, changed: true });
      expect(tracker.getRoster()).toEqual(new Map([[0, 0.5]]));

      // A second, independent external change happens to land back on 0 — the exact value the FIRST
      // expectation (long since consumed) used. It must be attributed to UG, not swallowed.
      expect(tracker.applyUpdate(0, 0)).toEqual({ ok: true, changed: true });
      expect(tracker.getRoster()).toEqual(new Map([[0, 0]]));
    });

    it('R21: a matched expectation is consumed even when the matching value is already live — the dedup-collision case', () => {
      // part-roster.ts's own comment: "an expectation that matches the value already live must
      // still be cleared, or it lingers to misattribute an unrelated future echo of that same
      // value." Reachable when mute()/restore() writes a value a part is already at (e.g. a part
      // already faded to 0 before mute() zeroes it). Consumption must happen unconditionally, not
      // only on the branch that also changes `live` — moving it after the `live.get() === volume`
      // early return (the pre-fix shape) leaves this expectation queued forever, and this test
      // catches exactly that reordering.
      const tracker = createPartRosterTracker();
      tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 0 }]);

      tracker.expectOwnWrite(0, 0); // e.g. mute() zeroing a part already at 0
      expect(tracker.applyUpdate(0, 0)).toEqual({ ok: true, changed: false }); // dedup, not attribution
      expect(tracker.getRoster()).toEqual(new Map([[0, 0]])); // baseline untouched either way here

      // If the expectation above still lingered, this unrelated later external change to the SAME
      // value would be swallowed as an echo instead of adopted.
      tracker.applyUpdate(0, 0.5); // move it away from 0 first, uneventfully
      expect(tracker.applyUpdate(0, 0)).toEqual({ ok: true, changed: true });
      expect(tracker.getRoster()).toEqual(new Map([[0, 0]]));
    });

    it('expectOwnWrite queues per part independently — an expectation for part 0 does not intercept part 1', () => {
      const tracker = createPartRosterTracker();
      tracker.applyBaseline([
        { num: 0, partName: 'Vocal', volume: 1.0 },
        { num: 1, partName: 'Bass', volume: 1.0 },
      ]);

      tracker.expectOwnWrite(0, 0);
      const result = tracker.applyUpdate(1, 0); // a genuine external change to a DIFFERENT part

      expect(result).toEqual({ ok: true, changed: true });
      expect(tracker.getRoster()).toEqual(
        new Map([
          [0, 1.0],
          [1, 0],
        ]),
      ); // part 1's baseline updated — the part-0 expectation must not have intercepted it
    });

    it('onExternalChange fires only for UG-originated changes, never for a matched own-write echo', () => {
      const tracker = createPartRosterTracker();
      tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
      const seen: Array<[number, number]> = [];
      tracker.onExternalChange((part, volume) => seen.push([part, volume]));

      tracker.expectOwnWrite(0, 0);
      tracker.applyUpdate(0, 0); // own — must not fire
      tracker.applyUpdate(0, 0.6); // external — must fire

      expect(seen).toEqual([[0, 0.6]]);
    });

    it('onExternalChange: an unsubscribe stops further notifications', () => {
      const tracker = createPartRosterTracker();
      tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
      const seen: Array<[number, number]> = [];
      const unsubscribe = tracker.onExternalChange((part, volume) =>
        seen.push([part, volume]),
      );

      unsubscribe();
      tracker.applyUpdate(0, 0.6);

      expect(seen).toEqual([]);
    });

    it('holds multiple distinct outstanding expectations per part, not just the most recently registered one', () => {
      // A bound of "1" (a mutant of the real 16) would keep only the last-pushed expectation, so
      // every earlier one arrives with nothing left to match — misattributed as external. Delivering
      // out of push order additionally proves matching is by value, not by arrival sequence.
      const tracker = createPartRosterTracker();
      tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
      const ownValues = [0.1, 0.2, 0.3, 0.4, 0.5];

      for (const value of ownValues) {
        tracker.expectOwnWrite(0, value);
      }
      for (const value of [...ownValues].reverse()) {
        expect(tracker.applyUpdate(0, value)).toEqual({
          ok: true,
          changed: true,
        });
      }

      expect(tracker.getRoster()).toEqual(new Map([[0, 1.0]])); // baseline never touched by any of them
    });

    it('N17: MAX_PENDING_OWN_WRITES_PER_PART (16) evicts the oldest pending write once exceeded — an unbounded queue would misattribute the echo the cap is meant to have forgotten', () => {
      // Without the cap's `queue.shift()`, the value pushed first (index 0 below) would still be in
      // the queue when its echo arrives, and it would be attributed as this module's own write —
      // baseline untouched, no external-change notification. With the cap, 17 pushes evict that
      // first entry, so the same echo is attributed to UG: baseline updates, the listener fires.
      const tracker = createPartRosterTracker();
      tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
      const seenExternal: Array<[number, number]> = [];
      tracker.onExternalChange((part, volume) =>
        seenExternal.push([part, volume]),
      );

      for (let i = 0; i <= 16; i++) {
        tracker.expectOwnWrite(0, i / 100);
      }

      const result = tracker.applyUpdate(0, 0); // the evicted (first-pushed) value

      expect(result).toEqual({ ok: true, changed: true });
      expect(seenExternal).toEqual([[0, 0]]); // attributed as external — proof it was evicted
      expect(tracker.getRoster()).toEqual(new Map([[0, 0]])); // baseline adopted it
    });
  });
});

describe('guardPartRosterBridge (block 3F round 4, R26)', () => {
  function throwingBridge(): PartRosterBridge {
    return {
      getRoster: () => {
        throw new Error('boom getRoster');
      },
      expectOwnWrite: () => {
        throw new Error('boom expectOwnWrite');
      },
      withdrawOwnWrite: () => {
        throw new Error('boom withdrawOwnWrite');
      },
      onExternalChange: () => {
        throw new Error('boom onExternalChange');
      },
    };
  }

  it('getRoster: a throw is caught, reported naming the member, and returns undefined — the safe default an absent bridge would produce', () => {
    const logger = fakeLogger();
    const guarded = guardPartRosterBridge(throwingBridge(), logger);

    expect(guarded.getRoster()).toBeUndefined();
    expect(
      logger.warnings.some(
        (w) => w.includes('getRoster') && w.includes('threw'),
      ),
    ).toBe(true);
  });

  it('expectOwnWrite: a throw is caught, reported, and does not propagate', () => {
    const logger = fakeLogger();
    const guarded = guardPartRosterBridge(throwingBridge(), logger);

    expect(() => guarded.expectOwnWrite(0, 0)).not.toThrow();
    expect(
      logger.warnings.some(
        (w) => w.includes('expectOwnWrite') && w.includes('threw'),
      ),
    ).toBe(true);
  });

  it('withdrawOwnWrite: a throw is caught, reported, and does not propagate — the exact case that aborted mute() mid-mix before this ruling', () => {
    const logger = fakeLogger();
    const guarded = guardPartRosterBridge(throwingBridge(), logger);

    expect(() => guarded.withdrawOwnWrite(0, 0)).not.toThrow();
    expect(
      logger.warnings.some(
        (w) => w.includes('withdrawOwnWrite') && w.includes('threw'),
      ),
    ).toBe(true);
  });

  it('onExternalChange: a throw at subscription is caught, reported, and a no-op unsubscribe is returned instead of propagating — the exact case that made attach() fatal before this ruling', () => {
    const logger = fakeLogger();
    const guarded = guardPartRosterBridge(throwingBridge(), logger);
    let unsubscribe: (() => void) | undefined;

    expect(() => {
      unsubscribe = guarded.onExternalChange(() => {});
    }).not.toThrow();
    expect(
      logger.warnings.some(
        (w) => w.includes('onExternalChange') && w.includes('threw'),
      ),
    ).toBe(true);
    // N15: a bare call, not `unsubscribe?.()` — the optional call short-circuits when
    // `unsubscribe` is `undefined`, so this assertion would pass even if the "always returns a
    // real function" half of the ruling were dropped entirely (both `return safeDefault` ->
    // `return undefined` and the `() => {}` default -> `undefined` mutants survived it).
    expect(unsubscribe).toBeTypeOf('function');
    expect(() => unsubscribe?.()).not.toThrow();
    expect(() => (unsubscribe as () => void)()).not.toThrow();
  });

  it('N16: a member that keeps throwing warns once per episode, not once per call — a diagnostic that floods is a diagnostic nobody reads', () => {
    const logger = fakeLogger();
    const guarded = guardPartRosterBridge(throwingBridge(), logger);

    guarded.getRoster();
    guarded.getRoster();
    guarded.getRoster();

    expect(
      logger.warnings.filter(
        (w) => w.includes('getRoster') && w.includes('threw'),
      ),
    ).toHaveLength(1);
  });

  it('N16: a member that recovers, then throws again, warns again — the episode reset is tied to the member actually succeeding', () => {
    const logger = fakeLogger();
    let shouldThrow = true;
    const bridge: PartRosterBridge = {
      getRoster: () => {
        if (shouldThrow) {
          throw new Error('boom getRoster');
        }
        return new Map([[0, 1.0]]);
      },
      expectOwnWrite: () => {},
      withdrawOwnWrite: () => {},
      onExternalChange: () => () => {},
    };
    const guarded = guardPartRosterBridge(bridge, logger);

    guarded.getRoster(); // episode 1: warns
    shouldThrow = false;
    guarded.getRoster(); // recovers: no warn, and clears the flag
    shouldThrow = true;
    guarded.getRoster(); // episode 2: warns again

    expect(
      logger.warnings.filter(
        (w) => w.includes('getRoster') && w.includes('threw'),
      ),
    ).toHaveLength(2);
  });

  it('R27: an Unsubscribe that throws when called does not propagate — the exact case that made dispose() throw and skip the unhook loop', () => {
    const logger = fakeLogger();
    const bridge: PartRosterBridge = {
      getRoster: () => undefined,
      expectOwnWrite: () => {},
      withdrawOwnWrite: () => {},
      onExternalChange: () => () => {
        throw new Error('unsub boom');
      },
    };
    const guarded = guardPartRosterBridge(bridge, logger);

    const unsubscribe = guarded.onExternalChange(() => {});

    expect(() => unsubscribe()).not.toThrow();
    expect(
      logger.warnings.some(
        (w) => w.includes('Unsubscribe') && w.includes('threw'),
      ),
    ).toBe(true);
  });

  it('R27: an Unsubscribe that is not a function does not propagate a TypeError when called', () => {
    const logger = fakeLogger();
    const bridge: PartRosterBridge = {
      getRoster: () => undefined,
      expectOwnWrite: () => {},
      withdrawOwnWrite: () => {},
      // Deliberately not an Unsubscribe — a hostile bridge is untrusted at every crossing (B2).
      onExternalChange: () => 42 as unknown as Unsubscribe,
    };
    const guarded = guardPartRosterBridge(bridge, logger);

    const unsubscribe = guarded.onExternalChange(() => {});

    expect(() => unsubscribe()).not.toThrow();
    expect(
      logger.warnings.some(
        (w) => w.includes('non-function') && w.includes('onExternalChange'),
      ),
    ).toBe(true);
  });

  it('a bridge that does not throw is called through unchanged — the guard is not a blanket override of every call', () => {
    const logger = fakeLogger();
    const roster = new Map([[0, 1.0]]);
    const bridge: PartRosterBridge = {
      getRoster: () => roster,
      expectOwnWrite: vi.fn(),
      withdrawOwnWrite: vi.fn(),
      onExternalChange: vi.fn(() => () => {}),
    };
    const guarded = guardPartRosterBridge(bridge, logger);

    expect(guarded.getRoster()).toBe(roster);
    guarded.expectOwnWrite(1, 0.5);
    guarded.withdrawOwnWrite(1, 0.5);
    const received: [number, number][] = [];
    guarded.onExternalChange((part, volume) => received.push([part, volume]));

    expect(bridge.expectOwnWrite).toHaveBeenCalledWith(1, 0.5);
    expect(bridge.withdrawOwnWrite).toHaveBeenCalledWith(1, 0.5);
    // Row F (N19, round 6): `guardPartRosterBridge` wraps the listener itself to convert (part,
    // volume) before it reaches the caller, so `bridge.onExternalChange` is no longer called with the
    // exact reference `guarded.onExternalChange` received — it's called with the wrapper. Proven
    // forwarding by exercising it, not by reference equality.
    expect(bridge.onExternalChange).toHaveBeenCalledTimes(1);
    const call = (bridge.onExternalChange as ReturnType<typeof vi.fn>).mock
      .calls[0];
    if (call === undefined) throw new Error('onExternalChange was not called');
    const forwardedListener = call[0] as (part: number, volume: number) => void;
    forwardedListener(1, 0.5);
    expect(received).toEqual([[1, 0.5]]);
    expect(logger.warnings).toEqual([]);
  });

  it('R32: one member throwing does not suppress a warning from a different member throwing next — notified is scoped per member, not shared', () => {
    const logger = fakeLogger();
    const guarded = guardPartRosterBridge(throwingBridge(), logger);

    guarded.getRoster(); // consumes getRoster's own `notified`
    guarded.expectOwnWrite(0, 0); // must warn on its own, not be suppressed by getRoster's flag

    expect(
      logger.warnings.some(
        (w) => w.includes('getRoster') && w.includes('threw'),
      ),
    ).toBe(true);
    expect(
      logger.warnings.some(
        (w) => w.includes('expectOwnWrite') && w.includes('threw'),
      ),
    ).toBe(true);
  });

  describe('N19 / row F: onExternalChange converts (part, volume) before the listener sees them', () => {
    function bridgeFiring(part: unknown, volume: unknown): PartRosterBridge {
      return {
        getRoster: () => undefined,
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: (listener) => {
          (listener as (part: unknown, volume: unknown) => void)(part, volume);
          return () => {};
        },
      };
    }

    it.each([
      ['negative index', -1, 0.5],
      ['huge index', 1e9, 0.5],
      ['non-integer index', 1.5, 0.5],
      ['NaN index', Number.NaN, 0.5],
      ['string index', 'zero', 0.5],
      ['undefined index', undefined, 0.5],
      ['null index', null, 0.5],
      ['object index', {}, 0.5],
      ['out-of-range volume', 0, 2],
      ['negative volume', 0, -0.1],
      ['NaN volume', 0, Number.NaN],
      ['non-number volume', 0, 'loud'],
    ] as const)('%s: does not reach the listener', (_label, part, volume) => {
      const logger = fakeLogger();
      const guarded = guardPartRosterBridge(bridgeFiring(part, volume), logger);
      const received: unknown[] = [];

      guarded.onExternalChange((p, v) => received.push([p, v]));

      expect(received).toEqual([]);
      expect(
        logger.warnings.some(
          (w) => w.includes('onExternalChange') && w.includes('invalid'),
        ),
      ).toBe(true);
    });

    it('a valid (part, volume) pair reaches the listener unchanged', () => {
      const logger = fakeLogger();
      const guarded = guardPartRosterBridge(bridgeFiring(3, 0.42), logger);
      const received: [number, number][] = [];

      guarded.onExternalChange((p, v) => received.push([p, v]));

      expect(received).toEqual([[3, 0.42]]);
      expect(logger.warnings).toEqual([]);
    });

    describe('N21 (round 7): the invalid-pair diagnostic is itself a crossing — JSON.stringify on the rejected value must not throw into the page', () => {
      // Deliberately does NOT invoke the listener synchronously during subscription (`bridgeFiring`
      // above does that, and would let a throwing listener escape through `guard`'s own outer
      // try/catch — masking exactly the hazard N21 is about). The real UG callback fires later,
      // outside that subscribe call, so this fixture captures the forwarded listener and fires it
      // separately — matching `guardPartRosterBridge`'s R32 test above.
      function guardedListener(
        logger: ReturnType<typeof fakeLogger>,
      ): (part: unknown, volume: unknown) => void {
        const bridge: PartRosterBridge = {
          getRoster: () => undefined,
          expectOwnWrite: () => {},
          withdrawOwnWrite: () => {},
          onExternalChange: vi.fn(() => () => {}),
        };
        const guarded = guardPartRosterBridge(bridge, logger);
        guarded.onExternalChange(() => {});
        const call = (bridge.onExternalChange as ReturnType<typeof vi.fn>).mock
          .calls[0];
        if (call === undefined)
          throw new Error('onExternalChange was not called');
        return call[0] as (part: unknown, volume: unknown) => void;
      }

      it('a BigInt partIndex does not throw into the page and is diagnosed', () => {
        const logger = fakeLogger();
        const forwardedListener = guardedListener(logger);

        expect(() => forwardedListener(1n, 0.5)).not.toThrow();

        expect(
          logger.warnings.some((w) => w.includes('onExternalChange')),
        ).toBe(true);
      });

      it('a partIndex whose toJSON throws does not throw into the page and is diagnosed', () => {
        const logger = fakeLogger();
        const forwardedListener = guardedListener(logger);
        const hostilePartIndex = {
          toJSON() {
            throw new Error('toJSON boom');
          },
        };

        expect(() => forwardedListener(hostilePartIndex, 0.5)).not.toThrow();

        expect(
          logger.warnings.some((w) => w.includes('onExternalChange')),
        ).toBe(true);
      });
    });
  });

  describe('N20: guardUnsubscribe rate-limits its own warning to once per episode', () => {
    it('a throwing Unsubscribe called repeatedly warns only once', () => {
      const logger = fakeLogger();
      const bridge: PartRosterBridge = {
        getRoster: () => undefined,
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => () => {
          throw new Error('unsub boom');
        },
      };
      const guarded = guardPartRosterBridge(bridge, logger);
      const unsubscribe = guarded.onExternalChange(() => {});

      unsubscribe();
      unsubscribe();
      unsubscribe();

      expect(
        logger.warnings.filter(
          (w) => w.includes('Unsubscribe') && w.includes('threw'),
        ),
      ).toHaveLength(1);
    });

    it('a non-function Unsubscribe called repeatedly warns only once', () => {
      const logger = fakeLogger();
      const bridge: PartRosterBridge = {
        getRoster: () => undefined,
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => 42 as unknown as Unsubscribe,
      };
      const guarded = guardPartRosterBridge(bridge, logger);
      const unsubscribe = guarded.onExternalChange(() => {});

      unsubscribe();
      unsubscribe();

      expect(
        logger.warnings.filter(
          (w) => w.includes('non-function') && w.includes('onExternalChange'),
        ),
      ).toHaveLength(1);
    });
  });
});

describe('isPartRosterBridge — each member check is independently load-bearing (R31)', () => {
  const valid: PartRosterBridge = {
    getRoster: () => undefined,
    expectOwnWrite: () => {},
    withdrawOwnWrite: () => {},
    onExternalChange: () => () => {},
  };

  it('accepts a value with all four members', () => {
    expect(isPartRosterBridge(valid)).toBe(true);
  });

  it('rejects a value missing only getRoster', () => {
    const { getRoster: _getRoster, ...rest } = valid;
    expect(isPartRosterBridge(rest)).toBe(false);
  });

  it('rejects a value missing only expectOwnWrite — R29: this is the member whose absence leaves UG permanently silent after un-mute', () => {
    const { expectOwnWrite: _expectOwnWrite, ...rest } = valid;
    expect(isPartRosterBridge(rest)).toBe(false);
  });

  it('rejects a value missing only withdrawOwnWrite (R25)', () => {
    const { withdrawOwnWrite: _withdrawOwnWrite, ...rest } = valid;
    expect(isPartRosterBridge(rest)).toBe(false);
  });

  it('rejects a value missing only onExternalChange', () => {
    const { onExternalChange: _onExternalChange, ...rest } = valid;
    expect(isPartRosterBridge(rest)).toBe(false);
  });
});

describe('convertRoster (block 3F round 6, R30 — row E of the crossing enumeration)', () => {
  it('C1: a non-iterable object ({ size }) does not throw and produces an accurate diagnostic', () => {
    const logger = fakeLogger();

    expect(convertRoster({ size: 2 }, logger)).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('not iterable'))).toBe(true);
  });

  it('C2: an empty array converts to an empty Map, not a misleading "already muted" refusal', () => {
    const logger = fakeLogger();

    const converted = convertRoster([], logger);

    expect(converted).toEqual(new Map());
    expect(logger.warnings).toEqual([]);
  });

  it('C3: a string is iterable but its characters are not [part, volume] pairs — refused with a named diagnostic, not silently misread', () => {
    const logger = fakeLogger();

    expect(convertRoster('roster', logger)).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('pair'))).toBe(true);
  });

  it('C4: null does not throw', () => {
    const logger = fakeLogger();

    expect(convertRoster(null, logger)).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('not iterable'))).toBe(true);
  });

  it('C5: a real Map whose size getter throws is still converted — iteration never reads size', () => {
    const logger = fakeLogger();
    const hostile = new Map([[0, 1]]);
    Object.defineProperty(hostile, 'size', {
      get(): number {
        throw new Error('size boom');
      },
    });

    const converted = convertRoster(hostile, logger);

    expect(converted).toEqual(new Map([[0, 1]]));
    expect(logger.warnings).toEqual([]);
  });

  it('C6: an object whose Symbol.iterator throws does not throw out of convertRoster', () => {
    const logger = fakeLogger();
    const hostile = {
      [Symbol.iterator]() {
        throw new Error('iter boom');
      },
    };

    expect(convertRoster(hostile, logger)).toBeUndefined();
    expect(logger.warnings.length).toBeGreaterThan(0);
  });

  it('C7: an iterator yielding garbage entries is refused, not partially converted', () => {
    const logger = fakeLogger();
    const hostile = {
      [Symbol.iterator]() {
        let done = false;
        return {
          next: () => {
            if (done) {
              return { value: undefined, done: true };
            }
            done = true;
            return { value: 'not-a-pair', done: false };
          },
        };
      },
    };

    expect(convertRoster(hostile, logger)).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('pair'))).toBe(true);
  });

  it('C8: a well-formed Map (control) converts to an equal, independently-owned Map', () => {
    const logger = fakeLogger();
    const source = new Map([
      [0, 1.0],
      [1, 0.5],
    ]);

    const converted = convertRoster(source, logger);

    expect(converted).toEqual(source);
    expect(converted).not.toBe(source);
    expect(logger.warnings).toEqual([]);
  });

  it('N22(a): an array-like entry (not a real Array) is refused, not accepted as a pair', () => {
    const logger = fakeLogger();
    const arrayLike = { 0: 0, 1: 0.5, length: 2 };
    const hostile = {
      [Symbol.iterator]() {
        let done = false;
        return {
          next: () => {
            if (done) {
              return { value: undefined, done: true };
            }
            done = true;
            return { value: arrayLike, done: false };
          },
        };
      },
    };

    expect(convertRoster(hostile, logger)).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('pair'))).toBe(true);
  });

  it('N22(b): a 3-element array entry is refused, not silently truncated to its first two members', () => {
    const logger = fakeLogger();
    const hostile = {
      [Symbol.iterator]() {
        let done = false;
        return {
          next: () => {
            if (done) {
              return { value: undefined, done: true };
            }
            done = true;
            return { value: [0, 0.5, 'extra'], done: false };
          },
        };
      },
    };

    expect(convertRoster(hostile, logger)).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('pair'))).toBe(true);
  });

  it('undefined converts to undefined without a warning — "no roster yet" is not itself a diagnostic', () => {
    const logger = fakeLogger();

    expect(convertRoster(undefined, logger)).toBeUndefined();
    expect(logger.warnings).toEqual([]);
  });

  it('rejects an entry with an out-of-range part index or an out-of-0-1 volume, refusing the whole roster', () => {
    const logger = fakeLogger();

    expect(
      convertRoster(
        [
          [0, 1.0],
          [-1, 0.5],
        ],
        logger,
      ),
    ).toBeUndefined();
    expect(
      convertRoster(
        [
          [0, 1.0],
          [1, 1.5],
        ],
        logger,
      ),
    ).toBeUndefined();
  });
});
