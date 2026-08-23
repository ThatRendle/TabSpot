import { consoleLogger, startPartRosterCapture } from '@/lib/ug-interop';

/**
 * Decision 13 (design.md): captures UG's per-part volume roster **at page load, on every UG page,
 * linked or not** — unlike `entrypoints/content.ts`'s `attach()`, this is unconditional and not
 * DEV-gated, because `onScoreLoaded` fires once during load and `attach()` runs later, at
 * `document_idle`, well after the common case (a tab already open) has missed it.
 *
 * Read-only, per `specs/tab-track-linking/spec.md`'s "Capturing state that is broadcast only once": it
 * hooks and forwards, calls nothing on UG, and the recorded volumes are never acted on unless the tab
 * is linked and `entrypoints/content.ts`'s `attach()` later reads them through `window.__tabspotPartRoster`
 * — the one channel a separate `document_idle` content script can reach this one's captured state
 * through, since each content-script entrypoint gets its own module scope even under `world: 'MAIN'`.
 *
 * `runAt: 'document_start'` is the lifecycle block 3E's load-recorder proved reachable; this is a
 * distinct, production entrypoint from that DEV-only investigative one — `part-roster.content.ts`
 * ships in every build, `load-recorder.content.ts` is dropped from production by `wxt.config.ts`'s
 * `entrypoints:found` hook.
 *
 * `window.__tabspotPartRoster`'s type is declared once, in `lib/ug-interop/part-roster.ts` (co-located
 * with `PartRosterBridge`) — not redeclared here.
 */
export default defineContentScript({
  matches: ['https://tabs.ultimate-guitar.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    window.__tabspotPartRoster = startPartRosterCapture({
      document,
      logger: consoleLogger,
    });
  },
});
