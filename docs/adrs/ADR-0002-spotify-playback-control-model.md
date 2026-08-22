# ADR-0002: TabSpot drives the Spotify web player tab; pitch shifting stays external

- **Status:** Superseded by [ADR-0004](ADR-0004-tabspot-hosts-playback-and-pitch-shifting.md)
- **Date:** 2026-07-30
- **Deciders:** Product Owner, with the Architect recommending

## Context

TabSpot must start, stop, and seek a Spotify recording under its own direction, and the recording
must be heard in the band's key (`key-matching`, a must-have).

Spotify's web player audio is Widevine-protected, which prevents Web Audio processing of the media
element directly. `chrome.tabCapture` circumvents that limitation legitimately by capturing the
tab's audio output downstream of decryption; this is how existing pitch-shifting extensions support
Spotify. The Product Owner has run such an extension against Songsterr's YouTube-synced playback for
years without synchronisation breaking, establishing that the mechanism preserves timing.

Two unknowns dominate this project, and both sit in the Ultimate Guitar half of the system, not the
Spotify half: whether UG Pro's proprietary player exposes playback state at all, and how precisely
the Spotify web player can be seeked. No public prior art exists for the former.

## Decision

The Spotify recording plays in an **`open.spotify.com` browser tab which TabSpot drives**. TabSpot
does **not** handle audio itself. Pitch shifting is performed by a separate, existing extension
operating on that tab.

## Consequences

- TabSpot's first version contains no audio engine. The build is materially smaller and the risk
  concentrated where the real unknowns are.
- The Product Owner's existing, proven workflow is preserved rather than replaced.
- Playback involves two browser tabs and a second extension.
- **A must-have requirement depends on third-party software outside the Product Owner's control.**
  This was raised explicitly as a fragility for something relied upon at rehearsal, and accepted as
  the correct trade for a first version.
- Seek precision is bounded by whatever the web player permits, and is not yet known. See ADR notes
  and `design.md` decision 6.
- The self-contained alternatives remain reachable; nothing here forecloses them.

## Alternatives considered

- **B — TabSpot hosts playback via the Spotify Web Playback SDK.** Offers direct `seek(ms)`, the
  tightest control available. Rejected for now: it is unknown whether the pitch-shifting extension
  reaches an SDK-hosted player page, and if it does not, TabSpot must build its own pitch shifting —
  a far larger undertaking — to satisfy a must-have.
- **C — B, plus TabSpot performing its own pitch shifting** via `tabCapture` and an `AudioContext`.
  The better end state: self-contained, no third-party dependency, best sync and key handling in one
  coherent system. Rejected for now purely on sequencing — it means writing an audio engine before
  either dominant unknown has been tested, and duplicates something existing software already does
  well.
- **Widevine key-extraction tooling.** Rejected outright. It is DRM circumvention, unnecessary given
  `tabCapture`, and out of scope for this project.

## Revisit when

Seek precision under this model proves insufficient in practice. At that point the precision actually
required will be known from experience rather than estimated, and B or C can be chosen with evidence.

---

**Superseded in part by ADR-0004.** The revisit trigger above fired, but not for the reason stated:
seek precision was never measured. The group 1 spike found that Spotify's web player gates playback
*initiation* on tab visibility plus a genuine human gesture, making the repeated stop/start cycles
required by task 7.6 impossible under this model. TabSpot now hosts playback via the Web Playback SDK
inside the Ultimate Guitar page.

**The pitch-shifting decision below still stands.** Pitch shifting remains external and TabSpot still
processes no audio — the external extension's Tab Capture mode was tested against a UG page and works.
