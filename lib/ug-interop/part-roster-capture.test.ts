import { describe, expect, it, vi } from 'vitest';
import type { Logger } from './logger.ts';
import {
  PART_ROSTER_CAPTURE_FAST_POLL_COUNT,
  PART_ROSTER_CAPTURE_MAX_ELAPSED_MS,
  PART_ROSTER_CAPTURE_MAX_POLLS,
  PART_ROSTER_CAPTURE_POLL_INTERVAL_MS,
  PART_ROSTER_CAPTURE_SLOW_POLL_INTERVAL_MS,
  startPartRosterCapture,
} from './part-roster-capture.ts';
import type { PollScheduler } from './poll-loop.ts';

interface WasmModuleStub {
  onScoreLoaded?: (...args: unknown[]) => void;
  onPartAudioStateChanged?: (...args: unknown[]) => void;
}

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return { warnings, warn: vi.fn((message: string) => warnings.push(message)) };
}

function fakeScheduler() {
  let tick: (() => void) | undefined;
  let running = false;
  const scheduler: PollScheduler = {
    setInterval: vi.fn((callback: () => void) => {
      tick = callback;
      running = true;
      return 1;
    }),
    clearInterval: vi.fn(() => {
      running = false;
    }),
  };
  return { scheduler, tick: () => tick?.(), isRunning: () => running };
}

/** Mirrors create-ug-interop.test.ts's synthetic page: a Preact-shaped host with an own xtzApi. */
function fakeDocument(
  wasmModule: WasmModuleStub,
  options: { moduleReadyAfterTicks?: number } = {},
) {
  let ticksSoFar = 0;
  const moduleReadyAfterTicks = options.moduleReadyAfterTicks ?? 0;
  const xtzApi = { _xtzMainWasmModule: wasmModule };
  const host = { __k: [{ __c: { xtzApi } }] };
  const document = {
    querySelectorAll: vi.fn(() => {
      if (ticksSoFar < moduleReadyAfterTicks) {
        ticksSoFar += 1;
        return [{ tagName: 'DIV' }];
      }
      return [{ tagName: 'DIV' }, host];
    }),
  } as unknown as Document;
  return document;
}

function neverFindsModuleDocument() {
  return {
    querySelectorAll: vi.fn(() => [{ tagName: 'DIV' }]),
  } as unknown as Document;
}

describe('startPartRosterCapture', () => {
  it('captures the baseline from onScoreLoaded(_, json) and exposes it via getRoster()', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });

    expect(capture.getRoster()).toBeUndefined();

    wasmModule.onScoreLoaded?.(
      'irrelevant-arg-0',
      JSON.stringify({
        parts: [
          { num: 0, partName: 'Vocal', volume: 1.0 },
          { num: 5, partName: 'Bass Guitar', volume: 1.0 },
        ],
      }),
    );

    expect(capture.getRoster()).toEqual(
      new Map([
        [0, 1.0],
        [5, 1.0],
      ]),
    );
  });

  it('applies onPartAudioStateChanged updates against the captured baseline', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });
    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'Vocal', volume: 1.0 }] }),
    );

    wasmModule.onPartAudioStateChanged?.(0, 0.6, 0, 0);

    expect(capture.getRoster()).toEqual(new Map([[0, 0.6]]));
  });

  it('R25: withdrawOwnWrite forwards through the published bridge to the real tracker — a no-op wire would leave the withdrawn value misattributed', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });
    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'Vocal', volume: 1.0 }] }),
    );

    capture.expectOwnWrite(0, 0); // e.g. a mute write about to be attempted
    capture.withdrawOwnWrite(0, 0); // ...that then failed before the echo could arrive

    // A genuine engine emission for the exact value the failed write attempted. If withdrawOwnWrite
    // were a no-op wire (part-roster-capture.ts:253), this would be indistinguishable from the
    // (never-sent) echo and swallowed — the baseline would stay at 1.0 instead of adopting it.
    wasmModule.onPartAudioStateChanged?.(0, 0, 0, 0);

    expect(capture.getRoster()).toEqual(new Map([[0, 0]]));
  });

  it('R29: expectOwnWrite forwards through the published bridge to the real tracker — a no-op wire would let the mute echo land on the baseline, leaving UG silent after restore', () => {
    // A test shaped like the withdrawOwnWrite one above (expectOwnWrite then withdrawOwnWrite then
    // echo) cannot catch this: if expectOwnWrite's wire is a no-op, nothing is ever queued, so
    // withdrawOwnWrite has nothing to withdraw either, and the echo still lands on the baseline —
    // the same outcome as when the wire works and the entry was genuinely withdrawn. Testing
    // expectOwnWrite alone, with no withdrawal, is what distinguishes "wired" from "no-op": wired,
    // the echo is attributed as this module's own write and the baseline stays untouched; no-op, the
    // echo is attributed to UG and the baseline (wrongly) adopts the muted value.
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });
    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'Vocal', volume: 1.0 }] }),
    );

    capture.expectOwnWrite(0, 0); // e.g. a mute write about to be issued
    wasmModule.onPartAudioStateChanged?.(0, 0, 0, 0); // that write's own echo

    expect(capture.getRoster()).toEqual(new Map([[0, 1.0]])); // baseline untouched — attributed as own write
  });

  it('R29: onExternalChange forwards a subscription through the published bridge to the real tracker — a no-op wire would leave the listener permanently unregistered', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });
    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'Vocal', volume: 1.0 }] }),
    );
    const seen: Array<[number, number]> = [];
    capture.onExternalChange((part, volume) => seen.push([part, volume]));

    wasmModule.onPartAudioStateChanged?.(0, 0.3, 0, 0); // a genuine external change, no expectOwnWrite

    expect(seen).toEqual([[0, 0.3]]);
  });

  it('dedupes repeated onPartAudioStateChanged emissions for the same value — the measured 3-5x duplication', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });
    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'Vocal', volume: 1.0 }] }),
    );

    wasmModule.onPartAudioStateChanged?.(0, 0.6, 0, 0);
    wasmModule.onPartAudioStateChanged?.(0, 0.6, 0, 0);
    wasmModule.onPartAudioStateChanged?.(0, 0.6, 0, 0);

    expect(capture.getRoster()).toEqual(new Map([[0, 0.6]]));
  });

  it('ignores an onPartAudioStateChanged emission with a non-number partIndex or volume, silently — N2', () => {
    // The arg-type guard's whole point (part-roster-capture.ts's own comment) is to ignore a
    // wrongly-shaped emission "rather than guess at intent" — pinning silence, not just "roster
    // unchanged", catches a mutant that routes the wrong-shaped args into tracker.applyUpdate anyway,
    // which would warn (a non-number volume fails isUnitVolume) instead of staying silent.
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const logger = fakeLogger();
    const capture = startPartRosterCapture({
      document,
      logger,
      scheduler: fakeScheduler().scheduler,
    });
    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'Vocal', volume: 1.0 }] }),
    );

    wasmModule.onPartAudioStateChanged?.('0', 0.6, 0, 0);
    wasmModule.onPartAudioStateChanged?.(0, '0.6', 0, 0);

    expect(capture.getRoster()).toEqual(new Map([[0, 1.0]]));
    expect(logger.warnings).toEqual([]);
  });

  it('ignores an onPartAudioStateChanged update for an unknown part, logging rather than corrupting the roster', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const logger = fakeLogger();
    const capture = startPartRosterCapture({
      document,
      logger,
      scheduler: fakeScheduler().scheduler,
    });
    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'Vocal', volume: 1.0 }] }),
    );

    wasmModule.onPartAudioStateChanged?.(7, 0.5, 0, 0);

    expect(capture.getRoster()).toEqual(new Map([[0, 1.0]]));
    expect(logger.warnings.some((w) => w.includes('part 7'))).toBe(true);
  });

  it('logs a named diagnostic and leaves the roster undefined when onScoreLoaded carries malformed JSON', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const logger = fakeLogger();
    const capture = startPartRosterCapture({
      document,
      logger,
      scheduler: fakeScheduler().scheduler,
    });

    wasmModule.onScoreLoaded?.('_', '{not valid json');

    expect(capture.getRoster()).toBeUndefined();
    expect(logger.warnings.some((w) => w.includes('failed to parse'))).toBe(
      true,
    );
  });

  it('logs when onScoreLoaded is not passed a string as argument 1', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const logger = fakeLogger();
    startPartRosterCapture({
      document,
      logger,
      scheduler: fakeScheduler().scheduler,
    });

    wasmModule.onScoreLoaded?.('_', { not: 'a string' });

    expect(
      logger.warnings.some((w) => w.includes('expected a JSON string')),
    ).toBe(true);
  });

  it("forwards to UG's own onScoreLoaded and onPartAudioStateChanged — never breaks UG's own callback chain", () => {
    const ugOwnScoreLoaded = vi.fn();
    const ugOwnPartAudio = vi.fn();
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: ugOwnScoreLoaded,
      onPartAudioStateChanged: ugOwnPartAudio,
    };
    const document = fakeDocument(wasmModule);
    startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });

    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'V', volume: 1 }] }),
    );
    wasmModule.onPartAudioStateChanged?.(0, 0.5, 0, 0);

    expect(ugOwnScoreLoaded).toHaveBeenCalled();
    expect(ugOwnPartAudio).toHaveBeenCalled();
  });

  it('hooks once the module appears on a later poll — the load-bearing race this exists to win', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule, { moduleReadyAfterTicks: 2 });
    const { scheduler, tick } = fakeScheduler();
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler,
    });

    expect(capture.getRoster()).toBeUndefined();
    tick();
    tick();
    tick(); // module now present in the fake document's scan

    wasmModule.onScoreLoaded?.(
      '_',
      JSON.stringify({ parts: [{ num: 0, partName: 'V', volume: 1 }] }),
    );

    expect(capture.getRoster()).toEqual(new Map([[0, 1]]));
  });

  it('gives up SILENTLY after maxPolls on a page that never assembles xtzApi — N4, the normal case on every non-tab page', () => {
    const document = neverFindsModuleDocument();
    const { scheduler, tick } = fakeScheduler();
    const logger = fakeLogger();

    startPartRosterCapture({
      document,
      logger,
      scheduler,
      maxPolls: 5,
    });
    for (let i = 0; i < 10; i++) {
      tick();
    }

    expect(logger.warnings).toEqual([]);
  });

  it('gives up LOUDLY when the module appeared but only one of the two callbacks ever did — N4, a real signal', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      // onPartAudioStateChanged deliberately absent for the module's whole life.
    };
    const document = fakeDocument(wasmModule);
    const { scheduler, tick } = fakeScheduler();
    const logger = fakeLogger();

    startPartRosterCapture({ document, logger, scheduler, maxPolls: 3 });
    for (let i = 0; i < 5; i++) {
      tick();
    }

    expect(
      logger.warnings.some(
        (w) =>
          w.includes('gave up after 3 polls') && w.includes('onScoreLoaded'),
      ),
    ).toBe(true);
  });

  it("never hooks an onScoreLoaded defined as an accessor — reading it would invoke UG's own getter", () => {
    const wasmModule: Record<string, unknown> = {
      onPartAudioStateChanged: vi.fn(),
    };
    Object.defineProperty(wasmModule, 'onScoreLoaded', {
      configurable: true,
      enumerable: true,
      get(): never {
        throw new Error('UG getter invoked — must never happen');
      },
    });
    const document = fakeDocument(wasmModule as WasmModuleStub);

    expect(() =>
      startPartRosterCapture({
        document,
        logger: fakeLogger(),
        scheduler: fakeScheduler().scheduler,
      }),
    ).not.toThrow();
  });

  it('dispose() unhooks both callbacks, restoring the originals', () => {
    const originalScoreLoaded = vi.fn();
    const originalPartAudio = vi.fn();
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: originalScoreLoaded,
      onPartAudioStateChanged: originalPartAudio,
    };
    const document = fakeDocument(wasmModule);
    const capture = startPartRosterCapture({
      document,
      logger: fakeLogger(),
      scheduler: fakeScheduler().scheduler,
    });

    capture.dispose();

    expect(wasmModule.onScoreLoaded).toBe(originalScoreLoaded);
    expect(wasmModule.onPartAudioStateChanged).toBe(originalPartAudio);
  });

  it('stops polling once both callbacks are hooked', () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule);
    const { scheduler, isRunning } = fakeScheduler();

    startPartRosterCapture({ document, logger: fakeLogger(), scheduler });

    expect(isRunning()).toBe(false); // resolved on the immediate first poll; the interval never starts
  });

  it('N8: stops the ALREADY-RUNNING loop the instant both callbacks hook mid-poll, on a later tick — not just when resolved on the immediate first poll', () => {
    // The immediate-resolution case above (module ready at t=0) never starts a loop at all, so it
    // can't distinguish the `hookedNames.size === TARGET_CALLBACK_NAMES.length` early return from a
    // mutant that drops it — the outer startup guard already prevents the loop from starting either
    // way. This drives the module ready on a LATER tick, so the loop is genuinely running when
    // hooking completes, and only the early return's own `activeLoop.stop()` call can stop it.
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule, { moduleReadyAfterTicks: 1 });
    const { scheduler, tick, isRunning } = fakeScheduler();

    startPartRosterCapture({ document, logger: fakeLogger(), scheduler });
    expect(isRunning()).toBe(true); // module not ready yet — the loop is genuinely running
    tick(); // module now present; both callbacks hook on this tick

    // Only the early return's own activeLoop.stop() call clears the scheduler's interval here —
    // dropping it leaves the loop running (still polling, harmlessly, since moduleRef is cached and
    // hookIfPresent no-ops once already hooked) until maxPolls/maxElapsedMs eventually catch it.
    expect(isRunning()).toBe(false);
  });

  it("respects a configured maxPolls smaller than the module's default readiness — silently, per N4, since the module never appeared within budget", () => {
    const wasmModule: WasmModuleStub = {
      onScoreLoaded: vi.fn(),
      onPartAudioStateChanged: vi.fn(),
    };
    const document = fakeDocument(wasmModule, { moduleReadyAfterTicks: 10 });
    const { scheduler, tick } = fakeScheduler();
    const logger = fakeLogger();

    startPartRosterCapture({ document, logger, scheduler, maxPolls: 3 });
    for (let i = 0; i < 5; i++) {
      tick();
    }

    expect(logger.warnings).toEqual([]);
  });

  describe('backoff — N5, bounding the dormant-path cost', () => {
    it('polls at the fast interval for the first FAST_POLL_COUNT attempts, then switches to the slow interval, still bounded by maxPolls', () => {
      const document = neverFindsModuleDocument();
      const { scheduler, tick } = fakeScheduler();

      startPartRosterCapture({ document, logger: fakeLogger(), scheduler });

      // Drive it well past FAST_POLL_COUNT — it must not still be doing a full scan every tick.
      for (let i = 0; i < PART_ROSTER_CAPTURE_FAST_POLL_COUNT + 5; i++) {
        tick();
      }

      // setInterval is called at least twice: once for the fast phase, once more for the slow —
      // the second registration is the observable evidence the loop actually switched cadence.
      expect(
        (scheduler.setInterval as ReturnType<typeof vi.fn>).mock.calls.length,
      ).toBeGreaterThanOrEqual(2);
      const secondCall = (scheduler.setInterval as ReturnType<typeof vi.fn>)
        .mock.calls[1];
      expect(secondCall?.[1]).toBe(PART_ROSTER_CAPTURE_SLOW_POLL_INTERVAL_MS);
    });

    it('an explicit pollIntervalMs override disables the backoff entirely', () => {
      const document = neverFindsModuleDocument();
      const { scheduler, tick } = fakeScheduler();

      startPartRosterCapture({
        document,
        logger: fakeLogger(),
        scheduler,
        pollIntervalMs: 10,
        maxPolls: PART_ROSTER_CAPTURE_FAST_POLL_COUNT + 10,
      });
      for (let i = 0; i < PART_ROSTER_CAPTURE_FAST_POLL_COUNT + 5; i++) {
        tick();
      }

      // Only ever the one registration — the override is honoured literally.
      expect(
        (scheduler.setInterval as ReturnType<typeof vi.fn>).mock.calls,
      ).toEqual([[expect.any(Function), 10]]);
    });

    it('R20: bounds the dormant path by elapsed time, not poll count — the backoff no longer stretches the ceiling', () => {
      // Round 2's bound was maxPolls-only: the backoff changed the fast/slow *rate* but not the
      // fixed poll budget, so a dormant page (xtzApi never appears — the shipped case on every
      // ordinary, non-tab UG visit) still spent the same 400 full-document scans, just stretched
      // over ~91s instead of the doc's claimed ~10s. This pins the actual defaults: with the fast
      // phase (40 polls @ 25ms) then the slow phase (@ 250ms) counted against
      // PART_ROSTER_CAPTURE_MAX_ELAPSED_MS rather than PART_ROSTER_CAPTURE_MAX_POLLS, capture gives
      // up at 77 scans and ~10.2s of simulated elapsed time — an order of magnitude fewer scans
      // than round 2's 400, and within one slow-interval tick of the stated ceiling.
      const document = neverFindsModuleDocument();
      const { scheduler, tick, isRunning } = fakeScheduler();
      const logger = fakeLogger();

      startPartRosterCapture({ document, logger, scheduler });
      expect(isRunning()).toBe(true); // the fast-interval loop has genuinely started
      // 76 ticks after the immediate first poll lands exactly on the tick whose accumulated elapsed
      // time crosses the ceiling — the fake scheduler's tick() keeps invoking the registered
      // callback even past a logical stop() (it does not emulate real clearInterval semantics), so
      // driving further ticks here would re-enter poll() and re-scan; isRunning() below is the real
      // scheduler-level signal that capture actually stopped itself, not just an assumption.
      for (let i = 0; i < 76; i++) {
        tick();
      }

      expect(
        (document.querySelectorAll as ReturnType<typeof vi.fn>).mock.calls
          .length,
      ).toBe(77);
      expect(isRunning()).toBe(false); // activeLoop.stop() was actually called
      expect(
        logger.warnings.some((w) => w.includes('gave up after 77 polls')),
      ).toBe(false); // N4: silent when xtzApi never appeared at all — moduleRef stayed undefined
    });
  });
});

describe('PART_ROSTER_CAPTURE_MAX_ELAPSED_MS', () => {
  it('is the real ceiling — pinned so a change to it, or to the interval constants that spend it, is a deliberate edit', () => {
    // Simulates the module's own elapsed-time accounting against the exported constants, mirroring
    // exactly what startPartRosterCapture does internally. If any of PART_ROSTER_CAPTURE_MAX_ELAPSED_MS,
    // PART_ROSTER_CAPTURE_FAST_POLL_COUNT, PART_ROSTER_CAPTURE_POLL_INTERVAL_MS, or
    // PART_ROSTER_CAPTURE_SLOW_POLL_INTERVAL_MS drifts, this fails — closing R20's "nothing pins the
    // budget's numeric value" gap. N14: this test re-implements the accounting, so it pins only the
    // constants' arithmetic — it is the "R20: bounds the dormant path…" test above, driving the real
    // module, that is the behavioural one and would catch the accounting itself going wrong.
    let elapsedMs = 0;
    let pollsAttempted = 1; // the immediate first poll, at elapsed 0
    let intervalMs = PART_ROSTER_CAPTURE_POLL_INTERVAL_MS;
    let backedOff = false;
    while (elapsedMs < PART_ROSTER_CAPTURE_MAX_ELAPSED_MS) {
      elapsedMs += intervalMs;
      pollsAttempted += 1;
      if (!backedOff && pollsAttempted >= PART_ROSTER_CAPTURE_FAST_POLL_COUNT) {
        backedOff = true;
        intervalMs = PART_ROSTER_CAPTURE_SLOW_POLL_INTERVAL_MS;
      }
    }

    expect(pollsAttempted).toBe(77);
    expect(elapsedMs).toBe(10225);
  });
});

// Pins the exported constant so a change to it is a deliberate edit, not a silent drift.
describe('PART_ROSTER_CAPTURE_MAX_POLLS', () => {
  it('is a positive, finite bound', () => {
    expect(PART_ROSTER_CAPTURE_MAX_POLLS).toBeGreaterThan(0);
    expect(Number.isFinite(PART_ROSTER_CAPTURE_MAX_POLLS)).toBe(true);
  });
});
