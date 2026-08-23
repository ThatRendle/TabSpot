import { describe, expect, it, vi } from 'vitest';
import type { Logger } from './logger.ts';
import {
  describeCallbackIssue,
  getWasmModule,
  hookWasmCallback,
  validateWasmCallbacks,
  type WasmModule,
} from './xtz-hooks.ts';

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return { warnings, warn: vi.fn((message: string) => warnings.push(message)) };
}

describe('getWasmModule', () => {
  it('fails when xtzApi has no own _xtzMainWasmModule', () => {
    const result = getWasmModule({});

    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining('_xtzMainWasmModule'),
    });
  });

  it('fails when _xtzMainWasmModule is not an object', () => {
    const result = getWasmModule({ _xtzMainWasmModule: 'nope' });

    expect(result.ok).toBe(false);
  });

  it('returns the module object', () => {
    const module = { onPlaybackStatusChanged: () => {} };

    const result = getWasmModule({ _xtzMainWasmModule: module });

    expect(result).toEqual({ ok: true, module });
  });
});

describe('validateWasmCallbacks', () => {
  function fullModule(): WasmModule {
    return {
      onPlaybackStatusChanged: () => {},
      onPlaybackPositionChanged: () => {},
      onPlaybackSecondResponse: () => {},
      onGeneralAudioStateChanged: () => {},
    };
  }

  it('passes when the three fatal callbacks are own functions, even without onGeneralAudioStateChanged', () => {
    const module = fullModule();
    delete (module as Record<string, unknown>).onGeneralAudioStateChanged;

    expect(validateWasmCallbacks(module)).toEqual({ ok: true });
  });

  it('fails, naming the missing callback, when exactly one fatal callback is absent', () => {
    const module = fullModule();
    delete (module as Record<string, unknown>).onPlaybackSecondResponse;

    const result = validateWasmCallbacks(module);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('no own onPlaybackSecondResponse');
    expect(result.reason).not.toContain('onPlaybackStatusChanged is not');
  });

  it('names every missing fatal callback, not just the first, when several are absent', () => {
    const result = validateWasmCallbacks({
      onPlaybackStatusChanged: () => {},
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('no own onPlaybackPositionChanged');
    expect(result.reason).toContain('no own onPlaybackSecondResponse');
    expect(result.reason).not.toContain('onGeneralAudioStateChanged');
  });

  it('never fails attach over onGeneralAudioStateChanged alone — it is not in the fatal set (block 3.5, round 2)', () => {
    const module = fullModule();
    (module as Record<string, unknown>).onGeneralAudioStateChanged =
      'not a function';

    expect(validateWasmCallbacks(module)).toEqual({ ok: true });
  });

  it('enumerates what the module actually carries, so a rename is diagnosable', () => {
    const module = fullModule();
    delete (module as Record<string, unknown>).onPlaybackSecondResponse;

    const result = validateWasmCallbacks(module);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('it does have:');
    expect(result.reason).toContain('onPlaybackStatusChanged');
    expect(result.reason).toContain('onPlaybackPositionChanged');
    expect(result.reason).toContain('onGeneralAudioStateChanged');
  });

  it('fails a present-but-not-a-function member, distinctly from a missing one', () => {
    const module = fullModule();
    (module as Record<string, unknown>).onPlaybackSecondResponse =
      'not a function';

    const result = validateWasmCallbacks(module);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain(
      'own onPlaybackSecondResponse, but it is not a function (got string)',
    );
  });

  it('says so when the module has no own members at all', () => {
    const result = validateWasmCallbacks({});

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.reason).toContain('it has no own members at all');
  });
});

describe('describeCallbackIssue', () => {
  it('returns undefined when the named callback is an own function', () => {
    const module: WasmModule = { onGeneralAudioStateChanged: () => {} };

    expect(
      describeCallbackIssue(module, 'onGeneralAudioStateChanged'),
    ).toBeUndefined();
  });

  it('names a missing callback distinctly from a wrong-typed one', () => {
    expect(describeCallbackIssue({}, 'onGeneralAudioStateChanged')).toBe(
      'no own onGeneralAudioStateChanged',
    );
    expect(
      describeCallbackIssue(
        { onGeneralAudioStateChanged: 'nope' },
        'onGeneralAudioStateChanged',
      ),
    ).toBe(
      'own onGeneralAudioStateChanged, but it is not a function (got string)',
    );
  });
});

describe('hookWasmCallback', () => {
  it('calls onCall and forwards to the original callback', () => {
    const original = vi.fn((n: number) => n * 2);
    const module: WasmModule = { onPlaybackStatusChanged: original };
    const onCall = vi.fn();

    hookWasmCallback(module, 'onPlaybackStatusChanged', onCall, fakeLogger());
    const result = (module.onPlaybackStatusChanged as (n: number) => number)(1);

    expect(onCall).toHaveBeenCalledWith([1]);
    expect(original).toHaveBeenCalledWith(1);
    expect(result).toBe(2);
  });

  it('does not throw when the module had no prior callback at that name — and forwards nothing', () => {
    const module: WasmModule = {};
    const onCall = vi.fn();

    hookWasmCallback(module, 'onPlaybackStatusChanged', onCall, fakeLogger());
    (module.onPlaybackStatusChanged as (...args: unknown[]) => void)(0);

    expect(onCall).toHaveBeenCalledWith([0]);
  });

  it('intercepts calls made dynamically through the module object — the property lookup, not a captured reference', () => {
    // This is the load-bearing property distinguishing "hook the WASM module" from "hook the
    // component": the caller below looks up `module.onPlaybackStatusChanged` fresh on every call,
    // exactly as the WASM function-pointer table does, so the hook only intercepts if wrapping the
    // property is enough — no captured original reference makes this pass by accident.
    const module: WasmModule = { onPlaybackStatusChanged: () => {} };
    const onCall = vi.fn();
    function engineInvoke(args: unknown[]): void {
      (module.onPlaybackStatusChanged as (...a: unknown[]) => void)(...args);
    }

    hookWasmCallback(module, 'onPlaybackStatusChanged', onCall, fakeLogger());
    engineInvoke([1]);
    engineInvoke([0]);

    expect(onCall).toHaveBeenNthCalledWith(1, [1]);
    expect(onCall).toHaveBeenNthCalledWith(2, [0]);
  });

  it('restores the original callback on unsubscribe', () => {
    const original = () => 'original';
    const module: WasmModule = { onPlaybackStatusChanged: original };

    const unsubscribe = hookWasmCallback(
      module,
      'onPlaybackStatusChanged',
      () => {},
      fakeLogger(),
    );
    unsubscribe();

    expect(module.onPlaybackStatusChanged).toBe(original);
  });

  it('does not clobber a later hook when an earlier hook is unsubscribed out of order', () => {
    const original = vi.fn();
    const module: WasmModule = { onPlaybackStatusChanged: original };

    const unsubscribeFirst = hookWasmCallback(
      module,
      'onPlaybackStatusChanged',
      () => {},
      fakeLogger(),
    );
    const secondOnCall = vi.fn();
    hookWasmCallback(
      module,
      'onPlaybackStatusChanged',
      secondOnCall,
      fakeLogger(),
    );

    unsubscribeFirst();
    (module.onPlaybackStatusChanged as (...args: unknown[]) => void)();

    expect(secondOnCall).toHaveBeenCalledTimes(1);
  });

  it("forwards to UG's original callback even when onCall throws — blocker 1", () => {
    const original = vi.fn(() => 'ug-result');
    const module: WasmModule = { onPlaybackStatusChanged: original };
    const onCall = vi.fn(() => {
      throw new Error('listener boom');
    });

    hookWasmCallback(module, 'onPlaybackStatusChanged', onCall, fakeLogger());
    const result = (
      module.onPlaybackStatusChanged as (...args: unknown[]) => unknown
    )(1, 2);

    expect(original).toHaveBeenCalledWith(1, 2);
    expect(result).toBe('ug-result');
  });

  it('does not let onCall throwing escape the wrapped callback at all', () => {
    const module: WasmModule = { onPlaybackStatusChanged: () => {} };
    const onCall = vi.fn(() => {
      throw new Error('listener boom');
    });

    hookWasmCallback(module, 'onPlaybackStatusChanged', onCall, fakeLogger());

    expect(() =>
      (module.onPlaybackStatusChanged as (...args: unknown[]) => void)(),
    ).not.toThrow();
  });

  it('reports a throwing onCall through the logger', () => {
    const module: WasmModule = { onPlaybackStatusChanged: () => {} };
    const logger = fakeLogger();
    const onCall = vi.fn(() => {
      throw new Error('listener boom');
    });

    hookWasmCallback(module, 'onPlaybackStatusChanged', onCall, logger);
    (module.onPlaybackStatusChanged as (...args: unknown[]) => void)();

    expect(
      logger.warnings.some((w) => w.includes('onPlaybackStatusChanged')),
    ).toBe(true);
  });
});
