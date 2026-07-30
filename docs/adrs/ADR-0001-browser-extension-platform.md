# ADR-0001: TabSpot is a Chromium browser extension (Manifest V3)

- **Status:** Accepted
- **Date:** 2026-07-30
- **Deciders:** Product Owner, with the Architect recommending

## Context

TabSpot must play a Spotify recording in time with an interactive tab displayed on
`tabs.ultimate-guitar.com`, a site it does not own and cannot modify. The requirements captured in
`openspec/changes/add-spotify-playalong` impose three independent demands:

- `synchronized-playback` requires observing when the UG player starts and stops, at which position,
  and silencing UG's own synth.
- `key-matching` requires the paired recording to be heard in the band's key. The accepted means is
  pitch-shifting browser audio, which requires tab-level audio access.
- The Product Owner's proven fallback is an existing pitch-shifting browser extension, so TabSpot
  must operate in the same browser alongside it.

## Decision

TabSpot is built as a **Manifest V3 browser extension targeting Chromium browsers** (Chrome, Edge).

## Consequences

- TabSpot can run inside the UG page, observe its player, and inject its own controls.
- Tab-level audio access is available, keeping decisions about pitch shifting open.
- Playback must occur in a browser tab. **The Spotify desktop application cannot be used** — the
  pitch-shifting mechanism does not work there.
- TabSpot inherits MV3's constraints: service-worker background lifecycle, no persistent background
  page, and the associated permission model.
- Firefox and Safari are unsupported. No requirement asks for them — this is explicitly a single-user
  tool on one machine — and `tabCapture` semantics differ between engines.

## Alternatives considered

- **Web application** — cannot run inside the UG page, cannot observe or mute its player, cannot
  reach tab audio. Fails all three demands.
- **Desktop application** — same failures, plus no access to the browser's Spotify playback surface.
- **CLI tool** — no relationship to the browser at all.
- **Userscript (Tampermonkey and similar)** — can reach the UG page, but has no access to extension
  APIs such as `tabCapture`, and no clean path to coexist with the pitch-shifting extension. Would
  foreclose the self-contained option (ADR-0002, option C) permanently.

## Notes

The Product Owner's initial instinct during discovery was a Chrome extension. It was deliberately
recorded as an untested instinct rather than a requirement, so that it could be argued from the
requirements instead of assumed. The argument supports it.
