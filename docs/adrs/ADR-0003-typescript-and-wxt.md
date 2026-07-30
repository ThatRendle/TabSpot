# ADR-0003: TypeScript with WXT, and no UI framework

- **Status:** Accepted
- **Date:** 2026-07-30
- **Deciders:** Product Owner, with the Architect recommending

## Context

TabSpot is a Manifest V3 Chromium extension (ADR-0001). Two properties of the work shape the choice
of language and tooling:

- The integration with Ultimate Guitar Pro's player is **undocumented**. Its shape will be derived
  from observation and may change without warning when UG ships an update.
- The user interface is small — link a track, adjust the alignment, set the key offset — and is
  injected into a page TabSpot does not own, loading on every UG page visit.

## Decision

**TypeScript**, with **WXT** as the extension build framework, and **no UI framework**.

## Consequences

- The UG interop layer is modelled with explicit types. When a guess about UG's internals is wrong,
  or UG changes, the compiler is the first thing to complain rather than a silent failure during
  practice.
- WXT provides MV3 manifest generation, storage and messaging wrappers, and hot module replacement,
  none of which need hand-rolling.
- WXT runs on Vite, satisfying the standing preference for Vite-based builds.
- The content script stays small, which matters for something injected on every UG page load.
- Cross-browser output is available from WXT if it is ever wanted, though ADR-0001 does not require
  it.
- Some conventions are WXT's rather than the project's — file-based entrypoints, its directory
  layout. Accepted as the cost of not maintaining MV3 plumbing.

## Alternatives considered

- **Vite with the CRXJS plugin.** The intended choice before investigation. Rejected: CRXJS's
  maintenance status is uncertain and it is difficult to recommend for production work. It also
  provides no storage, messaging, or content-script UI helpers by design.
- **Raw Vite.** All MV3 plumbing hand-written for no compensating benefit.
- **Plasmo.** Heavier, larger bundles, and opinionated toward React — unwanted here.
- **A UI framework (React, Vue, Svelte).** Rejected: no framework earns its bytes for a panel of
  this size in a content script, and it would work against the standing no-frameworks preference
  without any requirement asking for it.
- **JavaScript without types.** Rejected specifically because of the undocumented UG boundary, which
  is where type checking is most valuable rather than least.
