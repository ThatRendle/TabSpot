import {
  consoleLogger,
  LOAD_RECORDER_MAX_POLLS,
  LOAD_RECORDER_POLL_INTERVAL_MS,
  type LoadRecorderReport,
  type LoadVerdict,
  REAL_CLOCK,
  startLoadRecorder,
} from '@/lib/ug-interop';

/**
 * Block 3E — DEV-only, `document_start`, `world: 'MAIN'`. Answers whether UG emits an initial per-part
 * volume roster on load (3.4's un-mute question, design.md decision 12's open half). Separate from
 * `entrypoints/content.ts` and its `__tabspot` handle: that script installs at the default `document_idle`
 * and its `attach()` is deliberately manual, never automatic, per `specs/tab-track-linking/spec.md`. This
 * one *must* run at `document_start` and start polling immediately — by the time a human can type in the
 * console, the score has already loaded, which is exactly the race under test. It is unconditionally
 * read-only: it hooks and forwards, never calls a setter, and never mutates UG.
 *
 * Guarded by `import.meta.env.DEV`, matching `content.ts` exactly — Vite strips this whole block (and the
 * `TabSpotLoadHandle` reference) from production builds. WXT excludes DEV-only entrypoints from a
 * production build outright (M7): the production manifest carries no `load-recorder.js` at all.
 */
interface TabSpotLoadHandle {
  /** Every recorded `(name, args, t)` call plus timing metadata and the current verdict. */
  dump(): LoadRecorderReport;
  /** States which of the disambiguator's cases obtains, and why — never bare silence. */
  verdict(): LoadVerdict;
}

declare global {
  interface Window {
    __tabspotLoad?: TabSpotLoadHandle;
  }
}

export default defineContentScript({
  matches: ['https://tabs.ultimate-guitar.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    if (!import.meta.env.DEV) {
      return;
    }

    // R7: `startLoadRecorder` guards each hook installation individually, but a top-level guard here
    // too means `window.__tabspotLoad` is *always* assigned, even against a failure mode nobody has
    // hit yet — the alternative is a `verdict()` call on a missing handle, which the recipe would then
    // (wrongly) diagnose as "the DEV build isn't loaded" rather than a real startup failure.
    try {
      const recorder = startLoadRecorder({
        document,
        clock: REAL_CLOCK,
        logger: consoleLogger,
        pollIntervalMs: LOAD_RECORDER_POLL_INTERVAL_MS,
        maxPolls: LOAD_RECORDER_MAX_POLLS,
      });

      window.__tabspotLoad = {
        dump: () => recorder.dump(),
        verdict: () => recorder.verdict(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const startupFailureVerdict: LoadVerdict = {
        case: 'module-never-found',
        reason: `startLoadRecorder threw during setup: ${message}`,
      };
      window.__tabspotLoad = {
        dump: () => {
          throw new Error(
            `load-recorder failed to start: ${message} (call verdict() instead)`,
          );
        },
        verdict: () => startupFailureVerdict,
      };
    }
  },
});
