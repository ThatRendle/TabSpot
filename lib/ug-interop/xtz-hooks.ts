import type { Logger } from './logger.ts';
import type { Unsubscribe } from './types.ts';

/**
 * Hooking target, established live (DEVLOG.md, group 3 opening brief): the engine's callbacks are
 * passed *into* xtz at init inside an object literal, so it holds the original function references —
 * replacing a property on the *component* instance afterwards intercepts nothing. `_xtzMainWasmModule`
 * is different: its 30 callback properties are looked up dynamically by the WASM function-pointer
 * table at call time (`d.onX(...)`), so wrapping the property on that object *does* intercept.
 *
 * **Hook `_xtzMainWasmModule`, never the component.** A hook that installs without error and then
 * never fires is the signature of having hooked the wrong object.
 */
export type XtzCallbackName =
  | 'onPlaybackStatusChanged'
  | 'onPlaybackPositionChanged'
  | 'onPlaybackSecondResponse'
  | 'onGeneralAudioStateChanged';

export type WasmModule = Record<string, unknown>;

export type GetWasmModuleResult =
  | { readonly ok: true; readonly module: WasmModule }
  | { readonly ok: false; readonly reason: string };

function hasOwn(target: object, key: string): boolean {
  return Object.hasOwn(target, key);
}

export function getWasmModule(xtzApi: object): GetWasmModuleResult {
  if (!hasOwn(xtzApi, '_xtzMainWasmModule')) {
    return {
      ok: false,
      reason: 'xtzApi has no own _xtzMainWasmModule property',
    };
  }
  const module = (xtzApi as Record<string, unknown>)._xtzMainWasmModule;
  if (typeof module !== 'object' || module === null) {
    return { ok: false, reason: 'xtzApi._xtzMainWasmModule is not an object' };
  }
  return { ok: true, module: module as WasmModule };
}

/**
 * Wraps `module[name]` so `onCall` fires with the raw arguments, then forwards to whatever the
 * property held before — a plain function (UG's own callback) or nothing at all. Returns an
 * `Unsubscribe` that restores the property, but only if nothing else re-hooked it since — restoring
 * by identity rather than unconditionally protects a caller who hooks the same name twice.
 *
 * **`onCall` is isolated from UG's own callback (reviewer finding, block 3B, blocker 1).** A throwing
 * `onCall` is caught and reported through `logger`, then `originalFn` is still invoked — TabSpot must
 * never be the reason UG's own callback chain stops running. The alternative (call `onCall` after
 * forwarding) was considered and rejected: TabSpot should see the raw event before UG's own handler
 * has a chance to further mutate state from it, matching the order a live push/pull sequence was
 * measured in.
 */
export function hookWasmCallback(
  module: WasmModule,
  name: XtzCallbackName,
  onCall: (args: readonly unknown[]) => void,
  logger: Logger,
): Unsubscribe {
  const original = module[name];
  const originalFn =
    typeof original === 'function'
      ? (original as (...args: unknown[]) => unknown)
      : undefined;

  const wrapped = (...args: unknown[]): unknown => {
    try {
      onCall(args);
    } catch (error) {
      logger.warn(
        `hooked ${name} listener threw; forwarding to UG's own callback regardless`,
        error,
      );
    }
    return originalFn?.apply(module, args);
  };

  module[name] = wrapped;

  return () => {
    if (module[name] === wrapped) {
      module[name] = originalFn;
    }
  };
}
