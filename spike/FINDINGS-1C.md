# Block 1C findings (tasks 1.6–1.7) — the probe was deleted; here is why

**Status: no measurements were taken, and the mechanism this block set out to measure has been
abandoned.** This file is the record of that, kept deliberately rather than deleting the block's
trace along with its code.

## What was built, and deleted

`spike/spotify-seek-probe.js` — a `document_start`, `world: "MAIN"` content script for
`open.spotify.com` that captured Spotify's detached `<video>` element via a `currentTime` accessor
patch, and measured seeking two ways for task 1.6: setting `currentTime`, and the Web API
`PUT /me/player/seek`. It went through three review rounds and reached sign-off. **It never ran.**

It is deleted because it measures a mechanism TabSpot will not use. Keeping a probe that answers a
superseded question would mislead whoever opens `spike/` next.

## Why the mechanism was abandoned

Spotify's web player **gates playback initiation on tab visibility plus a genuine human gesture** —
an anti-fraud measure against scripted play counts. Measured with a 4 Hz sampler across visibility
transitions:

| Phase | Duration | Position advanced |
|---|---|---|
| hidden, no media element | 5.0 s | — |
| **visible**, no media element | 10.4 s | — |
| visible, playing | 15.3 s | **+15.25 s** |
| **hidden, playing** | 2.5 s | **+2.50 s** |
| **hidden, playing** | 25.3 s | **+25.25 s** |

**The gate is on *starting*, not on *playing*.** Once running, a hidden tab plays at exactly 1:1 with
wall clock (Chrome sustains it via picture-in-picture). But no media element is constructed at all
until the tab is visible, and scripted clicks do not satisfy the gesture requirement.

That is fatal for TabSpot specifically. Continuous playback was never the problem —
`synchronized-playback` needs the **dozens of stop/start cycles** a practice session involves
(task 7.6). Each restart would require the Spotify tab foregrounded and physically clicked, while the
whole premise is that the user is looking at the tab.

See **ADR-0004**: TabSpot now hosts playback via the Spotify Web Playback SDK, injected into the UG
tab page. Pitch shifting stays external — the Product Owner tested the extension's Tab Capture mode
against the UG page's own synth and it works — so ADR-0002's "TabSpot processes no audio" still holds.

## What survives from this block

Findings, not code. All recorded in the change's `DEVLOG.md`:

- Spotify's playback element is a **detached `<video>`** (not `<audio>`), `blob:`/MSE-sourced, absent
  from `querySelectorAll('audio,video')` in the top document and every same-origin iframe. Reachable
  only by instrumenting the `currentTime` accessor on `HTMLMediaElement.prototype`.
- `HTMLMediaElement.prototype.play` is captured by Spotify before a late-injected script can patch
  it — `document_start` is required, not merely preferable.
- **A `currentTime` write on the DRM-protected MSE stream succeeded** (`requested: 6.998` →
  `immediate: 6.998`, no exception). That seek was Spotify's own, not an external one, so it shows the
  setter path is not EME-blocked — nothing more. Recorded in case option A is ever revisited.
- **Spotify Connect routing** can leave a tab reporting a plausible playing state while another device
  owns the audio. Cost us a session's confusion. `PUT /me/player` with `device_ids` transfers playback
  to a chosen device — relevant to the SDK model too, where TabSpot's own device must be made active.

## Tasks 1.6 and 1.7

Both are **unticked and re-aimed** by ADR-0004 — 1.6 at proving the SDK runs inside a UG page and
measuring `player.seek()`; 1.7 at confirming Tab Capture handles the SDK's audio as it already handles
UG's synth. Neither has been measured. Nothing here should be read as answering them.
