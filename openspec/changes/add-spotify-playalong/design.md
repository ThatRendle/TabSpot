## Context

The requirements in `proposal.md` and `specs/` were gathered with every technology question
deliberately left open. This document closes them.

Four things about the problem bound the solution space before any preference is expressed:

1. **The tab lives on `tabs.ultimate-guitar.com` and stays there.** TabSpot must operate inside a
   page it does not own, observing and partially suppressing the behaviour of a proprietary player.
2. **The recording lives in Spotify Premium.** The record must be started, stopped, and seeked to
   arbitrary points under TabSpot's direction.
3. **`key-matching` is a must-have**, and the accepted means of achieving it — an existing
   pitch-shifting browser extension — only functions on browser audio, never on Spotify's desktop
   app.
4. **`synchronized-playback` needs the tab and the recording to start together from any bar**, which
   means TabSpot must know both where the tab is and where the corresponding moment in the recording
   is.

Two questions were investigated before deciding anything, because either could have changed what
TabSpot fundamentally is:

**Can Spotify audio be pitch-shifted in a browser?** Yes. The Transpose extension supports the
Spotify web player explicitly (±12 semitones, browser only). Widevine prevents Web Audio processing
of a protected media element, but `chrome.tabCapture` yields a `MediaStream` of the whole tab's
audio, captured downstream of decryption, which the extension then reconnects through an
`AudioContext`. This is a documented, supported API. The Product Owner has also run this exact
arrangement — Transpose shifting the YouTube audio that Songsterr syncs its cursor to — for years
without the synchronisation breaking, which is direct evidence that the mechanism preserves timing.

**Has anyone read UG Pro's interactive player state?** No trace of it. All 36 repositories under the
GitHub `ultimate-guitar` topic, and the wider scraper ecosystem, deal with chord and text tabs:
scraping content, downloading, alternative frontends, the mobile API. Nothing touches the Pro
player's playback state. **This, not pitch shifting, is the project's principal technical risk**, and
it inverts the risk ordering assumed in the proposal.

## Goals / Non-Goals

**Goals:**

- Settle platform, language, build tooling, storage, and the Spotify control model, each argued from
  the requirements above.
- Sequence the work so the unproven part is tested before anything substantial is built on it.
- Preserve the Product Owner's accepted fallback — a separate pitch-shifting tool used alongside
  TabSpot — rather than designing it away.

**Non-Goals:**

- Implementation detail below the level of architecture.
- The deferred capabilities (sync through the song, speed, looping). Decisions here should not
  foreclose them, but they are not designed for.
- Any circumvention of DRM. `chrome.tabCapture` is a supported API operating on the browser's own
  audio output; Widevine key-extraction tooling exists but is out of scope and explicitly rejected.

## Decisions

### 1. Platform — a Chromium browser extension (MV3)

Three requirements independently force this, and it is not a matter of preference:

- `synchronized-playback` requires observing UG's player and muting its synth, which requires running
  inside the UG page.
- `key-matching` requires tab-level audio access, available only to an extension.
- Coexisting with the Product Owner's pitch-shifting extension requires living in the same browser.

A web app, desktop app, or CLI satisfies none of the three. **Rejected accordingly** — not on taste.

The Product Owner's original instinct was a Chrome extension. It was recorded during discovery as an
untested instinct precisely so it could be argued rather than assumed; the argument now supports it.

Scope is Chromium (Chrome/Edge). Firefox and Safari are not required by any requirement — this is a
single-user tool on one machine — and `tabCapture` behaviour differs across engines.

### 2. Spotify control model — drive the Spotify web player tab (option A)

Considered, with the Product Owner, three models:

| | Model | Verdict |
|---|---|---|
| **A** | `open.spotify.com` plays in a tab; TabSpot drives it; the existing pitch-shift extension shifts it | **Chosen** |
| B | TabSpot hosts playback itself via the Web Playback SDK | Rejected for now |
| C | B, plus TabSpot performing its own pitch shifting via `tabCapture` + `AudioContext` | Rejected for now |

**Chosen A** because both genuine unknowns sit in the *UG* half of the system, and A is the only
option that allows attacking them without simultaneously building an audio engine. It preserves a
fallback already proven in years of real use, and a failed UG spike costs days rather than weeks.

C is arguably the better end state — self-contained, best sync and key handling in one system — and
is deliberately left reachable. If seek precision proves too loose in practice, B and C remain open,
and by then the required precision will be known rather than guessed.

**Trade-off accepted and recorded:** A makes a must-have requirement depend on a third-party
extension outside the Product Owner's control. This was raised explicitly and accepted as the right
trade for a first version.

### 3. Language — TypeScript, with no UI framework

The boundary with UG's player is undocumented and will be modelled from observation, meaning code
built on a guessed-at shape. Types are most valuable exactly there: when the guess drifts — or UG
ships a change — the compiler is the first thing to complain.

No UI framework. The interface is a small panel (link a track, nudge the alignment, set the key)
injected into a page TabSpot does not own, and loaded on every UG page visit. No framework earns its
bytes at that size. This also matches the Product Owner's standing preference, but holds
independently of it.

### 4. Build tooling — WXT

Initially intended to be Vite with the CRXJS plugin. Investigation changed the answer: **CRXJS has
uncertain maintenance and is difficult to recommend for production work**, while WXT is the current
consensus choice — actively maintained, framework-agnostic, smallest bundles, strongest HMR.

WXT runs on Vite underneath, so the Product Owner's standing preference for Vite is satisfied. It
supplies MV3 manifest generation, storage and messaging wrappers that would otherwise be hand-rolled.

Rejected: raw Vite (all MV3 plumbing by hand, no benefit), CRXJS (maintenance risk), Plasmo (heavier,
larger bundles, opinionated toward React which is unwanted here).

### 5. Storage — `chrome.storage.local`

Per-song state is the triple the specs require: linked track, alignment correction, key offset. Keyed
on the UG tab's identity derived from its URL.

`chrome.storage.sync` was rejected: the requirements are explicit that this is one person on one
machine, so cross-device sync buys nothing while imposing an 8 KB-per-item quota and conflict
semantics.

### 6. Spotify seek mechanism — deferred to the spike

Two ways exist to move the web player's position, differing by roughly an order of magnitude in
precision:

- **Web API `/me/player/seek`** — documented and stable, but a network round-trip per seek.
- **Setting `currentTime` on the player's media element** from a content script — instant and precise
  if such an element is reachable. EME restricts audio *processing*, not necessarily seeking.

Which is available materially affects whether starting from an arbitrary bar feels tight or sloppy.
**The Web API is the safe default**; the spike decides. Deciding this now would be guessing.

### 7. Position mapping — use UG's clock if it has one

The proposal assumed position would be computed from cumulative BPM. If UG's player exposes elapsed
time in any form, UG has already performed that computation, and the mapping reduces to:

```
spotify_time = ug_time × rate + offset
```

Two calibration points — one near the start of a song, one near the end — determine both terms,
handling the intro offset and a tab whose tempo disagrees with the recording. This sits inside what
`alignment-calibration` already permits, and degrades naturally into the per-section corrections held
in reserve by the proposal.

Computing the map from the tab's tempo data remains the fallback if no clock is exposed.

## Risks / Trade-offs

- **UG Pro's player is proprietary, undocumented, and has no public prior art.** → Spike it before
  building anything. If play/pause detection, position reading, and synth muting cannot all be
  achieved, TabSpot needs a different shape and that must be known in days.
- **UG can change its player at any time and owes TabSpot nothing.** → Isolate all UG interop behind
  one narrow module so breakage is localised and diagnosable. Accepted as an inherent cost of
  building on someone else's page.
- **A must-have depends on a third-party extension** (decision 2). → Mitigated by the fallback being
  proven in years of real use, and by B/C remaining reachable. Raised with the Product Owner and
  accepted.
- **Seek precision under option A is unknown** (decision 6). → Measured during the spike, before it
  can disappoint at rehearsal.
- **Tempo disagreement between tab and recording accumulates with distance into the song.** →
  Two-point calibration (decision 7); per-section corrections in reserve.
- **`tabCapture` silences the tab until audio is reconnected.** → Not TabSpot's concern under option
  A, since the pitch-shifting extension owns that path. It becomes TabSpot's problem if C is ever
  adopted.

## Migration Plan

Not applicable — greenfield, single user, no existing installation or data.

Rollback is uninstalling the extension; UG and Spotify are untouched by its absence, which
`tab-track-linking` already requires of any unlinked tab.

## Open Questions

1. Does UG Pro's player expose play/pause events, a current position, and a means of silencing its
   synth? **Blocking — spike first.**
2. Is elapsed time available from UG, or must the tempo map be computed from tab data? (Decision 7.)
3. Which Spotify seek mechanism is available, and what precision does it achieve? (Decision 6.)
4. Does the pitch-shifting extension coexist cleanly with TabSpot driving the same tab?
5. Confirm the assumption carried from discovery: TabSpot owns the recording's key; transposing the
   tab itself remains UG's own feature, set independently by the user.
