import {
  type CreateUgInteropResult,
  createPositionPollLoop,
  createRewindWatcher,
  createUgInterop,
  decodePlaybackPositionEvent,
  decodeTransportSignal,
  detectRewind,
  findXtzApi,
  POLL_INTERVAL_MS,
  REWIND_THRESHOLD_SECONDS,
  type UgInterop,
} from '@/lib/ug-interop';

/**
 * Dev-only handle onto the UG interop module, so it can be driven by hand from the console on a live
 * UG tab page. Guarded by `import.meta.env.DEV` — Vite strips this whole block (and the
 * `TabSpotDevHandle` reference) from production builds; verified by grepping the built
 * `.output/chrome-mv3/` bundle for `__tabspot`.
 *
 * `world: 'MAIN'` (see the content script definition below) means `window.__tabspot` lands on the
 * page's own `window`, reachable from DevTools' *default* console context — unlike an isolated-world
 * content script, which would need the console's JS-context dropdown switched to the extension.
 *
 * Setting this handle has no side effect on UG: it adds one inert property to `window`. `attach()` is
 * the one call that reaches into the page — locating `xtzApi`, hooking `_xtzMainWasmModule` — and it
 * is never called automatically. An unlinked tab (every tab, until group 5's linking storage exists)
 * stays untouched until a human calls `attach()`, per `specs/tab-track-linking/spec.md`.
 */
interface TabSpotDevHandle {
  /** Locates `xtzApi`, hooks the engine, and wires 3A's pure core. Idempotent while attached. */
  attach(): CreateUgInteropResult;
  /** Stops the poll loop, unhooks the engine, and releases listeners. Safe to call unattached. */
  detach(): void;
  /** The live `UgInterop`, or `undefined` if `attach()` has not been called or has failed. */
  readonly interop: UgInterop | undefined;
  readonly findXtzApi: typeof findXtzApi;
  readonly decodePlaybackPositionEvent: typeof decodePlaybackPositionEvent;
  readonly decodeTransportSignal: typeof decodeTransportSignal;
  readonly detectRewind: typeof detectRewind;
  readonly createRewindWatcher: typeof createRewindWatcher;
  readonly createPositionPollLoop: typeof createPositionPollLoop;
  readonly POLL_INTERVAL_MS: number;
  readonly REWIND_THRESHOLD_SECONDS: number;
}

declare global {
  interface Window {
    __tabspot?: TabSpotDevHandle;
  }
}

export default defineContentScript({
  matches: ['https://tabs.ultimate-guitar.com/*'],
  world: 'MAIN',
  main() {
    if (!import.meta.env.DEV) {
      return;
    }

    let currentInterop: UgInterop | undefined;

    window.__tabspot = {
      attach() {
        if (currentInterop !== undefined) {
          return { ok: true, interop: currentInterop };
        }
        const result = createUgInterop(document);
        if (result.ok) {
          currentInterop = result.interop;
        }
        return result;
      },
      detach() {
        currentInterop?.dispose();
        currentInterop = undefined;
      },
      get interop() {
        return currentInterop;
      },
      findXtzApi,
      decodePlaybackPositionEvent,
      decodeTransportSignal,
      detectRewind,
      createRewindWatcher,
      createPositionPollLoop,
      POLL_INTERVAL_MS,
      REWIND_THRESHOLD_SECONDS,
    };
  },
});
