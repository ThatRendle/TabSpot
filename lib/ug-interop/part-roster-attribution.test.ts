import { describe, expect, it } from 'vitest';
import type { Logger } from './logger.ts';
import { createPartMuteController, type PartMuteSource } from './part-mute.ts';
import {
  createPartRosterTracker,
  type PartRosterTracker,
} from './part-roster.ts';

/**
 * Integration coverage for the attribution mechanism itself (block 3F round 2, ruling A2) — a real
 * `PartRosterTracker` wired to a real `createPartMuteController`, with an "engine" fake that can defer
 * echoing `setPartVolume` writes back through `applyUpdate` by an arbitrary number of ticks, so B1's
 * cross-episode timing hazard is reproduced (and shown fixed) rather than assumed away. Mirrors the
 * reviewer's round-1 harness (DEVLOG.md, B1).
 */

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return { warnings, warn: (message: string) => warnings.push(message) };
}

/**
 * `deliverEchoes()` must be called explicitly to flush queued echoes — this is what lets a test model
 * an echo arriving after several further writes, rather than only ever synchronously.
 */
function fakeEngine(tracker: PartRosterTracker) {
  const queued: Array<() => void> = [];
  const volumes = new Map<number, number>();
  return {
    setPartVolume: (part: number, volume: number) => {
      volumes.set(part, volume);
      queued.push(() => {
        tracker.applyUpdate(part, volume);
      });
    },
    getVolume: (part: number) => volumes.get(part),
    deliverNextEcho: () => queued.shift()?.(),
    deliverAllEchoes: () => {
      while (queued.length > 0) {
        queued.shift()?.();
      }
    },
    pendingEchoCount: () => queued.length,
  };
}

function buildSource(
  tracker: PartRosterTracker,
  engine: ReturnType<typeof fakeEngine>,
): PartMuteSource {
  return {
    setPartVolume: engine.setPartVolume,
    getRoster: () => tracker.getRoster(),
    expectOwnWrite: (part, volume) => tracker.expectOwnWrite(part, volume),
    withdrawOwnWrite: (part, volume) => tracker.withdrawOwnWrite(part, volume),
    onExternalChange: (listener) => tracker.onExternalChange(listener),
  };
}

function requireRoster(
  tracker: PartRosterTracker,
): ReadonlyMap<number, number> {
  const roster = tracker.getRoster();
  if (roster === undefined) {
    throw new Error('expected tracker.getRoster() to be defined');
  }
  return roster;
}

const SEED = [
  { num: 0, partName: 'Vocal', volume: 1.0 },
  { num: 1, partName: 'Lead Guitar', volume: 1.0 },
  { num: 2, partName: 'Drums', volume: 0.488 },
];

describe('attribution: mute -> restore -> mute survives a deferred echo (B1, fixed structurally)', () => {
  it('does not flatten the mix when the restore echo has not landed before the next mute()', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline(SEED);
    const engine = fakeEngine(tracker);
    const controller = createPartMuteController(
      buildSource(tracker, engine),
      fakeLogger(),
    );

    controller.mute();
    engine.deliverAllEchoes(); // S1: synchronous mute echo — engine now [0,0,0]
    expect([...requireRoster(tracker).values()]).toEqual([1.0, 1.0, 0.488]);

    controller.restore();
    // S3: the restore echo is DEFERRED — do not deliver it yet.
    expect(engine.pendingEchoCount()).toBe(3);
    expect([...requireRoster(tracker).values()]).toEqual([1.0, 1.0, 0.488]); // baseline still correct

    controller.mute(); // second mute, reading the roster before the restore echo has arrived
    expect(engine.getVolume(0)).toBe(0); // muted regardless
    expect([...requireRoster(tracker).values()]).toEqual([1.0, 1.0, 0.488]); // baseline untouched by the mute

    engine.deliverAllEchoes(); // the stale restore echo(es) finally land, interleaved with the mute's own

    expect([...requireRoster(tracker).values()]).toEqual([1.0, 1.0, 0.488]); // never flattened
  });

  it('a echo arriving after several further writes is still attributed to the write it belongs to, not to whichever write is "current"', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
    const engine = fakeEngine(tracker);
    const controller = createPartMuteController(
      buildSource(tracker, engine),
      fakeLogger(),
    );

    controller.mute(); // expects 0
    controller.restore(); // expects 1.0
    controller.mute(); // expects 0 again
    controller.restore(); // expects 1.0 again
    // Four writes queued, none delivered yet.
    expect(engine.pendingEchoCount()).toBe(4);

    engine.deliverAllEchoes();

    expect(tracker.getRoster()).toEqual(new Map([[0, 1.0]])); // baseline never touched by any of them
    expect(controller.isMuted).toBe(false);
  });
});

describe('attribution: a UG change arriving at the same moment as an echo', () => {
  it('is attributed correctly when a genuine external change for a DIFFERENT part interleaves with an own-write echo for another part', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline(SEED);
    const engine = fakeEngine(tracker);
    const controller = createPartMuteController(
      buildSource(tracker, engine),
      fakeLogger(),
    );

    controller.mute(); // queues echoes for parts 0, 1, 2, all value 0 — none delivered yet

    // A genuine UG-originated change for part 1, arriving interleaved with the still-pending mute
    // echoes — not sequenced relative to them by time, only by call order, which this exercises.
    const applied = tracker.applyUpdate(1, 0.9);
    expect(applied).toEqual({ ok: true, changed: true });
    expect(requireRoster(tracker).get(1)).toBe(0.9); // baseline updated — this really was UG, not us

    engine.deliverAllEchoes(); // the mute's own echoes for 0, 1, 2 land now, part 1's still queued as 0

    // Part 1's baseline holds the externally-set 0.9, not the mute's own 0 — the echo for part 1
    // matched the QUEUED expectation (0), not the just-arrived external value (0.9), so it never
    // touched the baseline a second time.
    expect(requireRoster(tracker).get(0)).toBe(1.0);
    expect(requireRoster(tracker).get(1)).toBe(0.9);
    expect(requireRoster(tracker).get(2)).toBe(0.488);
  });

  it('a genuine external change for the SAME part as a pending echo, with a different value, is not swallowed', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
    const engine = fakeEngine(tracker);
    const controller = createPartMuteController(
      buildSource(tracker, engine),
      fakeLogger(),
    );

    controller.mute(); // queues an expectation of 0 for part 0, echo not yet delivered

    // The user moves the fader to 0.6 — a value the mute never expected — before the mute's own echo
    // has arrived.
    const applied = tracker.applyUpdate(0, 0.6);
    expect(applied).toEqual({ ok: true, changed: true });
    expect(requireRoster(tracker).get(0)).toBe(0.6);

    engine.deliverAllEchoes(); // the mute's own echo (0) finally lands

    expect(requireRoster(tracker).get(0)).toBe(0.6); // still the external value — the echo matched its own queued 0, not this
  });
});

describe('attribution: fader moved while muted — Product Owner ruling 2, end to end', () => {
  it('updates the baseline to the new value AND re-mutes the part, silence holding throughout', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline(SEED);
    const engine = fakeEngine(tracker);
    const controller = createPartMuteController(
      buildSource(tracker, engine),
      fakeLogger(),
    );

    controller.mute();
    engine.deliverAllEchoes();
    expect(engine.getVolume(1)).toBe(0); // muted

    // The user moves the Lead Guitar fader to 0.9 while muted — a genuine UG-originated change.
    tracker.applyUpdate(1, 0.9);

    expect(engine.getVolume(1)).toBe(0); // re-muted synchronously by the onExternalChange handler
    expect(requireRoster(tracker).get(1)).toBe(0.9); // baseline carries the edit

    engine.deliverAllEchoes(); // the re-mute's own echo lands
    expect(requireRoster(tracker).get(1)).toBe(0.9); // the re-mute's echo did not clobber the edit back to 0

    controller.restore();
    engine.deliverAllEchoes();

    expect(engine.getVolume(0)).toBe(1.0);
    expect(engine.getVolume(1)).toBe(0.9); // the edit survived to un-mute
    expect(engine.getVolume(2)).toBe(0.488);
  });
});

describe('a thrown write withdraws its own expectation (block 3F round 3, R24)', () => {
  it('does not misattribute a later genuine external change to the value the failed write attempted', () => {
    const tracker = createPartRosterTracker();
    tracker.applyBaseline([{ num: 0, partName: 'Vocal', volume: 1.0 }]);
    const engine = fakeEngine(tracker);
    let nextWriteThrows = true;
    const source: PartMuteSource = {
      setPartVolume: (part, volume) => {
        if (nextWriteThrows) {
          nextWriteThrows = false;
          throw new Error('engine boom');
        }
        engine.setPartVolume(part, volume);
      },
      getRoster: () => tracker.getRoster(),
      expectOwnWrite: (part, volume) => tracker.expectOwnWrite(part, volume),
      withdrawOwnWrite: (part, volume) =>
        tracker.withdrawOwnWrite(part, volume),
      onExternalChange: (listener) => tracker.onExternalChange(listener),
    };
    const logger = fakeLogger();
    const controller = createPartMuteController(source, logger);

    controller.mute(); // setPartVolume(0, 0) throws — expectOwnWrite(0, 0) had already been queued
    expect(logger.warnings.some((w) => w.includes('threw'))).toBe(true);

    // A genuine UG-originated change later lands on the EXACT value (0) the failed write attempted.
    // Without withdrawal, this is indistinguishable from the (never actually sent) mute echo and gets
    // swallowed as an own-write — the baseline would stay at 1.0 instead of adopting the real change.
    const applied = tracker.applyUpdate(0, 0);

    expect(applied).toEqual({ ok: true, changed: true });
    expect(tracker.getRoster()).toEqual(new Map([[0, 0]]));
  });
});
