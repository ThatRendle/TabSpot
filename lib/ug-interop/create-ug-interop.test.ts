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
function fakePage() {
  const wasmModule: WasmModuleStub = {};
  const setPlayPositionByTime = vi.fn();
  let pullResponse = 0;
  let currentVolume = 0.8;

  const xtzApi = {
    _xtzMainWasmModule: wasmModule,
    requestPlaybackSecond: vi.fn(() => {
      wasmModule.onPlaybackSecondResponse?.(pullResponse);
    }),
    setGeneralVolume: vi.fn((volume: number) => {
      currentVolume = volume;
      wasmModule.onGeneralAudioStateChanged?.(volume, 0, 0);
    }),
    setPlayPositionByTime,
  };

  const host = { __k: [{ __c: { xtzApi } }] };
  const document = {
    querySelectorAll: vi.fn(() => [
      { tagName: 'DIV', className: 'unrelated' },
      host,
      { tagName: 'SPAN', className: '' },
    ]),
  } as unknown as Document;

  return {
    document,
    wasmModule,
    setPlayPositionByTime,
    setPullResponse: (value: number) => {
      pullResponse = value;
    },
    getVolume: () => currentVolume,
    fireTransport: (signal: number) =>
      wasmModule.onPlaybackStatusChanged?.(signal),
    firePosition: (args: unknown[]) =>
      wasmModule.onPlaybackPositionChanged?.(...args),
  };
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
    const { scheduler, isRunning } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
    if (!result.ok) throw new Error(result.reason);

    page.fireTransport(0); // Play
    expect(isRunning()).toBe(true);

    page.fireTransport(1); // Pause
    expect(isRunning()).toBe(false);
  });

  it('resets the rewind watcher on every stop, so a rewind while paused is invisible rather than misfiring on the next start', () => {
    const page = fakePage();
    const { scheduler, tick } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
    if (!result.ok) throw new Error(result.reason);

    const updates: unknown[] = [];
    result.interop.onPositionUpdate((update) => updates.push(update));

    page.fireTransport(0); // Play
    page.setPullResponse(50);
    tick(); // watcher's baseline is now 50

    page.fireTransport(1); // Pause — resets the watcher

    page.fireTransport(0); // Play again — a fresh baseline
    page.setPullResponse(0); // UG's position after the pause, lower than 50, but not a rewind:
    tick(); // the watcher has no prior sample to compare against, per reset()

    expect(updates).toEqual([]); // no rewind reported — the gap belongs to the normal start path
  });

  it('reports a rewind detected by the poll (pull), separately from ordinary push-sourced advances', () => {
    const page = fakePage();
    const { scheduler, tick } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
    if (!result.ok) throw new Error(result.reason);

    const updates: unknown[] = [];
    result.interop.onPositionUpdate((update) => updates.push(update));

    page.fireTransport(0); // Play
    page.setPullResponse(60);
    tick();
    page.setPullResponse(2); // a backwards jump far larger than one poll interval
    tick();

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
    const { scheduler } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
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
    const { scheduler } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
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
    const { scheduler } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
    if (!result.ok) throw new Error(result.reason);

    result.interop.seekTo(42.5);

    expect(page.setPlayPositionByTime).toHaveBeenCalledWith(42.5);
  });

  it('dispose() stops the loop, unhooks the engine, and releases listeners', () => {
    const page = fakePage();
    const { scheduler, isRunning } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
    if (!result.ok) throw new Error(result.reason);

    const transportUpdates: unknown[] = [];
    result.interop.onTransportStateChange((state) =>
      transportUpdates.push(state),
    );
    page.fireTransport(0); // Play, so the loop is running before dispose
    expect(isRunning()).toBe(true);

    result.interop.dispose();

    expect(isRunning()).toBe(false);
    // Unhooked: the wasm module callback no longer reaches our listener.
    page.fireTransport(1);
    expect(transportUpdates).toEqual(['playing']);
  });

  it('dispose() restores the synth if it was left muted — a mute must not outlive the interop', () => {
    const page = fakePage();
    const { scheduler } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
    if (!result.ok) throw new Error(result.reason);

    page.wasmModule.onGeneralAudioStateChanged?.(0.8, 0, 0);
    result.interop.setSynthMuted(true);
    expect(page.getVolume()).toBe(0);

    result.interop.dispose();

    expect(page.getVolume()).toBe(0.8);
  });

  it('logs, rather than crashes, on an unrecognised transport signal — UG measured only 0 and 1', () => {
    const page = fakePage();
    const { scheduler } = fakeScheduler();
    const logger = fakeLogger();
    const result = createUgInterop(page.document, { scheduler, logger });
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
    const { scheduler } = fakeScheduler();
    const ugOwnHandler = vi.fn();
    // UG's own handler occupies the slot before TabSpot ever hooks it.
    page.wasmModule.onPlaybackStatusChanged = ugOwnHandler;

    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
    if (!result.ok) throw new Error(result.reason);

    result.interop.onTransportStateChange(() => {
      throw new Error('a throwing TabSpot listener');
    });

    expect(() => page.fireTransport(0)).not.toThrow();
    expect(ugOwnHandler).toHaveBeenCalledWith(0);
  });

  it('isolates onTransportStateChange listeners from each other — a throwing listener does not stop the rest', () => {
    const page = fakePage();
    const { scheduler } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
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
    const { scheduler } = fakeScheduler();
    const result = createUgInterop(page.document, {
      scheduler,
      logger: fakeLogger(),
    });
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
});
