import { describe, expect, it, vi } from 'vitest';
import {
  computeVerdict,
  hookAllOnCallbacks,
  LOAD_WINDOW_GRACE_MS,
  type LoadRecorderClock,
  type RecordedCall,
  type RecorderMeta,
  startLoadRecorder,
} from './load-recorder.ts';
import type { Logger } from './logger.ts';
import type { WasmModule } from './xtz-hooks.ts';

function fakeLogger(): Logger & { warnings: unknown[][] } {
  const warnings: unknown[][] = [];
  return {
    warnings,
    warn: vi.fn((message: string, detail?: unknown) =>
      warnings.push([message, detail]),
    ),
  };
}

function call(name: string, args: unknown[], t: number): RecordedCall {
  return { name, args, t };
}

/**
 * A fully "healthy" meta baseline — every test overrides only what it's exercising. `hookedAtMs`
 * defaults every default-baseline name to the same instant as `hookInstalledAtMs` (matching a first
 * poll that hooks everything present at once — the common case, and round-3's tests all assumed it
 * implicitly); round 4's late-hook tests override it explicitly to place a name after that instant.
 */
function meta(overrides: Partial<RecorderMeta> = {}): RecorderMeta {
  return {
    pollsAttempted: 5,
    maxPolls: 20_000,
    moduleFoundAtMs: 1,
    hookInstalledAtMs: 3,
    hookedNames: ['onScoreLoadingStarted', 'onScoreLoaded'],
    hookedAtMs: { onScoreLoadingStarted: 3, onScoreLoaded: 3 },
    hookFailures: [],
    compromisedNames: [],
    giveUpReason: undefined,
    ...overrides,
  };
}

describe('computeVerdict', () => {
  it('module-never-found: still polling, under budget', () => {
    const result = computeVerdict(
      [],
      meta({
        moduleFoundAtMs: undefined,
        hookInstalledAtMs: undefined,
        hookedNames: [],
        pollsAttempted: 50,
        maxPolls: 20_000,
        giveUpReason: 'nothing yet',
      }),
    );

    expect(result.case).toBe('module-never-found');
    expect(result.reason).toContain('50 of 20000 polls attempted so far');
    expect(result.reason).toContain('still polling');
    expect(result.reason).not.toContain('budget exhausted');
  });

  it('race-lost, not module-never-found: the module was found but nothing was ever hooked on it (reviewer R16 — moduleFoundAtMs is a fact this branch itself knows)', () => {
    const result = computeVerdict(
      [],
      meta({
        moduleFoundAtMs: 0,
        hookInstalledAtMs: undefined,
        hookedNames: [],
        pollsAttempted: 30,
        maxPolls: 30,
      }),
    );

    expect(result.case).toBe('race-lost');
    expect(result.reason).not.toContain('has not appeared');
    expect(result.reason).toContain('the module was found');
    expect(result.reason).toContain('no hookable own on* member');
  });

  it('module-never-found: budget exhausted (reviewer R8 — must not read as "still polling")', () => {
    const result = computeVerdict(
      [],
      meta({
        moduleFoundAtMs: undefined,
        hookInstalledAtMs: undefined,
        hookedNames: [],
        pollsAttempted: 20_000,
        maxPolls: 20_000,
        giveUpReason: 'scanned 0 elements',
      }),
    );

    expect(result.case).toBe('module-never-found');
    expect(result.reason).toContain('budget exhausted after 20000 of 20000');
    expect(result.reason).toContain('scanned 0 elements');
  });

  it('hook-integrity-lost: a compromised name blocks every other conclusion (reviewer R6), even with a clean roster present', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlayInstrumentsChanged', [0, 1], 6),
      call('onPlayInstrumentsChanged', [1, 0.8], 6),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(
      log,
      meta({ compromisedNames: ['onPartAudioStateChanged'] }),
    );

    expect(result.case).toBe('hook-integrity-lost');
    expect(result.reason).toContain('onPartAudioStateChanged');
    expect(result.reason).toContain('Inconclusive');
  });

  it('race-lost: onScoreLoadingStarted is not an own member of the module at all', () => {
    const result = computeVerdict(
      [call('onScoreLoaded', [], 8)],
      meta({ hookedNames: ['onScoreLoaded'] }),
    );

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain(
      'has no own onScoreLoadingStarted member at all',
    );
  });

  it('race-lost: nothing was hooked at all (reviewer C4 — must not claim a timing loss it cannot prove)', () => {
    const result = computeVerdict([], meta({ hookedNames: [] }));

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain('no callbacks were hooked at all');
    expect(result.reason).not.toContain('was not in place before');
  });

  it('race-lost: onScoreLoadingStarted was hooked but never fired', () => {
    const result = computeVerdict(
      [],
      meta({ hookedNames: ['onScoreLoadingStarted', 'onScoreLoaded'] }),
    );

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain('never fired in the log');
  });

  it('roster-observed: shape-based classification finds a roster on a non-/part/i name (reviewer R2/C2 fix)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlayInstrumentsChanged', [0, 1], 6),
      call('onPlayInstrumentsChanged', [1, 0.8], 6),
      call('onPlayInstrumentsChanged', [2, 0.5], 6),
      call('onPlayInstrumentsChanged', [3, 1], 6),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('roster-observed');
    expect(result.reason).toContain('onPlayInstrumentsChanged');
    expect(result.reason).toContain('4 distinct part indices');
    expect(result.reason).toContain('0, 1, 2, 3');
  });

  it('partial-part-state: a single-part roster is not a definitive negative (reviewer R1/C1 fix)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPartAudioStateChanged', [0, 0.75, 0, 0], 6),
      call('onPartAudioStateChanged', [0, 0.75, 0, 0], 6),
      call('onPartAudioStateChanged', [0, 0.75, 0, 0], 6),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('partial-part-state');
    expect(result.reason).not.toContain('definitive negative');
  });

  it('partial-part-state: a roster-shaped array argument is ambiguous, not a negative (reviewer N1 fix)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call(
        'onPartAudioStateChanged',
        [[{ part: 0 }, { part: 1 }, { part: 2 }]],
        6,
      ),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('partial-part-state');
    expect(result.reason).not.toContain('definitive negative');
  });

  it('partial-part-state: coverage of the start is proven but the window is still open, even with ≥2 distinct indices (reviewer R4 fix)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPartAudioStateChanged', [0, 0.5], 6),
      call('onPartAudioStateChanged', [1, 0.5], 6),
    ];

    const result = computeVerdict(
      log,
      meta({ hookedNames: ['onScoreLoadingStarted', 'onScoreLoaded'] }),
    );

    expect(result.case).toBe('partial-part-state');
    expect(result.reason).toContain("window can't be closed");
  });

  it('post-load-activity-only: two fader touches long after onScoreLoaded manufacture nothing (reviewer R5/F1 fix — the load-bearing case)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 3),
      call('onScoreLoaded', [], 4),
      call('onPartAudioStateChanged', [0, 0.5], 30_000),
      call('onPartAudioStateChanged', [2, 0.9], 30_050),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('post-load-activity-only');
    expect(result.reason).not.toContain('3.4 can restore');
    expect(result.reason).toContain('30000');
  });

  it('post-load-activity-only: an emission exactly at the grace boundary still counts as in-window', () => {
    // Literal 2000, not the imported LOAD_WINDOW_GRACE_MS (reviewer M9) — a test that derives its
    // expectation from the constant it's meant to pin moves with the constant and catches nothing.
    const boundary = 4 + 2000;
    const log = [
      call('onScoreLoadingStarted', [], 3),
      call('onScoreLoaded', [], 4),
      call('onPartAudioStateChanged', [0, 0.5], boundary),
      call('onPartAudioStateChanged', [1, 0.5], boundary),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('roster-observed');
  });

  it('post-load-activity-only: an emission 0.1ms past the grace boundary falls outside the window (reviewer M9)', () => {
    const justPastBoundary = 4 + 2000 + 0.1;
    const log = [
      call('onScoreLoadingStarted', [], 3),
      call('onScoreLoaded', [], 4),
      call('onPartAudioStateChanged', [0, 0.5], justPastBoundary),
      call('onPartAudioStateChanged', [1, 0.5], justPastBoundary),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('post-load-activity-only');
  });

  it('no-emissions-negative: both markers fired and nothing part-shaped anywhere — the only definitive negative', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('no-emissions-negative');
    expect(result.reason).toContain('definitive negative');
  });

  it('race-lost: start proven, onScoreLoaded hooked but has not fired yet — silence is not yet definitive', () => {
    const log = [call('onScoreLoadingStarted', [], 5)];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain('may still be in progress');
  });

  it('race-lost: start proven, onScoreLoaded has no own member at all — the window can never close', () => {
    const log = [call('onScoreLoadingStarted', [], 5)];

    const result = computeVerdict(
      log,
      meta({ hookedNames: ['onScoreLoadingStarted'] }),
    );

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain('can never be closed by this marker');
  });

  it('booleans and strings never count as part indices (reviewer M1, fixed by shape rather than by an extra rule)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlayablePartsChanged', [true], 6),
      call('onPlayablePartsChanged', [false], 6),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    // Neither a roster nor even partial evidence: `true`/`false` fail the small-non-negative-integer
    // test outright, so this must fall to the definitive negative, not a false partial or positive.
    expect(result.case).toBe('no-emissions-negative');
  });

  it('no-emissions-negative: a fractional first argument is never a part index (reviewer M11 — Number.isInteger is load-bearing, not just carried by arity/typeof)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onGeneralAudioStateChanged', [0.8, 0], 6),
      call('onGeneralAudioStateChanged', [1.2, 1], 7),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    // Without the integer check, 0.8/1.2 would each pass isSmallNonNegativeInteger and pair with a
    // unit-float second argument (0, 1), manufacturing a two-index roster that was never observed.
    expect(result.case).toBe('no-emissions-negative');
  });

  it('roster-observed requires the second argument to be a unit float, not merely present (reviewer M10 — isUnitFloat is the roster/partial discriminator ruling 3 turns on)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlaybackPositionChanged', [0, 42], 6),
      call('onPlaybackPositionChanged', [1, 99], 7),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    // Without isUnitFloat, any (small int, defined) pair would satisfy the roster shape and this would
    // manufacture `roster-observed` from two position updates that carry no volume information at all.
    expect(result.case).toBe('partial-part-state');
    expect(result.reason).not.toContain('2 distinct part indices');
  });

  it('no-emissions-negative: a value outside 0..1 is not part-shaped and does not manufacture a roster', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlaybackPositionChanged', [42, 105.845], 6),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    // args[1] (105.845) is a position in seconds, not a 0..1 volume — but args[0] being a small
    // integer paired with *any* second argument is exactly the near-miss shape N1/ambiguous exists
    // to catch, so this must not be silently discarded as `no-emissions-negative`.
    expect(result.case).toBe('partial-part-state');
  });

  it('roster-observed names the callback and licenses confirmation, never asserts per-part semantics outright (reviewer R12)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onGeneralAudioStateChanged', [0, 0, 0], 6),
      call('onGeneralAudioStateChanged', [1, 0, 0], 7),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('roster-observed');
    expect(result.reason).toContain('onGeneralAudioStateChanged');
    expect(result.reason).toContain('confirm');
    expect(result.reason).not.toContain('3.4 can restore from it exactly');
  });

  it('no-emissions-negative is disqualified by a hookFailures entry (reviewer R11 — silence on a channel we never hooked is not evidence)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(
      log,
      meta({
        hookFailures: [
          {
            name: 'onPartAudioStateChanged',
            message: 'Cannot assign to read only property',
          },
        ],
      }),
    );

    expect(result.case).toBe('hook-integrity-lost');
    expect(result.reason).toContain('onPartAudioStateChanged');
    expect(result.reason).toContain('Inconclusive');
  });

  it('an emission before the hook installed is not in-window (reviewer M8 — the lower bound was documented, not enforced)', () => {
    const log = [
      call('onPlayInstrumentsChanged', [0, 0.5], 1),
      call('onPlayInstrumentsChanged', [1, 0.5], 2),
      call('onScoreLoadingStarted', [], 5),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta({ hookInstalledAtMs: 3 }));

    // Both emissions predate hookInstalledAtMs=3 — without the lower bound they satisfy the upper
    // bound alone (t <= windowEndMs) and manufacture `roster-observed` for a roster the hook could not
    // possibly have witnessed. With the bound enforced they fall outside the window instead.
    expect(result.case).toBe('post-load-activity-only');
    expect(result.reason).not.toContain('roster-observed');
  });

  it('race-lost carries the part-shaped evidence it saw before losing coverage of the start (reviewer M12)', () => {
    const log = [
      call('onPlayInstrumentsChanged', [0, 0.5], 1),
      call('onPlayInstrumentsChanged', [1, 0.5], 2),
      call('onPlayInstrumentsChanged', [2, 0.5], 3),
      call('onPlayInstrumentsChanged', [3, 0.5], 4),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(
      log,
      meta({ hookedNames: ['onPlayInstrumentsChanged', 'onScoreLoaded'] }),
    );

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain('onPlayInstrumentsChanged');
    expect(result.reason).toContain('dump().partShapedEvidence');
  });

  it('hook-integrity-lost carries the part-shaped evidence it saw (reviewer M12)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlayInstrumentsChanged', [0, 0.5], 6),
      call('onPlayInstrumentsChanged', [1, 0.5], 6),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(
      log,
      meta({ compromisedNames: ['onPartAudioStateChanged'] }),
    );

    expect(result.case).toBe('hook-integrity-lost');
    expect(result.reason).toContain('onPlayInstrumentsChanged');
    expect(result.reason).toContain('dump().partShapedEvidence');
  });

  it('no-emissions-negative still obtains, with a named gap, when a callback was only hooked after the load itself started (round 5, R18 — the negative carries the gap instead of being blocked by it)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(
      log,
      meta({
        hookedNames: [
          'onScoreLoadingStarted',
          'onScoreLoaded',
          'onPartAudioStateChanged',
        ],
        // onPartAudioStateChanged appeared on the module after onScoreLoadingStarted actually fired
        // (t=5) and was only caught on a later poll (hooked at t=6) — this used to fold into
        // hook-integrity-lost (round 4); ruling R18 says it must not, since the negative can still be
        // reported, just with this gap named rather than adjudicated.
        hookedAtMs: {
          onScoreLoadingStarted: 3,
          onScoreLoaded: 3,
          onPartAudioStateChanged: 6,
        },
      }),
    );

    expect(result.case).toBe('no-emissions-negative');
    // Round 6, R19: a gap is present, so the verdict must not adjudicate it — no unconditional "stop
    // pursuing this route". It states the gap and stops there.
    expect(result.reason).not.toContain('stop pursuing this route');
    expect(result.reason).toContain('judge the gap(s) below before stopping');
    expect(result.reason).toContain('onPartAudioStateChanged');
    expect(result.reason).toContain('hooked at t=6.0ms');
    expect(result.reason).toContain('+1.0ms');
  });

  it('no-emissions-negative carries no gap table when every late-hooked channel was hooked before the load actually started (round 5, R18 — the S7 shape: hookInstalledAtMs precedes onScoreLoadingStarted firing)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 504),
      call('onScoreLoaded', [], 600),
    ];

    const result = computeVerdict(
      log,
      meta({
        hookInstalledAtMs: 2,
        hookedNames: ['onScoreLoadingStarted', 'onScoreLoaded', 'onIrrelevant'],
        // onIrrelevant was hooked at t=2, long before onScoreLoadingStarted actually fired at t=504 —
        // relative to windowStartMs (2) it looks "late" by nothing, and relative to the load's own
        // start (504) it isn't late at all: this channel was listening for the entire load.
        hookedAtMs: {
          onScoreLoadingStarted: 2,
          onScoreLoaded: 2,
          onIrrelevant: 2,
        },
      }),
    );

    expect(result.case).toBe('no-emissions-negative');
    expect(result.reason).not.toContain('Gap(s)');
    // Round 6, R19: no gap means the negative is definitive and the stop clause is unconditional here.
    expect(result.reason).toContain(
      'A definitive negative on every channel covered for the whole load; stop pursuing this route.',
    );
  });

  it('no-emissions-negative carries a gap table when onScoreLoaded itself trickles in a poll after onScoreLoadingStarted (round 5, R18 — the S8 shape: an ordinary Emscripten trickle, not an integrity failure)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 0),
      call('onScoreLoaded', [], 2003),
    ];

    const result = computeVerdict(
      log,
      meta({
        hookInstalledAtMs: 0,
        hookedNames: ['onScoreLoadingStarted', 'onScoreLoaded'],
        hookedAtMs: { onScoreLoadingStarted: 0, onScoreLoaded: 3 },
      }),
    );

    expect(result.case).toBe('no-emissions-negative');
    expect(result.reason).toContain('Gap(s)');
    expect(result.reason).toContain('onScoreLoaded');
    expect(result.reason).toContain('hooked at t=3.0ms');
    expect(result.reason).toContain('+3.0ms');
    // Round 6, N16: pin what the gap number *means*, not just its digits.
    expect(result.reason).toContain(
      'so an early emission on that channel cannot be ruled out',
    );
    // Round 6, R19: a gap is present, so no unconditional stop instruction.
    expect(result.reason).not.toContain('stop pursuing this route');
  });

  it('the coverage boundary is inclusive: a channel hooked in the same instant the load started is fully covered, not gapped (round 6, N15 — ruling R18 in one character, > not >=)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 500),
      call('onScoreLoaded', [], 700),
    ];

    const result = computeVerdict(
      log,
      meta({
        hookedNames: [
          'onScoreLoadingStarted',
          'onScoreLoaded',
          'onPartAudioStateChanged',
        ],
        // Hooked at exactly t=500, the same instant onScoreLoadingStarted actually fired.
        hookedAtMs: {
          onScoreLoadingStarted: 500,
          onScoreLoaded: 500,
          onPartAudioStateChanged: 500,
        },
      }),
    );

    expect(result.case).toBe('no-emissions-negative');
    expect(result.reason).not.toContain('Gap(s)');
    expect(result.reason).toContain(
      'A definitive negative on every channel covered for the whole load; stop pursuing this route.',
    );
  });

  it('the coverage boundary is inclusive on the other side: a channel hooked one instant after the load started is a gap (round 6, N15 — the same boundary, from strictly-after)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 500),
      call('onScoreLoaded', [], 700),
    ];

    const result = computeVerdict(
      log,
      meta({
        hookedNames: [
          'onScoreLoadingStarted',
          'onScoreLoaded',
          'onPartAudioStateChanged',
        ],
        hookedAtMs: {
          onScoreLoadingStarted: 500,
          onScoreLoaded: 500,
          // One instant after the load's own start.
          onPartAudioStateChanged: 500.001,
        },
      }),
    );

    expect(result.case).toBe('no-emissions-negative');
    expect(result.reason).toContain('Gap(s)');
    expect(result.reason).toContain('onPartAudioStateChanged');
    expect(result.reason).not.toContain('stop pursuing this route');
  });

  it('no-emissions-negative still obtains when every hooked name shares windowStartMs (round 4 — the common case is not disturbed by the late-hook check)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(
      log,
      meta({
        hookedNames: [
          'onScoreLoadingStarted',
          'onScoreLoaded',
          'onPartAudioStateChanged',
        ],
        hookedAtMs: {
          onScoreLoadingStarted: 3,
          onScoreLoaded: 3,
          onPartAudioStateChanged: 3,
        },
      }),
    );

    expect(result.case).toBe('no-emissions-negative');
  });

  it('race-lost: nothing hooked at all gives its own next action, not a generic timing prescription (reviewer R14)', () => {
    const result = computeVerdict([], meta({ hookedNames: [] }));

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain(
      'this recorder already re-enumerates and hooks on every poll',
    );
    expect(result.reason).not.toContain('needs an earlier hook');
  });

  it('race-lost: onScoreLoadingStarted has no own member at all is a module-shape problem, not a timing one (reviewer R14)', () => {
    const result = computeVerdict(
      [call('onScoreLoaded', [], 8)],
      meta({ hookedNames: ['onScoreLoaded'] }),
    );

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain('module-shape problem, not a timing one');
    expect(result.reason).not.toContain('needs an earlier hook');
  });

  it('race-lost: hooked but never fired points at a larger budget, not "earlier" (reviewer R14)', () => {
    const result = computeVerdict(
      [],
      meta({ hookedNames: ['onScoreLoadingStarted', 'onScoreLoaded'] }),
    );

    expect(result.case).toBe('race-lost');
    expect(result.reason).toContain('never fired in the log');
    expect(result.reason).toContain('larger poll budget may help');
    expect(result.reason).not.toContain('needs an earlier hook');
  });

  it('roster-observed requires the second argument to be non-negative, not merely a unit float in magnitude (reviewer M14 — the lower half of isUnitFloat was unpinned)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlaybackPositionChanged', [0, -1], 6),
      call('onPlaybackPositionChanged', [1, -1], 7),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    // With the >= 0 check intact, a small-int-index paired with a negative second argument is
    // `ambiguous` (index-shaped first arg, non-unit-float second) rather than part-shaped, so this
    // must land as `partial-part-state`, never a roster. Without the >= 0 half of isUnitFloat, -1
    // would instead pass as a "unit float" and manufacture a two-index `roster-observed`.
    expect(result.case).toBe('partial-part-state');
    expect(result.reason).not.toContain('2 distinct part indices');
  });

  it('a negative first argument is never a part index, even though it is an integer (reviewer M13 — the lower half of isSmallNonNegativeInteger was unpinned)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onSomething', [-1, 0.5], 6),
      call('onSomething', [0, 0.5], 7),
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    // Without the >= 0 half of isSmallNonNegativeInteger, -1 passes as a part index and pairs with
    // index 0 to manufacture a two-index roster that was never observed.
    expect(result.case).toBe('partial-part-state');
    expect(result.reason).not.toContain('2 distinct part indices');
  });

  it('an emission exactly at windowStartMs is in-window, one before it is not (reviewer N7 — the lower boundary was pinned on only one side)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPlayInstrumentsChanged', [0, 0.5], 2.9), // before windowStartMs=3 — out of window
      call('onPlayInstrumentsChanged', [1, 0.5], 3), // exactly windowStartMs=3 — in window
      call('onPlayInstrumentsChanged', [2, 0.5], 3), // exactly windowStartMs=3 — in window
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta({ hookInstalledAtMs: 3 }));

    expect(result.case).toBe('roster-observed');
    expect(result.reason).toContain('2 distinct part indices');
    expect(result.reason).toContain('1, 2');
  });

  it('partial-part-state names further out-of-window part-shaped evidence even when in-window evidence is only ambiguous (reviewer N8 — the E11 pointer had no test)', () => {
    const log = [
      call('onScoreLoadingStarted', [], 5),
      call('onPartAudioStateChanged', [[{ part: 0 }]], 6), // in-window, ambiguous
      call('onPartAudioStateChanged', [0, 0.5], 30_000), // out of window, part-shaped
      call('onScoreLoaded', [], 8),
    ];

    const result = computeVerdict(log, meta());

    expect(result.case).toBe('partial-part-state');
    expect(result.reason).toContain(
      'further part-shaped emission(s) fell outside the window',
    );
    expect(result.reason).toContain('dump().partShapedEvidence');
  });
});

describe('hookAllOnCallbacks', () => {
  it("forwards to UG's own callback and records (name, args, t)", () => {
    const original = vi.fn(() => 'original-return');
    const module: WasmModule = { onFoo: original };
    const recorded: Array<[string, readonly unknown[]]> = [];

    const result = hookAllOnCallbacks(
      module,
      (name, args) => recorded.push([name, args]),
      fakeLogger(),
    );

    expect(result.hookedNames).toEqual(['onFoo']);
    const returnValue = (module.onFoo as (...args: unknown[]) => unknown)(1, 2);
    expect(returnValue).toBe('original-return');
    expect(original).toHaveBeenCalledWith(1, 2);
    expect(recorded).toEqual([['onFoo', [1, 2]]]);
  });

  it("isolates a throwing onCall so UG's own callback still runs", () => {
    const original = vi.fn();
    const module: WasmModule = { onFoo: original };
    const logger = fakeLogger();

    hookAllOnCallbacks(
      module,
      () => {
        throw new Error('boom');
      },
      logger,
    );
    (module.onFoo as (...args: unknown[]) => unknown)();

    expect(original).toHaveBeenCalled();
    expect(logger.warnings.length).toBe(1);
  });

  it('never adds a property that was not already present, and skips non-function on* members', () => {
    const module: WasmModule = { onA: () => {}, notACallback: 'x', onB: 42 };
    const before = Object.keys(module).sort();

    const result = hookAllOnCallbacks(module, () => {}, fakeLogger());

    expect(result.hookedNames).toEqual(['onA']);
    expect(Object.keys(module).sort()).toEqual(before);
    expect(module.onB).toBe(42);
  });

  it('restores by identity on unsubscribeAll, and skips a name someone else re-hooked since (reviewer 3B precedent)', () => {
    const original = () => 'orig';
    const module: WasmModule = { onFoo: original };

    const result = hookAllOnCallbacks(module, () => {}, fakeLogger());
    const replacement = () => 'replacement';
    module.onFoo = replacement;
    result.unsubscribeAll();

    expect(module.onFoo).toBe(replacement);
  });

  it('M3: hooks a non-enumerable own on* member — Object.keys would have missed it', () => {
    const original = vi.fn();
    const module: WasmModule = {};
    Object.defineProperty(module, 'onHidden', {
      value: original,
      enumerable: false,
      writable: true,
      configurable: true,
    });
    expect(Object.keys(module)).toEqual([]); // sanity: confirms the non-enumerable setup

    const result = hookAllOnCallbacks(module, () => {}, fakeLogger());

    expect(result.hookedNames).toEqual(['onHidden']);
  });

  it("M2: never invokes an accessor-defined on* member's getter or setter", () => {
    const getter = vi.fn(() => () => {});
    const setter = vi.fn();
    const module: WasmModule = {};
    Object.defineProperty(module, 'onAccessor', {
      get: getter,
      set: setter,
      enumerable: true,
      configurable: true,
    });

    const result = hookAllOnCallbacks(module, () => {}, fakeLogger());

    expect(result.hookedNames).toEqual([]);
    expect(getter).not.toHaveBeenCalled();
    expect(setter).not.toHaveBeenCalled();
  });

  it('R7: a non-writable own on* member is skipped and reported, without aborting the other hooks', () => {
    const goodOriginal = vi.fn();
    const module: WasmModule = {};
    Object.defineProperty(module, 'onLocked', {
      value: () => {},
      writable: false,
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(module, 'onGood', {
      value: goodOriginal,
      writable: true,
      enumerable: true,
      configurable: true,
    });

    const result = hookAllOnCallbacks(module, () => {}, fakeLogger());

    expect(result.hookedNames).toEqual(['onGood']);
    expect(result.hookFailures).toHaveLength(1);
    expect(result.hookFailures[0]?.name).toBe('onLocked');
    expect(typeof module.onLocked).toBe('function'); // untouched, not replaced with undefined
  });

  it('R6: checkIntegrity reports a name whose wrapper was replaced after install, and nothing else', () => {
    const module: WasmModule = { onFoo: () => {}, onBar: () => {} };

    const result = hookAllOnCallbacks(module, () => {}, fakeLogger());
    expect(result.checkIntegrity()).toEqual([]);

    module.onFoo = () => 'replaced';
    expect(result.checkIntegrity()).toEqual(['onFoo']);
  });

  it('M15: never hooks a function-valued member that does not start with "on", even though it is otherwise hookable', () => {
    const original = vi.fn();
    const setPartVolume = vi.fn();
    const module: WasmModule = { onFoo: original, setPartVolume };
    const recorded: Array<[string, readonly unknown[]]> = [];

    const result = hookAllOnCallbacks(
      module,
      (name, args) => recorded.push([name, args]),
      fakeLogger(),
    );
    (module.setPartVolume as (...args: unknown[]) => unknown)(2, 0.5);

    expect(result.hookedNames).toEqual(['onFoo']);
    // Without the startsWith('on') filter, this call would be recorded and classified as a part-shaped
    // roster emission — a setter *call* mistaken for emitted evidence of a roster.
    expect(recorded).toEqual([]);
    expect(module.setPartVolume).toBe(setPartVolume);
  });

  it("round 4: alreadyAttempted skips a name so a second pass over the same module doesn't re-wrap it", () => {
    const original = vi.fn();
    const late = vi.fn();
    const module: WasmModule = { onFoo: original };
    const recorded: Array<[string, readonly unknown[]]> = [];

    const firstPass = hookAllOnCallbacks(
      module,
      (name, args) => recorded.push([name, args]),
      fakeLogger(),
    );
    // A member appearing between polls — the continuous-hooking scenario round 4 exists for.
    module.onBar = late;

    const secondPass = hookAllOnCallbacks(
      module,
      (name, args) => recorded.push([name, args]),
      fakeLogger(),
      new Set(firstPass.hookedNames),
    );

    expect(firstPass.hookedNames).toEqual(['onFoo']);
    expect(secondPass.hookedNames).toEqual(['onBar']);
    // onFoo wasn't touched by the second pass — still wrapped exactly once, not double-wrapped.
    (module.onFoo as (...args: unknown[]) => unknown)(1);
    expect(recorded).toEqual([['onFoo', [1]]]);
  });
});

/**
 * Round 5, reviewer R17: seven mutations of `startLoadRecorder` itself — the polling loop, not
 * `computeVerdict` — survived the committed suite in round 4, because the loop's own self-test lived
 * only in a scratch harness that was deleted after use. `document`, `clock` and `maxPolls` are injected
 * precisely so this loop can be driven deterministically; this describe block is that harness, ported.
 *
 * `createManualClock` never lets more than one poll be pending at once (`startLoadRecorder` only ever
 * schedules its *next* poll from inside the current one), so `runNext`/`runToIdle` can safely assume a
 * single-slot queue instead of a full scheduler.
 */
function createManualClock(): LoadRecorderClock & {
  readonly runNext: () => boolean;
  readonly runPolls: (n: number) => void;
  readonly runToIdle: (cap?: number) => void;
} {
  let now = 0;
  let pending: { readonly time: number; readonly fn: () => void } | undefined;

  const runNext = (): boolean => {
    const job = pending;
    if (job === undefined) {
      return false;
    }
    pending = undefined;
    now = job.time;
    job.fn();
    return true;
  };

  return {
    now: () => now,
    schedule: (fn, delayMs) => {
      pending = { time: now + delayMs, fn };
    },
    runNext,
    runPolls: (n) => {
      for (let i = 0; i < n; i += 1) {
        if (!runNext()) {
          break;
        }
      }
    },
    runToIdle: (cap = 5000) => {
      let iterations = 0;
      while (runNext()) {
        iterations += 1;
        if (iterations > cap) {
          throw new Error(
            `clock did not go idle within ${cap} scheduled polls — a runaway poll loop`,
          );
        }
      }
    },
  };
}

/** A Preact vnode tree of the minimal shape `find-xtz-api.ts` walks: host.__k -> vnode.__c.xtzApi. */
function preactRoot(xtzApi: object): unknown {
  return { __k: { __c: { xtzApi } } };
}

/** A fake `Document` exposing only the one method `findXtzApi` calls. */
function fakeDocument(getRoots: () => readonly unknown[]): Document {
  return {
    querySelectorAll: () => getRoots(),
  } as unknown as Document;
}

interface Harness {
  readonly module: WasmModule;
  readonly document: Document;
  readonly clock: ReturnType<typeof createManualClock>;
  readonly logger: Logger & { warnings: unknown[][] };
}

/**
 * A module that doesn't exist on the page until `moduleAppearsAtScan`-th call to `querySelectorAll`
 * (i.e. the `moduleAppearsAtScan`-th poll that's still searching) — forcing the module-discovery race
 * to actually happen, rather than hoping a real page reproduces it.
 */
function buildHarness(
  options: { readonly moduleAppearsAtScan?: number } = {},
): Harness {
  const moduleAppearsAtScan = options.moduleAppearsAtScan ?? 1;
  const module: WasmModule = {};
  const xtzApi = { _xtzMainWasmModule: module };
  const host = preactRoot(xtzApi);
  let scans = 0;
  const document = fakeDocument(() => {
    scans += 1;
    return scans >= moduleAppearsAtScan ? [host] : [];
  });
  return { module, document, clock: createManualClock(), logger: fakeLogger() };
}

function fire(module: WasmModule, name: string, ...args: unknown[]): void {
  (module[name] as (...a: unknown[]) => unknown)(...args);
}

describe('startLoadRecorder', () => {
  it('P1: keeps polling and hooking after something has already been hooked — a member that appears later is still caught', () => {
    const { module, document, clock, logger } = buildHarness();
    module.onScoreLoadingStarted = () => {};

    const recorder = startLoadRecorder({ document, clock, logger });
    // A member Emscripten attaches after the first poll — the scenario round 4 exists for.
    module.onLate = () => {};
    clock.runPolls(5);

    const dump = recorder.dump();
    expect(dump.pollsAttempted).toBeGreaterThan(1);
    expect(dump.hookedNames).toContain('onLate');
  });

  it('P2: records hookedAtMs per callback, not one global instant for the whole recorder', () => {
    const { module, document, clock, logger } = buildHarness();
    module.onScoreLoadingStarted = () => {};

    const recorder = startLoadRecorder({ document, clock, logger });
    const firstHookedAt = recorder.dump().hookedAtMs.onScoreLoadingStarted;
    module.onLate = () => {};
    clock.runPolls(3);

    const dump = recorder.dump();
    expect(dump.hookedAtMs.onLate).toBeDefined();
    expect(dump.hookedAtMs.onLate).not.toBe(firstHookedAt);
    expect(dump.hookedAtMs.onScoreLoadingStarted).toBe(firstHookedAt);
  });

  it('P3: stops polling once the load window closes, not before and not forever', () => {
    const { module, document, clock, logger } = buildHarness();
    module.onScoreLoadingStarted = () => {};
    module.onScoreLoaded = () => {};

    const recorder = startLoadRecorder({
      document,
      clock,
      logger,
      maxPolls: 1000,
    });
    fire(module, 'onScoreLoadingStarted');
    fire(module, 'onScoreLoaded');
    clock.runToIdle();

    // Correct code stops well short of the 1000-poll budget once the window (2000ms grace) closes;
    // the mutation this pins ("never stop on window close") instead runs every poll of the budget.
    expect(recorder.dump().pollsAttempted).toBeLessThan(500);
    expect(clock.runNext()).toBe(false);
  });

  it('P4: stops at the poll budget even when the window never closes — the runaway safety valve', () => {
    const { module, document, clock, logger } = buildHarness();
    module.onScoreLoadingStarted = () => {};
    fire(module, 'onScoreLoadingStarted');
    // onScoreLoaded never fires — the window stays open forever, so only the budget can stop this.

    const recorder = startLoadRecorder({
      document,
      clock,
      logger,
      maxPolls: 10,
    });
    clock.runToIdle();

    expect(recorder.dump().pollsAttempted).toBe(10);
    expect(clock.runNext()).toBe(false);
  });

  it('P6: a name that fails to hook is not retried, and its failure is not duplicated, on every subsequent poll', () => {
    const { module, document, clock, logger } = buildHarness();
    Object.defineProperty(module, 'onLocked', {
      value: () => {},
      writable: false,
      enumerable: true,
      configurable: true,
    });

    const recorder = startLoadRecorder({ document, clock, logger });
    clock.runPolls(10);

    const dump = recorder.dump();
    expect(dump.hookFailures).toHaveLength(1);
    expect(dump.hookFailures[0]?.name).toBe('onLocked');
  });

  it('P7: compromisedNames accumulates across every poll that ever hooked something, not just the most recent one', () => {
    const { module, document, clock, logger } = buildHarness();
    module.onFoo = () => {};
    module.onBar = () => {};

    const recorder = startLoadRecorder({ document, clock, logger });
    const replacement = () => 'replaced';
    module.onFoo = replacement;
    // A second, unrelated member hooked on a later poll — so the hookResult holding onFoo's
    // checkIntegrity is no longer the most recent one in the recorder's internal list.
    module.onBaz = () => {};
    clock.runPolls(3);

    const dump = recorder.dump();
    expect(dump.compromisedNames).toContain('onFoo');
    expect(dump.verdict.case).toBe('hook-integrity-lost');
  });

  it('G2/R16: a module found with no hookable on* member reports race-lost, not module-never-found', () => {
    const { document, clock, logger } = buildHarness();
    // No on* properties ever added to the module.

    const recorder = startLoadRecorder({
      document,
      clock,
      logger,
      maxPolls: 5,
    });
    clock.runToIdle();

    const verdict = recorder.verdict();
    expect(verdict.case).toBe('race-lost');
    expect(verdict.reason).not.toContain('has not appeared');
  });

  it('B3: a member attached after the load window has closed is never hooked — polling really has stopped', () => {
    const { module, document, clock, logger } = buildHarness();
    module.onScoreLoadingStarted = () => {};
    module.onScoreLoaded = () => {};

    const recorder = startLoadRecorder({ document, clock, logger });
    fire(module, 'onScoreLoadingStarted');
    fire(module, 'onScoreLoaded');
    clock.runToIdle();
    expect(clock.runNext()).toBe(false); // sanity: polling has genuinely stopped

    module.onAfterClose = () => {};
    expect(clock.runNext()).toBe(false); // nothing scheduled to ever pick it up
    expect(recorder.dump().hookedNames).not.toContain('onAfterClose');
  });

  it('S1: repeated polls of an unchanged module never re-wrap an already-hooked name', () => {
    const { module, document, clock, logger } = buildHarness();
    const recorded: unknown[] = [];
    module.onFoo = () => recorded.push('called');

    const recorder = startLoadRecorder({ document, clock, logger });
    const wrapperAfterFirstPoll = module.onFoo;
    clock.runPolls(20);

    expect(module.onFoo).toBe(wrapperAfterFirstPoll);
    fire(module, 'onFoo');
    expect(recorded).toEqual(['called']);
    expect(recorder.dump().log.filter((c) => c.name === 'onFoo')).toHaveLength(
      1,
    );
  });

  it('N11: polling widens once the module is found, so the whole load window takes well under a hundred polls, not thousands', () => {
    const { module, document, clock, logger } = buildHarness();
    module.onScoreLoadingStarted = () => {};
    module.onScoreLoaded = () => {};

    const recorder = startLoadRecorder({
      document,
      clock,
      logger,
      maxPolls: 10_000,
    });
    fire(module, 'onScoreLoadingStarted');
    fire(module, 'onScoreLoaded');
    clock.runToIdle();

    // At POLL_INTERVAL_MS=1 throughout (no widening), the ~2000ms grace window alone would take on
    // the order of LOAD_WINDOW_GRACE_MS polls; widening after discovery keeps the real count far below.
    expect(recorder.dump().pollsAttempted).toBeLessThan(
      LOAD_WINDOW_GRACE_MS / 5,
    );
  });
});
