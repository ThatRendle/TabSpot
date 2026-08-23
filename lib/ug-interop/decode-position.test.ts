import { describe, expect, it } from 'vitest';
import {
  decodePlaybackPositionEvent,
  describePositionEventArityMismatch,
  EXPECTED_POSITION_EVENT_ARITY,
} from './decode-position.ts';

// Verbatim from DEVLOG.md, group 3 opening brief — 119 live events decoded, arg 0 = elapsed
// seconds, arg 3 = measure index.
const LIVE_SAMPLES: ReadonlyArray<{
  readonly args: readonly unknown[];
  readonly elapsedSeconds: number;
  readonly measureIndex: number;
}> = [
  {
    args: [59.396, 147.64, 0, 18, 202, 5],
    elapsedSeconds: 59.396,
    measureIndex: 18,
  },
  {
    args: [67.905, 919.256, 0, 20, 233, 5],
    elapsedSeconds: 67.905,
    measureIndex: 20,
  },
  {
    args: [95.48, 792.33, 0, 29, 316, 8],
    elapsedSeconds: 95.48,
    measureIndex: 29,
  },
  {
    args: [97.096, 916.512, 0, 29, 320, 8],
    elapsedSeconds: 97.096,
    measureIndex: 29,
  },
];

describe('decodePlaybackPositionEvent', () => {
  it.each(LIVE_SAMPLES)(
    'decodes arg 0 as elapsedSeconds and arg 3 as measureIndex from $args',
    ({ args, elapsedSeconds, measureIndex }) => {
      const result = decodePlaybackPositionEvent(args);

      expect(result).toEqual({
        ok: true,
        sample: { source: 'push', elapsedSeconds, measureIndex },
      });
    },
  );

  it('ignores unmodelled args 1, 2, 4, 5 — the sample carries only source, elapsedSeconds and measureIndex', () => {
    const result = decodePlaybackPositionEvent([1, 2, 3, 4, 5, 6]);

    expect(result).toEqual({
      ok: true,
      sample: { source: 'push', elapsedSeconds: 1, measureIndex: 4 },
    });
    if (result.ok) {
      expect(Object.keys(result.sample).sort()).toEqual(
        ['elapsedSeconds', 'measureIndex', 'source'].sort(),
      );
    }
  });

  it('rejects too few arguments rather than guessing (length 3, one short of the measure-index arg)', () => {
    const result = decodePlaybackPositionEvent([1, 2, 3]);

    expect(result.ok).toBe(false);
  });

  it('accepts exactly enough arguments — length 4, the accepting side of the same boundary', () => {
    const result = decodePlaybackPositionEvent([1, 2, 3, 4]);

    expect(result).toEqual({
      ok: true,
      sample: { source: 'push', elapsedSeconds: 1, measureIndex: 4 },
    });
  });

  it('rejects a non-numeric elapsed-seconds arg', () => {
    const result = decodePlaybackPositionEvent(['not-a-number', 0, 0, 1, 0, 0]);

    expect(result.ok).toBe(false);
  });

  it('rejects a non-numeric measure-index arg', () => {
    const result = decodePlaybackPositionEvent([1, 0, 0, 'not-a-number', 0, 0]);

    expect(result.ok).toBe(false);
  });

  it('rejects non-finite values (NaN, Infinity)', () => {
    expect(decodePlaybackPositionEvent([Number.NaN, 0, 0, 1, 0, 0]).ok).toBe(
      false,
    );
    expect(
      decodePlaybackPositionEvent([1, 0, 0, Number.POSITIVE_INFINITY, 0, 0]).ok,
    ).toBe(false);
  });
});

describe('describePositionEventArityMismatch', () => {
  it('reports no mismatch at the measured arity of 6', () => {
    expect(
      describePositionEventArityMismatch(EXPECTED_POSITION_EVENT_ARITY),
    ).toBeUndefined();
  });

  it('names expected vs observed when the arity is not 6 — a reshape to 4 args must not pass silently', () => {
    const description = describePositionEventArityMismatch(4);

    expect(description).toBeDefined();
    expect(description).toContain('expected 6');
    expect(description).toContain('observed 4');
  });

  it('flags an arity larger than 6 too, not only a shrink', () => {
    expect(describePositionEventArityMismatch(8)).toBeDefined();
  });
});
