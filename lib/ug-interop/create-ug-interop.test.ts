import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUgInterop } from './create-ug-interop.ts';
import type { Logger } from './logger.ts';
import type { PartRosterBridge } from './part-roster.ts';
import { createPartRosterTracker } from './part-roster.ts';
import type { PollScheduler } from './poll-loop.ts';

interface WasmModuleStub {
  onPlaybackStatusChanged?: (...args: unknown[]) => void;
  onPlaybackPositionChanged?: (...args: unknown[]) => void;
  onPlaybackSecondResponse?: (...args: unknown[]) => void;
  onGeneralAudioStateChanged?: (...args: unknown[]) => void;
}

/**
 * A fake `PartRosterBridge` matching what `part-roster-capture.ts` would have published on
 * `window.__tabspotPartRoster` by the time `attach()` runs — `createUgInterop`'s tests inject it
 * directly via `options.partRosterSource` rather than touching the real global, keeping the fake page
 * free of any `window` dependency.
 */
function fakePartRosterBridge(
  seed?: {
    readonly num: number;
    readonly partName: string;
    readonly volume: number;
  }[],
) {
  const tracker = createPartRosterTracker();
  if (seed !== undefined) {
    tracker.applyBaseline(seed);
  }
  const bridge: PartRosterBridge = {
    getRoster: () => tracker.getRoster(),
    expectOwnWrite: (part, volume) => tracker.expectOwnWrite(part, volume),
    withdrawOwnWrite: (part, volume) => tracker.withdrawOwnWrite(part, volume),
    onExternalChange: (listener) => tracker.onExternalChange(listener),
  };
  return { bridge, tracker };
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
  return {
    scheduler,
    tick: () => tick?.(),
    isRunning: () => running,
  };
}

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return { warnings, warn: vi.fn((message: string) => warnings.push(message)) };
}

/**
 * Builds a synthetic page: a document whose `querySelectorAll('*')` scan turns up one element
 * carrying an own `__k` — a Preact-shaped host wrapping a component with an own `xtzApi`, whose
 * `_xtzMainWasmModule` is the object under test. `xtzApi`'s methods talk to the wasm module the way
 * the live engine was measured to: `requestPlaybackSecond()` synchronously invokes
 * `onPlaybackSecondResponse`, and `setPartVolume(part, volume)` records the per-part volume this fake
 * tracks (`getVolume(part)`) — `_xtzMainWasmModule` itself carries no readable part-volume state live,
 * per decision 12, so nothing here wires it back through a callback. Other, unrelated elements are
 * mixed into the scan so the fake exercises the same "scan finds the one that matters" path the live
 * page does.
 */
function fakePage(
  overrides: {
    omitCallback?: keyof WasmModuleStub;
    wrongTypeCallback?: keyof WasmModuleStub;
    omitXtzApiControl?:
      | 'requestPlaybackSecond'
      | 'setPartVolume'
      | 'setPlayPositionByTime';
  } = {},
) {
  // The live module always carries these four as UG's own pre-existing callbacks before TabSpot
  // ever attaches — attach()'s D1 validation checks for exactly that (block 3.5).
  const wasmModule: WasmModuleStub = {
    onPlaybackStatusChanged: vi.fn(),
    onPlaybackPositionChanged: vi.fn(),
    onPlaybackSecondResponse: vi.fn(),
    onGeneralAudioStateChanged: vi.fn(),
  };
  if (overrides.omitCallback !== undefined) {
    delete wasmModule[overrides.omitCallback];
  }
  if (overrides.wrongTypeCallback !== undefined) {
    (wasmModule as Record<string, unknown>)[overrides.wrongTypeCallback] =
      'not a function';
  }
  const setPlayPositionByTime = vi.fn();
  let pullResponse = 0;
  const volumesByPart = new Map<number, number>();
  let pullResponsive = true;

  const xtzApi = {
    _xtzMainWasmModule: wasmModule,
    requestPlaybackSecond: vi.fn(() => {
      if (pullResponsive) {
        wasmModule.onPlaybackSecondResponse?.(pullResponse);
      }
    }),
    setPartVolume: vi.fn((part: number, volume: number) => {
      volumesByPart.set(part, volume);
    }),
    setPlayPositionByTime,
  };
  if (overrides.omitXtzApiControl !== undefined) {
    delete (xtzApi as Record<string, unknown>)[overrides.omitXtzApiControl];
  }

  // A second, distinct xtzApi a rescan can find instead of the one attach() hooked — the "PRO/CHORDS
  // toggle remounted the player" shape (finding 3, block 3.5 round 2), not merely "scan finds nothing".
  const differentXtzApi = { _xtzMainWasmModule: {} };

  const host = { __k: [{ __c: { xtzApi } }] };
  let scanFindsHost = true;
  let scanFindsDifferentApi = false;
  const document = {
    querySelectorAll: vi.fn(() => {
      if (!scanFindsHost) {
        return [{ tagName: 'DIV', className: 'unrelated' }];
      }
      if (scanFindsDifferentApi) {
        return [
          { tagName: 'DIV', className: 'unrelated' },
          { __k: [{ __c: { xtzApi: differentXtzApi } }] },
          { tagName: 'SPAN', className: '' },
        ];
      }
      return [
        { tagName: 'DIV', className: 'unrelated' },
        host,
        { tagName: 'SPAN', className: '' },
      ];
    }),
  } as unknown as Document;

  return {
    document,
    wasmModule,
    xtzApi,
    setPlayPositionByTime,
    setPullResponse: (value: number) => {
      pullResponse = value;
    },
    setPullResponsive: (responsive: boolean) => {
      pullResponsive = responsive;
    },
    setScanFindsHost: (finds: boolean) => {
      scanFindsHost = finds;
    },
    setScanFindsDifferentApi: (finds: boolean) => {
      scanFindsDifferentApi = finds;
    },
    getVolume: (part: number) => volumesByPart.get(part),
    setPartVolume: xtzApi.setPartVolume,
    fireTransport: (signal: number) =>
      wasmModule.onPlaybackStatusChanged?.(signal),
    firePosition: (args: unknown[]) =>
      wasmModule.onPlaybackPositionChanged?.(...args),
  };
}

/**
 * Wires a `createUgInterop` call with two independent fake schedulers — one for the 250 ms position
 * poll, one for the presence probe's own ~2 s interval (block 3.5 round 2) — so no test call leaves
 * the presence probe on a real timer. The two are separate fakes, not one shared: each
 * `fakeScheduler()` only remembers the *last* callback registered with it, so sharing one between two
 * concurrently-running loops would silently drop whichever registered first.
 */
/** Seed used unless a test wants to exercise "no roster" directly. */
const DEFAULT_ROSTER_SEED = [
  { num: 0, partName: 'Vocal', volume: 1.0 },
  { num: 1, partName: 'Bass Guitar', volume: 0.8 },
];

function setupInterop(
  page: ReturnType<typeof fakePage>,
  overrides: {
    logger?: Logger & { warnings: string[] };
    /** `undefined` means "no bridge at all" — pass explicitly to test that path. */
    partRosterSource?: PartRosterBridge;
  } = {},
) {
  const position = fakeScheduler();
  const presence = fakeScheduler();
  const logger = overrides.logger ?? fakeLogger();
  const partRosterSource =
    'partRosterSource' in overrides
      ? overrides.partRosterSource
      : fakePartRosterBridge(DEFAULT_ROSTER_SEED).bridge;
  const result = createUgInterop(page.document, {
    scheduler: position.scheduler,
    presenceScheduler: presence.scheduler,
    logger,
    partRosterSource,
  });
  return { result, position, presence, logger };
}

describe('createUgInterop', () => {
  it('fails when no element in the scan carries an own __k', () => {
    const document = {
      querySelectorAll: vi.fn(() => [{ tagName: 'DIV' }, { tagName: 'SPAN' }]),
    } as unknown as Document;

    const result = createUgInterop(document);

    expect(result.ok).toBe(false);
  });

  it('fails when xtzApi has no _xtzMainWasmModule', () => {
    const host = { __k: [{ __c: { xtzApi: {} } }] };
    const document = {
      querySelectorAll: vi.fn(() => [host]),
    } as unknown as Document;

    const result = createUgInterop(document);

    expect(result.ok).toBe(false);
  });

  it('starts the poll loop on play and stops it on pause — the watcher/loop composition', () => {
    const page = fakePage();
    const { result, position } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    page.fireTransport(0); // Play
    expect(position.isRunning()).toBe(true);

    page.fireTransport(1); // Pause
    expect(position.isRunning()).toBe(false);
  });

  it('resets the rewind watcher on every stop, so a rewind while paused is invisible rather than misfiring on the next start', () => {
    const page = fakePage();
    const { result, position } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    const updates: unknown[] = [];
    result.interop.onPositionUpdate((update) => updates.push(update));

    page.fireTransport(0); // Play
    page.setPullResponse(50);
    position.tick(); // watcher's baseline is now 50

    page.fireTransport(1); // Pause — resets the watcher

    page.fireTransport(0); // Play again — a fresh baseline
    page.setPullResponse(0); // UG's position after the pause, lower than 50, but not a rewind:
    position.tick(); // the watcher has no prior sample to compare against, per reset()

    expect(updates).toEqual([]); // no rewind reported — the gap belongs to the normal start path
  });

  it('reports a rewind detected by the poll (pull), separately from ordinary push-sourced advances', () => {
    const page = fakePage();
    const { result, position } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    const updates: unknown[] = [];
    result.interop.onPositionUpdate((update) => updates.push(update));

    page.fireTransport(0); // Play
    page.setPullResponse(60);
    position.tick();
    page.setPullResponse(2); // a backwards jump far larger than one poll interval
    position.tick();

    expect(updates).toEqual([
      {
        kind: 'rewind',
        sample: { source: 'pull', elapsedSeconds: 2 },
        fromSeconds: 60,
      },
    ]);
  });

  it('forwards decoded push events as advance updates carrying the bar index', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    const updates: unknown[] = [];
    result.interop.onPositionUpdate((update) => updates.push(update));

    page.firePosition([59.396, 147.64, 0, 18, 202, 5]);

    expect(updates).toEqual([
      {
        kind: 'advance',
        sample: { source: 'push', elapsedSeconds: 59.396, measureIndex: 18 },
      },
    ]);
  });

  it('mutes and restores every roster part through setSynthMuted, per the roster bridge', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    result.interop.setSynthMuted(true);
    expect(page.getVolume(0)).toBe(0);
    expect(page.getVolume(1)).toBe(0);

    result.interop.setSynthMuted(false);
    expect(page.getVolume(0)).toBe(1.0);
    expect(page.getVolume(1)).toBe(0.8);
  });

  it('setSynthMuted(true) is a no-op — never calls setPartVolume — when no roster is available', () => {
    const page = fakePage();
    const { result } = setupInterop(page, { partRosterSource: undefined });
    if (!result.ok) throw new Error(result.reason);

    result.interop.setSynthMuted(true);

    expect(page.setPartVolume).not.toHaveBeenCalled();
  });

  it("wires expectOwnWrite through to the part-roster bridge, end to end — the interop's own echo does not corrupt the baseline (round 2)", () => {
    // Proves the wiring in createUgInterop() itself, not just the isolated modules — an echo that
    // reaches the SAME bridge the interop was given must not flatten it, the way B1 did in round 1.
    const { bridge, tracker } = fakePartRosterBridge(DEFAULT_ROSTER_SEED);
    const page = fakePage();
    const recordVolume = page.setPartVolume.getMockImplementation();
    page.setPartVolume.mockImplementation((part: number, volume: number) => {
      recordVolume?.(part, volume);
      tracker.applyUpdate(part, volume); // the engine echoing our own write back, synchronously
    });
    const { result } = setupInterop(page, { partRosterSource: bridge });
    if (!result.ok) throw new Error(result.reason);

    result.interop.setSynthMuted(true);
    result.interop.setSynthMuted(false);

    expect(tracker.getRoster()).toEqual(
      new Map([
        [0, 1.0],
        [1, 0.8],
      ]),
    ); // the baseline survived the round trip — the echo was attributed to us, not to UG
  });

  it("wires onExternalChange through to the part-roster bridge, end to end — a genuine UG-originated change while muted re-mutes through the interop's own setSynthMuted (round 2, ruling 2)", () => {
    // R22 (block 3F round 3): the sibling wire (expectOwnWrite, above) is pinned, but this one —
    // `onExternalChange: (listener) => partRosterSource?.onExternalChange(listener) ?? (() => {})` —
    // was not. Replacing it with a no-op left every part-mute unit test green (they subscribe
    // directly to their own fake source) while unwiring ruling 2 from the real interop entirely.
    // This drives the SAME bridge createUgInterop() was given, through the real tracker, so a
    // no-op wire fails it.
    const { bridge, tracker } = fakePartRosterBridge(DEFAULT_ROSTER_SEED);
    const page = fakePage();
    const { result } = setupInterop(page, { partRosterSource: bridge });
    if (!result.ok) throw new Error(result.reason);

    result.interop.setSynthMuted(true);
    page.setPartVolume.mockClear();

    // A genuine UG-originated change to part 0 while muted — NOT one of this module's own writes,
    // so it goes straight through the bridge's applyUpdate rather than via expectOwnWrite.
    tracker.applyUpdate(0, 0.5);

    expect(page.setPartVolume).toHaveBeenCalledWith(0, 0); // re-muted
  });

  it('seekTo() calls setPlayPositionByTime', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    result.interop.seekTo(42.5);

    expect(page.setPlayPositionByTime).toHaveBeenCalledWith(42.5);
  });

  it('runs the presence probe on its ruled ~2s cadence, not the 250ms poll rate (ruling 1, medium 2)', () => {
    // Pins the value itself, not just its effects (architect, block 3.5 round 2 re-audit): the whole
    // content of ruling 1 was taking the full-document scan + vnode walk off a clock four times
    // faster than the cost was measured against — a change back to 250 must fail this test, not just
    // slip through a suite that only ever exercises behaviour at the fake scheduler's own pace.
    const page = fakePage();
    const { result, presence } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    expect(presence.scheduler.setInterval).toHaveBeenCalledWith(
      expect.any(Function),
      2000,
    );
  });

  it('dispose() stops both loops, unhooks the engine, and releases listeners', () => {
    const page = fakePage();
    const { result, position, presence } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    const transportUpdates: unknown[] = [];
    result.interop.onTransportStateChange((state) =>
      transportUpdates.push(state),
    );
    page.fireTransport(0); // Play, so the position loop is running before dispose
    expect(position.isRunning()).toBe(true);
    expect(presence.isRunning()).toBe(true); // alive from construction, not gated by play

    result.interop.dispose();

    expect(position.isRunning()).toBe(false);
    expect(presence.isRunning()).toBe(false);
    // Unhooked: the wasm module callback no longer reaches our listener.
    page.fireTransport(1);
    expect(transportUpdates).toEqual(['playing']);
  });

  it('dispose() restores every part if it was left muted — a mute must not outlive the interop', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    result.interop.setSynthMuted(true);
    expect(page.getVolume(0)).toBe(0);
    expect(page.getVolume(1)).toBe(0);

    result.interop.dispose();

    expect(page.getVolume(0)).toBe(1.0);
    expect(page.getVolume(1)).toBe(0.8);
  });

  it('logs, rather than crashes, on an unrecognised transport signal — UG measured only 0 and 1', () => {
    const page = fakePage();
    const logger = fakeLogger();
    const { result } = setupInterop(page, { logger });
    if (!result.ok) throw new Error(result.reason);

    const transportUpdates: unknown[] = [];
    result.interop.onTransportStateChange((state) =>
      transportUpdates.push(state),
    );

    expect(() => page.fireTransport(2)).not.toThrow();
    expect(transportUpdates).toEqual([]);
    expect(logger.warnings.length).toBeGreaterThan(0);
  });

  it("forwards to UG's own onPlaybackStatusChanged even when a TabSpot listener throws — blocker 1", () => {
    const page = fakePage();
    const ugOwnHandler = vi.fn();
    // UG's own handler occupies the slot before TabSpot ever hooks it.
    page.wasmModule.onPlaybackStatusChanged = ugOwnHandler;

    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    result.interop.onTransportStateChange(() => {
      throw new Error('a throwing TabSpot listener');
    });

    expect(() => page.fireTransport(0)).not.toThrow();
    expect(ugOwnHandler).toHaveBeenCalledWith(0);
  });

  it('isolates onTransportStateChange listeners from each other — a throwing listener does not stop the rest', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    const secondListenerCalls: unknown[] = [];
    result.interop.onTransportStateChange(() => {
      throw new Error('first listener throws');
    });
    result.interop.onTransportStateChange((state) =>
      secondListenerCalls.push(state),
    );

    page.fireTransport(0);

    expect(secondListenerCalls).toEqual(['playing']);
  });

  it('isolates onPositionUpdate listeners from each other — a throwing listener does not stop the rest', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    const secondListenerCalls: unknown[] = [];
    result.interop.onPositionUpdate(() => {
      throw new Error('first listener throws');
    });
    result.interop.onPositionUpdate((update) =>
      secondListenerCalls.push(update),
    );

    page.firePosition([59.396, 147.64, 0, 18, 202, 5]);

    expect(secondListenerCalls).toHaveLength(1);
  });

  describe('D1 — attach-time callback validation', () => {
    it('fails attach() with an enumerated reason when a fatal wasm callback is missing', () => {
      const page = fakePage({ omitCallback: 'onPlaybackSecondResponse' });

      const result = createUgInterop(page.document, {
        logger: fakeLogger(),
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected failure');
      expect(result.reason).toContain(
        '_xtzMainWasmModule has no own onPlaybackSecondResponse',
      );
      expect(result.reason).toContain('it does have:');
    });

    it('fails attach() naming the specific missing xtzApi control, not all three regardless', () => {
      const page = fakePage({ omitXtzApiControl: 'setPlayPositionByTime' });

      const result = createUgInterop(page.document, {
        logger: fakeLogger(),
      });

      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected failure');
      expect(result.reason).toContain('setPlayPositionByTime');
      expect(result.reason).not.toContain('requestPlaybackSecond');
      expect(result.reason).not.toContain('setPartVolume');
    });

    it('attaches successfully when onGeneralAudioStateChanged is missing — never hooked at all since block 3F', () => {
      const page = fakePage({ omitCallback: 'onGeneralAudioStateChanged' });
      // Medium 3 (block 3.5 round 2 re-audit): routed through setupInterop's fake schedulers — a
      // bare createUgInterop() call here starts the presence loop (alive from construction) against
      // the real defaultScheduler, leaking a live 2 s setInterval past the end of the test.
      const { result } = setupInterop(page);

      expect(result.ok).toBe(true);
    });

    it('attaches successfully when onGeneralAudioStateChanged is present but not a function', () => {
      const page = fakePage({
        wrongTypeCallback: 'onGeneralAudioStateChanged',
      });
      const { result } = setupInterop(page);

      expect(result.ok).toBe(true);
    });
  });

  describe('D1 decoupled — mute-callback-unavailable, via onFailure (block 3F: sourced from the part-roster bridge, not onGeneralAudioStateChanged)', () => {
    it('reports mute-callback-unavailable, with a pinned reason, when no part-roster bridge is present at all', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page, {
        partRosterSource: undefined,
      });
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();

      expect(failures).toEqual([
        {
          kind: 'mute-callback-unavailable',
          reason:
            'window.__tabspotPartRoster is not present — the part-roster capture content script did not run before attach(); muting is unavailable for this session',
        },
      ]);
    });

    it('reports mute-callback-unavailable, distinctly, when a bridge is present but has never captured a roster', () => {
      const page = fakePage();
      const { bridge } = fakePartRosterBridge(); // no baseline applied
      const { result, presence } = setupInterop(page, {
        partRosterSource: bridge,
      });
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();

      expect(failures).toEqual([
        {
          kind: 'mute-callback-unavailable',
          reason:
            'no part roster has been captured yet (onScoreLoaded not observed for this page load); muting is unavailable until it is',
        },
      ]);
    });

    it('never reports mute-callback-unavailable when the roster is present', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();
      presence.tick();
      presence.tick();

      expect(failures).toEqual([]);
    });

    it('reports mute-callback-unavailable only once, across many presence ticks, while the condition persists', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page, {
        partRosterSource: undefined,
      });
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();
      presence.tick();
      presence.tick();

      expect(failures).toHaveLength(1);
    });

    it('recovers when the roster arrives on a later presence tick, and does not re-notify once it has (round 2, B3)', () => {
      // Round 1 named this "resets and re-notifies if the roster later disappears again" — a roster
      // cannot disappear once captured (PartRosterTracker.getRoster() is monotonic) and
      // partRosterSource is captured once at attach, so that behaviour was never reachable. What IS
      // reachable, and worth pinning, is the one-way recovery this check exists for: a bridge whose
      // roster genuinely arrives after attach() first found it missing must stop reporting failure —
      // without needing (or performing) any reset, since there is nothing left to reset from.
      const page = fakePage();
      const { tracker, bridge } = fakePartRosterBridge(); // starts with no baseline
      const { result, presence } = setupInterop(page, {
        partRosterSource: bridge,
      });
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();
      expect(failures).toHaveLength(1);

      tracker.applyBaseline(DEFAULT_ROSTER_SEED); // the document_start listener catches up
      presence.tick();
      presence.tick();
      expect(failures).toHaveLength(1); // recovered — no fresh notification for a healthy roster
    });

    it('a fresh interop instance on a bridge that never captured anything is its own episode', () => {
      const { bridge: neverCaptured } = fakePartRosterBridge();
      const { result, presence } = setupInterop(fakePage(), {
        partRosterSource: neverCaptured,
      });
      if (!result.ok) throw new Error(result.reason);
      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();

      expect(failures).toHaveLength(1);
    });

    it('never hooks onGeneralAudioStateChanged — mute is sourced from the part-roster bridge, not that callback', () => {
      const page = fakePage({ omitCallback: 'onGeneralAudioStateChanged' });
      const { result } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      expect(Object.hasOwn(page.wasmModule, 'onGeneralAudioStateChanged')).toBe(
        false,
      );

      result.interop.dispose();

      expect(Object.hasOwn(page.wasmModule, 'onGeneralAudioStateChanged')).toBe(
        false,
      );
    });

    it('reports the same mute-callback-unavailable reason across a fresh attach with no bridge (diagnostic no longer degrades)', () => {
      const page = fakePage();
      const first = setupInterop(page, { partRosterSource: undefined });
      if (!first.result.ok) throw new Error(first.result.reason);
      const firstFailures: unknown[] = [];
      first.result.interop.onFailure((failure) => firstFailures.push(failure));
      first.presence.tick();
      first.result.interop.dispose();

      const second = setupInterop(page, { partRosterSource: undefined });
      if (!second.result.ok) throw new Error(second.result.reason);
      const secondFailures: unknown[] = [];
      second.result.interop.onFailure((failure) =>
        secondFailures.push(failure),
      );
      second.presence.tick();

      expect(firstFailures).toEqual(secondFailures);
      expect(firstFailures).toEqual([
        {
          kind: 'mute-callback-unavailable',
          reason:
            'window.__tabspotPartRoster is not present — the part-roster capture content script did not run before attach(); muting is unavailable for this session',
        },
      ]);
    });
  });

  describe('B2 — the part-roster bridge crosses window and is validated at the consumer', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('treats a non-object window.__tabspotPartRoster exactly like an absent one — no throw out of the presence tick', () => {
      const page = fakePage();
      vi.stubGlobal('window', { __tabspotPartRoster: 'not a bridge' });
      const position = fakeScheduler();
      const presence = fakeScheduler();
      const logger = fakeLogger();

      const result = createUgInterop(page.document, {
        scheduler: position.scheduler,
        presenceScheduler: presence.scheduler,
        logger,
      });
      if (!result.ok) throw new Error(result.reason);
      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      expect(() => presence.tick()).not.toThrow();

      expect(failures).toEqual([
        {
          kind: 'mute-callback-unavailable',
          reason:
            'window.__tabspotPartRoster is not present — the part-roster capture content script did not run before attach(); muting is unavailable for this session',
        },
      ]);
      expect(
        logger.warnings.some((w) => w.includes('not a valid PartRosterBridge')),
      ).toBe(true);
    });

    it('treats a bridge missing expectOwnWrite/onExternalChange as absent — a partial impersonator does not get treated as real', () => {
      const page = fakePage();
      vi.stubGlobal('window', {
        __tabspotPartRoster: { getRoster: () => new Map([[0, 1.0]]) },
      });
      const position = fakeScheduler();
      const presence = fakeScheduler();

      const result = createUgInterop(page.document, {
        scheduler: position.scheduler,
        presenceScheduler: presence.scheduler,
        logger: fakeLogger(),
      });
      if (!result.ok) throw new Error(result.reason);

      result.interop.setSynthMuted(true);

      expect(page.setPartVolume).not.toHaveBeenCalled();
    });

    it('treats a bridge missing only withdrawOwnWrite as absent (R25) — a shape check that forgot one member is not a shape check', () => {
      const page = fakePage();
      vi.stubGlobal('window', {
        __tabspotPartRoster: {
          getRoster: () => new Map([[0, 1.0]]),
          expectOwnWrite: () => {},
          onExternalChange: () => () => {},
        },
      });
      const position = fakeScheduler();
      const presence = fakeScheduler();
      const logger = fakeLogger();

      const result = createUgInterop(page.document, {
        scheduler: position.scheduler,
        presenceScheduler: presence.scheduler,
        logger,
      });
      if (!result.ok) throw new Error(result.reason);

      result.interop.setSynthMuted(true);

      expect(page.setPartVolume).not.toHaveBeenCalled();
      expect(
        logger.warnings.some((w) => w.includes('not a valid PartRosterBridge')),
      ).toBe(true);
    });

    it('R26: a bridge whose withdrawOwnWrite throws does not abort mute() mid-mix — every part is still attempted', () => {
      const page = fakePage();
      page.setPartVolume.mockImplementation(() => {
        throw new Error('engine boom');
      });
      const hostileBridge: PartRosterBridge = {
        getRoster: () =>
          new Map([
            [0, 1.0],
            [1, 0.8],
          ]),
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {
          throw new Error('hostile withdrawOwnWrite');
        },
        onExternalChange: () => () => {},
      };
      const logger = fakeLogger();
      const { result } = setupInterop(page, {
        partRosterSource: hostileBridge,
        logger,
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.setSynthMuted(true)).not.toThrow();

      // Both parts were attempted — a mid-mix abort (the pre-fix behaviour) would stop after part 0.
      expect(page.setPartVolume).toHaveBeenCalledWith(0, 0);
      expect(page.setPartVolume).toHaveBeenCalledWith(1, 0);
      expect(
        logger.warnings.some(
          (w) => w.includes('withdrawOwnWrite') && w.includes('threw'),
        ),
      ).toBe(true);
    });

    it('R26: a bridge whose onExternalChange throws at construction does not make attach() fatal', () => {
      const page = fakePage();
      const hostileBridge: PartRosterBridge = {
        getRoster: () => new Map([[0, 1.0]]),
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => {
          throw new Error('hostile onExternalChange');
        },
      };
      const logger = fakeLogger();

      const { result } = setupInterop(page, {
        partRosterSource: hostileBridge,
        logger,
      });

      // A throwing onExternalChange must not take transport/position/seek down with it — B2's rule
      // ("a present-but-malformed value is treated exactly like an absent one") applied to behaviour.
      expect(result.ok).toBe(true);
      expect(
        logger.warnings.some(
          (w) => w.includes('onExternalChange') && w.includes('threw'),
        ),
      ).toBe(true);
    });

    it('R26: a bridge whose getRoster throws does not stop it from being wired — muting is unavailable, reported, and nothing else breaks', () => {
      const page = fakePage();
      const hostileBridge: PartRosterBridge = {
        getRoster: () => {
          throw new Error('hostile getRoster');
        },
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => () => {},
      };
      const logger = fakeLogger();
      const { result } = setupInterop(page, {
        partRosterSource: hostileBridge,
        logger,
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.setSynthMuted(true)).not.toThrow();

      expect(page.setPartVolume).not.toHaveBeenCalled();
      expect(
        logger.warnings.some(
          (w) => w.includes('getRoster') && w.includes('threw'),
        ),
      ).toBe(true);
    });

    it('R25: wires withdrawOwnWrite through to the part-roster bridge, end to end — a no-op wire would leave the withdrawn value misattributed', () => {
      // R25 (block 3F round 3): the sibling wires (expectOwnWrite, onExternalChange) are pinned, but
      // `withdrawOwnWrite: (part, volume) => partRosterSource?.withdrawOwnWrite(part, volume)` was
      // not — no-op'ing it left every other test green while disconnecting R24 from the real interop.
      const { bridge, tracker } = fakePartRosterBridge(DEFAULT_ROSTER_SEED);
      const page = fakePage();
      let throwOnce = true;
      page.setPartVolume.mockImplementation(() => {
        if (throwOnce) {
          throwOnce = false;
          throw new Error('engine boom');
        }
      });
      const { result } = setupInterop(page, { partRosterSource: bridge });
      if (!result.ok) throw new Error(result.reason);

      result.interop.setSynthMuted(true); // expectOwnWrite(0, 0) queued, setPartVolume(0, 0) throws

      // A genuine engine emission for the exact value (0) the failed write attempted. Without the
      // withdrawal reaching the real tracker through create-ug-interop's wire, this is indistinguishable
      // from the (never-sent) echo and gets swallowed — the baseline would stay at 1.0 instead.
      tracker.applyUpdate(0, 0);

      expect(tracker.getRoster()?.get(0)).toBe(0);
    });

    it('a getRoster() that throws does not stop the presence loop — xtz-api-unreachable detection keeps running', () => {
      const page = fakePage();
      const throwingBridge: PartRosterBridge = {
        getRoster: () => {
          throw new Error('tampered bridge boom');
        },
        expectOwnWrite: vi.fn(),
        withdrawOwnWrite: vi.fn(),
        onExternalChange: () => () => {},
      };
      const { result, presence, logger } = setupInterop(page, {
        partRosterSource: throwingBridge,
      });
      if (!result.ok) throw new Error(result.reason);
      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      expect(() => presence.tick()).not.toThrow();
      expect(logger.warnings.some((w) => w.includes('threw'))).toBe(true);

      // A second tick proves the loop is still alive, not merely that the first call survived.
      page.setScanFindsHost(false);
      presence.tick();
      expect(
        failures.some(
          (f) => (f as { kind: string }).kind === 'xtz-api-unreachable',
        ),
      ).toBe(true);
    });

    it('R28: window.__tabspotPartRoster being a throwing getter does not make createUgInterop attach-fatal', () => {
      const page = fakePage();
      vi.stubGlobal('window', {
        get __tabspotPartRoster(): unknown {
          throw new Error('window access boom');
        },
      });
      const logger = fakeLogger();

      const result = createUgInterop(page.document, {
        scheduler: fakeScheduler().scheduler,
        presenceScheduler: fakeScheduler().scheduler,
        logger,
      });

      expect(result.ok).toBe(true);
      expect(
        logger.warnings.some(
          (w) => w.includes('__tabspotPartRoster') && w.includes('read'),
        ),
      ).toBe(true);
    });

    it("R28: a member throwing during isPartRosterBridge's shape check does not make createUgInterop attach-fatal", () => {
      const page = fakePage();
      vi.stubGlobal('window', {
        __tabspotPartRoster: {
          get getRoster(): unknown {
            throw new Error('access boom');
          },
          expectOwnWrite: () => {},
          withdrawOwnWrite: () => {},
          onExternalChange: () => () => {},
        },
      });
      const logger = fakeLogger();

      const result = createUgInterop(page.document, {
        scheduler: fakeScheduler().scheduler,
        presenceScheduler: fakeScheduler().scheduler,
        logger,
      });

      expect(result.ok).toBe(true);
      expect(
        logger.warnings.some(
          (w) => w.includes('__tabspotPartRoster') && w.includes('validated'),
        ),
      ).toBe(true);
    });
  });

  describe("R30 — round 6: getRoster()'s return is converted, not merely guarded, before setSynthMuted acts on it", () => {
    function hostileGetRosterBridge(returnValue: unknown): PartRosterBridge {
      return {
        getRoster: () =>
          returnValue as ReturnType<PartRosterBridge['getRoster']>,
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => () => {},
      };
    }

    it.each([
      ['C1 non-iterable object', { size: 2 }],
      ['C2 empty array', []],
      ['C3 string', 'roster'],
      ['C4 null', null],
    ] as const)(
      '%s: setSynthMuted(true) does not throw and writes nothing',
      (_label, returnValue) => {
        const page = fakePage();
        const logger = fakeLogger();
        const { result } = setupInterop(page, {
          partRosterSource: hostileGetRosterBridge(returnValue),
          logger,
        });
        if (!result.ok) throw new Error(result.reason);

        expect(() => result.interop.setSynthMuted(true)).not.toThrow();

        expect(page.setPartVolume).not.toHaveBeenCalled();
        expect(logger.warnings.length).toBeGreaterThan(0);
      },
    );

    it('C5 a Map with a throwing size getter: setSynthMuted(true) does not throw, and the mute proceeds — iteration never reads size', () => {
      const page = fakePage();
      const hostileRoster = new Map([[0, 1.0]]);
      Object.defineProperty(hostileRoster, 'size', {
        get(): number {
          throw new Error('size boom');
        },
      });
      const { result } = setupInterop(page, {
        partRosterSource: hostileGetRosterBridge(hostileRoster),
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.setSynthMuted(true)).not.toThrow();

      expect(page.setPartVolume).toHaveBeenCalledWith(0, 0);
    });

    it('C6 an object whose Symbol.iterator throws: setSynthMuted(true) does not throw', () => {
      const page = fakePage();
      const logger = fakeLogger();
      const hostileRoster = {
        [Symbol.iterator]() {
          throw new Error('iter boom');
        },
      };
      const { result } = setupInterop(page, {
        partRosterSource: hostileGetRosterBridge(hostileRoster),
        logger,
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.setSynthMuted(true)).not.toThrow();

      expect(page.setPartVolume).not.toHaveBeenCalled();
      expect(logger.warnings.length).toBeGreaterThan(0);
    });

    it('C7 an iterator yielding garbage entries: setSynthMuted(true) does not throw', () => {
      const page = fakePage();
      const logger = fakeLogger();
      const hostileRoster = {
        [Symbol.iterator]() {
          let done = false;
          return {
            next: () => {
              if (done) {
                return { value: undefined, done: true };
              }
              done = true;
              return { value: 'garbage', done: false };
            },
          };
        },
      };
      const { result } = setupInterop(page, {
        partRosterSource: hostileGetRosterBridge(hostileRoster),
        logger,
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.setSynthMuted(true)).not.toThrow();

      expect(page.setPartVolume).not.toHaveBeenCalled();
      expect(logger.warnings.length).toBeGreaterThan(0);
    });

    it('C8 a real Map (control): setSynthMuted(true) mutes normally', () => {
      const page = fakePage();
      const { result } = setupInterop(page, {
        partRosterSource: hostileGetRosterBridge(
          new Map([
            [0, 1.0],
            [1, 0.8],
          ]),
        ),
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.setSynthMuted(true)).not.toThrow();

      expect(page.setPartVolume).toHaveBeenCalledWith(0, 0);
      expect(page.setPartVolume).toHaveBeenCalledWith(1, 0);
    });

    it('N22(c): checkMuteCallbackAvailability converts getRoster()\'s return too — a hostile shape must not read as "roster captured" and suppress mute-callback-unavailable', () => {
      const page = fakePage();
      const logger = fakeLogger();
      const { result, presence } = setupInterop(page, {
        partRosterSource: hostileGetRosterBridge({ size: 2 }),
        logger,
      });
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();

      expect(failures).toEqual([
        {
          kind: 'mute-callback-unavailable',
          reason:
            'no part roster has been captured yet (onScoreLoaded not observed for this page load); muting is unavailable until it is',
        },
      ]);
    });
  });

  describe('R27/R29 — round 5: the boundary covers what onExternalChange returns, and dispose() unhooks regardless', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('a bridge whose onExternalChange returns a throwing Unsubscribe does not make dispose() throw, and the unhook loop still runs', () => {
      const page = fakePage();
      const originalStatusCallback = page.wasmModule.onPlaybackStatusChanged;
      const hostileBridge: PartRosterBridge = {
        getRoster: () => new Map([[0, 1.0]]),
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => () => {
          throw new Error('unsub boom');
        },
      };
      const logger = fakeLogger();
      const { result } = setupInterop(page, {
        partRosterSource: hostileBridge,
        logger,
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.dispose()).not.toThrow();
      // The unhook loop ran despite the throwing unsubscribe: UG's own original callback is back,
      // not left as TabSpot's wrapper (this is exactly what round 4 measured as "hooks still
      // installed after dispose: true").
      expect(page.wasmModule.onPlaybackStatusChanged).toBe(
        originalStatusCallback,
      );
    });

    it('a bridge whose onExternalChange returns a non-function Unsubscribe does not throw when dispose() calls it', () => {
      const page = fakePage();
      const hostileBridge: PartRosterBridge = {
        getRoster: () => new Map([[0, 1.0]]),
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => 42 as unknown as () => void,
      };
      const { result } = setupInterop(page, {
        partRosterSource: hostileBridge,
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.dispose()).not.toThrow();
    });

    it('R27: dispose() unhooks the WASM callbacks even when an earlier teardown step throws', () => {
      const page = fakePage();
      const position = fakeScheduler();
      const presence = fakeScheduler();
      const logger = fakeLogger();
      const bridge = fakePartRosterBridge(DEFAULT_ROSTER_SEED).bridge;
      const originalStatusCallback = page.wasmModule.onPlaybackStatusChanged;

      const result = createUgInterop(page.document, {
        scheduler: position.scheduler,
        presenceScheduler: presence.scheduler,
        logger,
        partRosterSource: bridge,
      });
      if (!result.ok) throw new Error(result.reason);
      page.fireTransport(0); // Play — starts positionPollLoop so stop() has a handle to clear
      // Simulate an earlier dispose step throwing (round 5's general defence, not tied to any one
      // cause): positionPollLoop.stop() -> scheduler.clearInterval() throws.
      (
        position.scheduler.clearInterval as ReturnType<typeof vi.fn>
      ).mockImplementation(() => {
        throw new Error('clearInterval boom');
      });

      expect(() => result.interop.dispose()).not.toThrow();

      // The unhook loop ran anyway: UG's original callback is restored, not left as TabSpot's wrapper.
      expect(page.wasmModule.onPlaybackStatusChanged).toBe(
        originalStatusCallback,
      );
      expect(
        logger.warnings.some(
          (w) => w.includes('dispose()') && w.includes('threw'),
        ),
      ).toBe(true);
    });

    it('R29: dispose() unsubscribes muteController from onExternalChange — dropping muteController.dispose() would leave it subscribed', () => {
      let subscriberCount = 0;
      const countingBridge: PartRosterBridge = {
        getRoster: () =>
          new Map([
            [0, 1.0],
            [1, 0.8],
          ]),
        expectOwnWrite: () => {},
        withdrawOwnWrite: () => {},
        onExternalChange: () => {
          subscriberCount += 1;
          return () => {
            subscriberCount -= 1;
          };
        },
      };
      const page = fakePage();
      const { result } = setupInterop(page, {
        partRosterSource: countingBridge,
      });
      if (!result.ok) throw new Error(result.reason);
      expect(subscriberCount).toBe(1);

      result.interop.dispose();

      expect(subscriberCount).toBe(0);
    });
  });

  describe('N3 — the receiver binding on the xtzApi controls', () => {
    it('setSynthMuted does not throw against a real class instance whose methods read `this`', () => {
      // Round-1 fakes were all plain objects, so an unbound `setPartVolume.call` regression (dropping
      // `.call(xtzApi, …)`) survived the whole suite. A class instance's methods genuinely need `this`.
      class FakeXtzApi {
        _xtzMainWasmModule = {
          onPlaybackStatusChanged: vi.fn(),
          onPlaybackPositionChanged: vi.fn(),
          onPlaybackSecondResponse: vi.fn(),
        };
        private vols = new Map<number, number>([
          [0, 1.0],
          [1, 0.8],
        ]);
        requestPlaybackSecond(): void {
          this._xtzMainWasmModule.onPlaybackSecondResponse(0);
        }
        setPartVolume(part: number, volume: number): void {
          this.vols.set(part, volume); // throws if called unbound (`this` undefined)
        }
        setPlayPositionByTime(): void {}
        getVolume(part: number): number | undefined {
          return this.vols.get(part);
        }
      }
      const xtzApi = new FakeXtzApi();
      const host = { __k: [{ __c: { xtzApi } }] };
      const document = {
        querySelectorAll: vi.fn(() => [host]),
      } as unknown as Document;
      const { bridge } = fakePartRosterBridge(DEFAULT_ROSTER_SEED);

      const result = createUgInterop(document, {
        logger: fakeLogger(),
        partRosterSource: bridge,
      });
      if (!result.ok) throw new Error(result.reason);

      expect(() => result.interop.setSynthMuted(true)).not.toThrow();
      expect(xtzApi.getVolume(0)).toBe(0);
      expect(xtzApi.getVolume(1)).toBe(0);
    });
  });

  describe('D2 — position-event arity warning', () => {
    it('warns once, naming expected vs observed, when the arity is not 6 — not once per event', () => {
      const page = fakePage();
      const logger = fakeLogger();
      const { result } = setupInterop(page, { logger });
      if (!result.ok) throw new Error(result.reason);

      page.firePosition([1, 0, 0, 1]); // 4 args, decodes fine, but not the measured arity
      page.firePosition([2, 0, 0, 1]);
      page.firePosition([3, 0, 0, 1]);

      const arityWarnings = logger.warnings.filter((w) =>
        w.includes('expected 6'),
      );
      expect(arityWarnings).toEqual([
        'onPlaybackPositionChanged: expected 6 arguments, observed 4',
      ]);
    });

    it('does not warn when arity is the measured 6', () => {
      const page = fakePage();
      const logger = fakeLogger();
      const { result } = setupInterop(page, { logger });
      if (!result.ok) throw new Error(result.reason);

      page.firePosition([59.396, 147.64, 0, 18, 202, 5]);

      expect(logger.warnings.some((w) => w.includes('expected 6'))).toBe(false);
    });

    it('warns again on a fresh mismatch after a measured-arity event cleared the flag (finding 6)', () => {
      const page = fakePage();
      const logger = fakeLogger();
      const { result } = setupInterop(page, { logger });
      if (!result.ok) throw new Error(result.reason);

      page.firePosition([1, 0, 0, 1]); // arity 4 — warns
      page.firePosition([59.396, 147.64, 0, 18, 202, 5]); // arity 6 — clears the flag
      page.firePosition([2, 0, 0, 1]); // arity 4 again — must warn again

      const arityWarnings = logger.warnings.filter((w) =>
        w.includes('expected 6'),
      );
      expect(arityWarnings).toEqual([
        'onPlaybackPositionChanged: expected 6 arguments, observed 4',
        'onPlaybackPositionChanged: expected 6 arguments, observed 4',
      ]);
    });
  });

  describe('D3 — post-attach symptom detection, via onFailure', () => {
    it('notifies xtz-api-unreachable, with a pinned reason, when a fresh scan no longer finds the attached xtzApi, once per episode', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0); // Play — presence probe runs regardless, but keep parity with prior runs
      presence.tick(); // still reachable
      expect(failures).toEqual([]);

      page.setScanFindsHost(false);
      presence.tick();
      presence.tick();
      presence.tick();

      expect(failures).toEqual([
        {
          kind: 'xtz-api-unreachable',
          reason:
            'a fresh scan no longer reaches xtzApi: scanned 1 elements; none carried an own __k (Preact children) — UG may not have rendered yet, or has changed its renderer',
        },
      ]);

      page.setScanFindsHost(true);
      presence.tick(); // recovers — clears the notified flag

      page.setScanFindsHost(false);
      presence.tick(); // a fresh episode

      expect(failures).toHaveLength(2);
    });

    it('notifies xtz-api-unreachable, with a pinned reason, when a fresh scan finds a DIFFERENT xtzApi than attach() hooked (finding 3)', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();
      expect(failures).toEqual([]);

      page.setScanFindsDifferentApi(true);
      presence.tick();

      expect(failures).toEqual([
        {
          kind: 'xtz-api-unreachable',
          reason:
            'a fresh scan found an xtzApi that is not the object attach() hooked',
        },
      ]);
    });

    it('notifies hook-uninstalled when module[name] is no longer the wrapper attach() installed, once per episode', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      position.tick();
      expect(failures).toEqual([]);

      // Something else on the page re-hooks the slot TabSpot installed.
      page.wasmModule.onPlaybackPositionChanged = () => {};
      position.tick();
      position.tick();

      expect(failures).toEqual([
        {
          kind: 'hook-uninstalled',
          reason:
            '_xtzMainWasmModule.onPlaybackPositionChanged is no longer the wrapper attach() installed',
        },
      ]);
    });

    it('resets hook-uninstalled after recovery, so a fresh break notifies again', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      const originalWrapped = page.wasmModule.onPlaybackPositionChanged;
      position.tick();
      expect(failures).toEqual([]);

      page.wasmModule.onPlaybackPositionChanged = () => {};
      position.tick();
      expect(failures).toHaveLength(1);

      page.wasmModule.onPlaybackPositionChanged = originalWrapped;
      position.tick(); // recovers — clears the notified flag
      expect(failures).toHaveLength(1);

      page.wasmModule.onPlaybackPositionChanged = () => {};
      position.tick();
      expect(failures).toHaveLength(2);
    });

    it('escalates pull-unresponsive only after N consecutive unanswered polls, with a pinned reason, not on the first', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      page.setPullResponsive(false);

      for (let i = 0; i < 7; i++) {
        position.tick();
      }
      expect(failures).toEqual([]); // not yet escalated

      position.tick(); // the 8th consecutive miss

      expect(failures).toEqual([
        {
          kind: 'pull-unresponsive',
          reason:
            'requestPlaybackSecond() produced no synchronous onPlaybackSecondResponse for 8 consecutive polls',
        },
      ]);

      position.tick(); // still unresponsive — must not notify again per tick
      expect(failures).toHaveLength(1);
    });

    it('stops warning per tick once pull-unresponsive is notified — round-1 nit 9, not 4Hz forever', () => {
      const page = fakePage();
      const logger = fakeLogger();
      const { result, position } = setupInterop(page, { logger });
      if (!result.ok) throw new Error(result.reason);

      page.fireTransport(0);
      page.setPullResponsive(false);

      for (let i = 0; i < 8; i++) {
        position.tick(); // escalates on the 8th
      }
      const warningsAtEscalation = logger.warnings.filter((w) =>
        w.includes('no synchronous onPlaybackSecondResponse'),
      ).length;
      expect(warningsAtEscalation).toBeGreaterThan(0);

      for (let i = 0; i < 20; i++) {
        position.tick(); // stays unresponsive for a long time after notifying
      }

      const warningsAfterManyMoreTicks = logger.warnings.filter((w) =>
        w.includes('no synchronous onPlaybackSecondResponse'),
      ).length;
      expect(warningsAfterManyMoreTicks).toBe(warningsAtEscalation);
    });

    it('resets the pull-unresponsive counter on a good pull, so an isolated miss never escalates (finding 4)', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      // 7 consecutive misses (below the threshold of 8), then one good pull, then 7 more misses — 14
      // misses total, but never 8 *consecutive*. A test that stayed under 8 throughout, as the round-1
      // version did, cannot distinguish this from the reset being deleted entirely.
      page.setPullResponsive(false);
      for (let i = 0; i < 7; i++) {
        position.tick();
      }
      page.setPullResponsive(true);
      position.tick(); // resets the counter
      page.setPullResponsive(false);
      for (let i = 0; i < 7; i++) {
        position.tick();
      }

      expect(failures).toEqual([]);
    });

    it('resets pull-unresponsive after a good pull, so a fresh sustained stall notifies again', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      page.setPullResponsive(false);
      for (let i = 0; i < 8; i++) {
        position.tick();
      }
      expect(failures).toHaveLength(1);

      page.setPullResponsive(true);
      position.tick(); // recovers — clears both the counter and the notified flag

      page.setPullResponsive(false);
      for (let i = 0; i < 8; i++) {
        position.tick();
      }

      expect(failures).toHaveLength(2);
    });

    it('isolates onFailure listeners from each other — a throwing listener does not stop the rest', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const secondListenerCalls: unknown[] = [];
      result.interop.onFailure(() => {
        throw new Error('first listener throws');
      });
      result.interop.onFailure((failure) => secondListenerCalls.push(failure));

      page.fireTransport(0);
      page.setScanFindsHost(false);

      expect(() => presence.tick()).not.toThrow();
      expect(secondListenerCalls).toHaveLength(1);
    });

    it("a throwing onFailure listener does not break UG's own callback chain", () => {
      const page = fakePage();
      const ugOwnHandler = vi.fn();
      page.wasmModule.onPlaybackStatusChanged = ugOwnHandler;
      const { result } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      result.interop.onFailure(() => {
        throw new Error('failure listener throws');
      });

      expect(() => page.fireTransport(0)).not.toThrow();
      expect(ugOwnHandler).toHaveBeenCalledWith(0);
    });

    it('dispose() clears failure listeners — a symptom detected after dispose reaches no one', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      result.interop.dispose();

      page.setScanFindsHost(false);
      expect(() => presence.tick()).not.toThrow();

      expect(failures).toEqual([]);
    });

    it('a throw from the reachability probe does not take the presence loop down (medium 2)', () => {
      const page = fakePage();
      const { result, presence, logger } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      vi.mocked(page.document.querySelectorAll).mockImplementationOnce(() => {
        throw new Error('boom');
      });

      expect(() => presence.tick()).not.toThrow();
      expect(
        logger.warnings.some((w) =>
          w.includes('xtz-api-unreachable probe threw'),
        ),
      ).toBe(true);

      // The presence loop itself is still alive: a later, non-throwing tick still runs normally.
      expect(() => presence.tick()).not.toThrow();
    });

    it('a throw from the hook-uninstalled probe does not silently end position tracking (medium 2)', () => {
      const page = fakePage();
      const { result, position, logger } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const updates: unknown[] = [];
      result.interop.onPositionUpdate((update) => updates.push(update));

      page.fireTransport(0);
      Object.defineProperty(page.wasmModule, 'onPlaybackPositionChanged', {
        configurable: true,
        get(): never {
          throw new Error('boom');
        },
      });

      expect(() => position.tick()).not.toThrow();
      expect(
        logger.warnings.some((w) => w.includes('hook-uninstalled probe threw')),
      ).toBe(true);

      // Position tracking is still alive: a pull-sourced rewind after the throwing tick still reaches
      // the caller, proving the poll loop itself was never stopped by the probe's throw.
      Object.defineProperty(page.wasmModule, 'onPlaybackPositionChanged', {
        configurable: true,
        value: () => {},
      });
      page.setPullResponse(60);
      position.tick();
      page.setPullResponse(2);
      position.tick();

      expect(updates).toEqual([
        {
          kind: 'rewind',
          sample: { source: 'pull', elapsedSeconds: 2 },
          fromSeconds: 60,
        },
      ]);
    });
  });

  describe('episode state does not survive a pause/play cycle (medium 1)', () => {
    it('resets the pull-failure counter across a pause, so misses from before the pause never combine with misses after', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      page.setPullResponsive(false);
      for (let i = 0; i < 5; i++) {
        position.tick(); // 5 misses, below the threshold of 8
      }

      page.fireTransport(1); // Pause
      page.fireTransport(0); // Play again

      for (let i = 0; i < 5; i++) {
        position.tick(); // another 5 misses — 10 total if the counter carried over, still 8+
      }

      expect(failures).toEqual([]);
    });

    it('resets pullUnresponsiveNotified across a pause, so a fresh stall after resuming notifies again', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      page.setPullResponsive(false);
      for (let i = 0; i < 8; i++) {
        position.tick();
      }
      expect(failures).toHaveLength(1);

      page.fireTransport(1); // Pause — resets the counter and the notified flag
      page.fireTransport(0); // Play again

      page.setPullResponsive(false); // still unresponsive after resuming
      for (let i = 0; i < 8; i++) {
        position.tick();
      }

      expect(failures).toHaveLength(2);
    });

    it('resets hookUninstalledNotified across a pause, so an unchanged break notifies again after resuming', () => {
      const page = fakePage();
      const { result, position } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      page.wasmModule.onPlaybackPositionChanged = () => {}; // broken, and stays broken throughout
      position.tick();
      expect(failures).toHaveLength(1);

      page.fireTransport(1); // Pause — resets the notified flag; the break itself is untouched
      page.fireTransport(0); // Play again

      position.tick(); // still broken — must notify again, since the flag was reset

      expect(failures).toHaveLength(2);
    });

    it('does NOT reset xtzApiUnreachableNotified across a pause — its episode follows the probe, not the transport (block 3.5 round 3 ruling, replaces the round-2 pin)', () => {
      const page = fakePage();
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      page.fireTransport(0);
      page.setScanFindsHost(false); // stays unreachable throughout
      presence.tick();
      expect(failures).toHaveLength(1);

      page.fireTransport(1); // Pause — must NOT clear xtzApiUnreachableNotified
      page.fireTransport(0); // Play again

      presence.tick(); // still the same unreachable condition — must not re-notify

      expect(failures).toHaveLength(1);

      page.setScanFindsHost(true);
      presence.tick(); // recovers — this is what actually clears the notified flag

      page.setScanFindsHost(false);
      presence.tick(); // a genuinely fresh episode of the condition

      expect(failures).toHaveLength(2);
    });
  });
});
