import { describe, expect, it, vi } from 'vitest';
import { createUgInterop } from './create-ug-interop.ts';
import type { Logger } from './logger.ts';
import type { PollScheduler } from './poll-loop.ts';

interface WasmModuleStub {
  onPlaybackStatusChanged?: (...args: unknown[]) => void;
  onPlaybackPositionChanged?: (...args: unknown[]) => void;
  onPlaybackSecondResponse?: (...args: unknown[]) => void;
  onGeneralAudioStateChanged?: (...args: unknown[]) => void;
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
 * the live engine was measured to: `requestPlaybackSecond()` and `setGeneralVolume()` synchronously
 * invoke the corresponding callback on the wasm module, exactly as `onPlaybackSecondResponse` and
 * `onGeneralAudioStateChanged` were measured to fire live. Other, unrelated elements are mixed into
 * the scan so the fake exercises the same "scan finds the one that matters" path the live page does.
 */
function fakePage(
  overrides: {
    omitCallback?: keyof WasmModuleStub;
    wrongTypeCallback?: keyof WasmModuleStub;
    omitXtzApiControl?:
      | 'requestPlaybackSecond'
      | 'setGeneralVolume'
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
  let currentVolume = 0.8;
  let pullResponsive = true;

  const xtzApi = {
    _xtzMainWasmModule: wasmModule,
    requestPlaybackSecond: vi.fn(() => {
      if (pullResponsive) {
        wasmModule.onPlaybackSecondResponse?.(pullResponse);
      }
    }),
    setGeneralVolume: vi.fn((volume: number) => {
      currentVolume = volume;
      wasmModule.onGeneralAudioStateChanged?.(volume, 0, 0);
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
    getVolume: () => currentVolume,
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
function setupInterop(
  page: ReturnType<typeof fakePage>,
  overrides: { logger?: Logger & { warnings: string[] } } = {},
) {
  const position = fakeScheduler();
  const presence = fakeScheduler();
  const logger = overrides.logger ?? fakeLogger();
  const result = createUgInterop(page.document, {
    scheduler: position.scheduler,
    presenceScheduler: presence.scheduler,
    logger,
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

  it('mutes and restores the synth through setSynthMuted, verified via onGeneralAudioStateChanged', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    // UG reports its own starting volume once, as the controller observed it live (DEVLOG.md: fired
    // `[0.8, 0, 0]`) — restore() can only recover a volume the controller actually saw.
    page.wasmModule.onGeneralAudioStateChanged?.(0.8, 0, 0);

    result.interop.setSynthMuted(true);
    expect(page.getVolume()).toBe(0);

    result.interop.setSynthMuted(false);
    expect(page.getVolume()).toBe(0.8);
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

  it('dispose() restores the synth if it was left muted — a mute must not outlive the interop', () => {
    const page = fakePage();
    const { result } = setupInterop(page);
    if (!result.ok) throw new Error(result.reason);

    page.wasmModule.onGeneralAudioStateChanged?.(0.8, 0, 0);
    result.interop.setSynthMuted(true);
    expect(page.getVolume()).toBe(0);

    result.interop.dispose();

    expect(page.getVolume()).toBe(0.8);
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
      expect(result.reason).not.toContain('setGeneralVolume');
    });

    it('attaches successfully when onGeneralAudioStateChanged is missing — decoupled, block 3.5 round 2', () => {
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

  describe('D1 decoupled — mute-callback-unavailable, via onFailure', () => {
    it('reports mute-callback-unavailable, with a pinned reason, when onGeneralAudioStateChanged is missing', () => {
      const page = fakePage({ omitCallback: 'onGeneralAudioStateChanged' });
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();

      expect(failures).toEqual([
        {
          kind: 'mute-callback-unavailable',
          reason:
            '_xtzMainWasmModule has no own onGeneralAudioStateChanged; muting is unavailable for this session',
        },
      ]);
    });

    it('reports mute-callback-unavailable, distinctly, when onGeneralAudioStateChanged is present but not a function', () => {
      const page = fakePage({
        wrongTypeCallback: 'onGeneralAudioStateChanged',
      });
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();

      expect(failures).toEqual([
        {
          kind: 'mute-callback-unavailable',
          reason:
            '_xtzMainWasmModule has own onGeneralAudioStateChanged, but it is not a function (got string); muting is unavailable for this session',
        },
      ]);
    });

    it('never reports mute-callback-unavailable when the callback is present and correct', () => {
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

    it('reports mute-callback-unavailable only once, across many presence ticks', () => {
      const page = fakePage({ omitCallback: 'onGeneralAudioStateChanged' });
      const { result, presence } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      const failures: unknown[] = [];
      result.interop.onFailure((failure) => failures.push(failure));

      presence.tick();
      presence.tick();
      presence.tick();

      expect(failures).toHaveLength(1);
    });

    it('never hooks onGeneralAudioStateChanged when it is missing — blocker, block 3.5 round 3', () => {
      // Verified live against the real module (round-2 re-audit): before this fix, attach() added a
      // callback name UG never defined, and it stayed added after dispose() — on an object whose
      // function-pointer table looks names up dynamically at call time.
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

    it('never hooks onGeneralAudioStateChanged when it is present but not a function', () => {
      // Before this fix, dispose() restored `undefined`, destroying UG's original (non-function)
      // value unrecoverably — attach()/dispose() must leave it exactly as found.
      const page = fakePage({
        wrongTypeCallback: 'onGeneralAudioStateChanged',
      });
      const { result } = setupInterop(page);
      if (!result.ok) throw new Error(result.reason);

      expect(page.wasmModule.onGeneralAudioStateChanged).toBe('not a function');

      result.interop.dispose();

      expect(page.wasmModule.onGeneralAudioStateChanged).toBe('not a function');
    });

    it('reports the same mute-callback-unavailable reason across a fresh attach on the same module (diagnostic no longer degrades)', () => {
      const page = fakePage({ omitCallback: 'onGeneralAudioStateChanged' });
      const first = setupInterop(page);
      if (!first.result.ok) throw new Error(first.result.reason);
      const firstFailures: unknown[] = [];
      first.result.interop.onFailure((failure) => firstFailures.push(failure));
      first.presence.tick();
      first.result.interop.dispose();

      const second = setupInterop(page);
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
            '_xtzMainWasmModule has no own onGeneralAudioStateChanged; muting is unavailable for this session',
        },
      ]);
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
