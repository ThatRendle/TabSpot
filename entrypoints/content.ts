import {
  createPositionPollLoop,
  createRewindWatcher,
  decodePlaybackPositionEvent,
  decodeTransportSignal,
  detectRewind,
  POLL_INTERVAL_MS,
  REWIND_THRESHOLD_SECONDS,
} from '@/lib/ug-interop';

/**
 * Dev-only handle onto the UG interop module's pure core, so block 3B can be driven by hand from the
 * console on a live UG tab page. Guarded by `import.meta.env.DEV` — Vite strips this whole block
 * (and the `TabSpotDevHandle` reference) from production builds; verified by grepping the built
 * `.output/chrome-mv3/` bundle for `__tabspot`.
 *
 * Nothing here attaches to the page. Constructing this object has no side effect on UG — an unlinked
 * tab (every tab, until group 5's linking storage exists) stays untouched, per
 * `specs/tab-track-linking/spec.md`.
 */
interface TabSpotDevHandle {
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
  main() {
    if (import.meta.env.DEV) {
      window.__tabspot = {
        decodePlaybackPositionEvent,
        decodeTransportSignal,
        detectRewind,
        createRewindWatcher,
        createPositionPollLoop,
        POLL_INTERVAL_MS,
        REWIND_THRESHOLD_SECONDS,
      };
    }
  },
});
