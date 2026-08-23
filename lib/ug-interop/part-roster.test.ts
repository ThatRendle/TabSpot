import { describe, expect, it } from 'vitest';
import {
  createPartRosterTracker,
  isUnitVolume,
  parseRosterJson,
} from './part-roster.ts';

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
  });
});
