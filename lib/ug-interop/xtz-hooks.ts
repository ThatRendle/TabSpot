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
  | 'onGeneralAudioStateChanged'
  | 'onScoreLoaded'
  | 'onPartAudioStateChanged';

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
 * The three callbacks D1 hard-fails `attach()` over. `onGeneralAudioStateChanged` is deliberately
 * excluded (block 3.5, round 2 — Product Owner ruling), and `create-ug-interop.ts` no longer hooks it
 * at all: block 3F replaced the `setGeneralVolume` mechanism it fed with per-part muting
 * (`part-mute.ts`), sourced from `onScoreLoaded`/`onPartAudioStateChanged` instead (see
 * `part-roster-capture.ts`). Those two are also excluded from this fatal set, for the same reason: a
 * missing or renamed roster listener costs 3.4's muting for the session, not the two *confirmed*-live
 * callbacks below, and is reported separately, non-fatally, through `onFailure`
 * (`mute-callback-unavailable`, `create-ug-interop.ts`).
 */
const REQUIRED_CALLBACK_NAMES: readonly XtzCallbackName[] = [
  'onPlaybackStatusChanged',
  'onPlaybackPositionChanged',
  'onPlaybackSecondResponse',
];

/** Caps the "it does have: …" enumeration so a live module's ~30 members stay pasteable in the DEVLOG. */
const ENUMERATION_CAP = 40;

export type ValidateWasmCallbacksResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/**
 * Names what's wrong with one named callback on `module` — missing entirely, or present but not a
 * function — or `undefined` when it's fine. Exported so `create-ug-interop.ts` can run the same check
 * non-fatally for `onGeneralAudioStateChanged`, which `validateWasmCallbacks` below no longer covers.
 */
export function describeCallbackIssue(
  module: WasmModule,
  name: XtzCallbackName,
): string | undefined {
  if (!hasOwn(module, name)) {
    return `no own ${name}`;
  }
  if (typeof module[name] !== 'function') {
    // "has own X is not a function" reads ungrammatically once composed at the call site with "…
    // has …" (nit, block 3.5 round 2 re-audit) — "own X, but it is not a function" reads correctly
    // under both `has` (validateWasmCallbacks) and unprefixed (describeCallbackIssue's own callers).
    return `own ${name}, but it is not a function (got ${typeof module[name]})`;
  }
  return undefined;
}

/**
 * Checks each of `REQUIRED_CALLBACK_NAMES` actually exists as a function on `_xtzMainWasmModule`,
 * **before** any hooking happens — `hookWasmCallback` treats a missing property as "nothing to
 * forward to" and installs anyway, so an un-validated hook that silently never fires is the worst
 * outcome available (block 3.5, D1). A UG rename of any of these three must fail `createUgInterop`
 * loudly, with a reason enumerating both what's missing and what the module actually carries instead.
 */
export function validateWasmCallbacks(
  module: WasmModule,
): ValidateWasmCallbacksResult {
  const issues = REQUIRED_CALLBACK_NAMES.map((name) =>
    describeCallbackIssue(module, name),
  ).filter((issue): issue is string => issue !== undefined);

  if (issues.length === 0) {
    return { ok: true };
  }

  const present = Object.keys(module).slice(0, ENUMERATION_CAP);
  const presentSuffix =
    present.length > 0
      ? `; it does have: ${present.join(', ')}`
      : '; it has no own members at all';
  return {
    ok: false,
    reason: `_xtzMainWasmModule has ${issues.join('; ')}${presentSuffix}`,
  };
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
