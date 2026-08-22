# ADR-0004: TabSpot hosts Spotify playback via the Web Playback SDK; pitch shifting stays external

- **Status:** Accepted — supersedes [ADR-0002](ADR-0002-spotify-playback-control-model.md) **in part**
- **Date:** 2026-08-22
- **Deciders:** Product Owner, with the Architect recommending

> **Scope of supersession.** ADR-0002 made two decisions. This ADR reverses **only the first**.
> - *Where the recording plays* — **changed**: no longer an `open.spotify.com` tab TabSpot drives, but
>   a Web Playback SDK player TabSpot hosts inside the Ultimate Guitar page.
> - *Who shifts the pitch* — **unchanged**: an external extension, not TabSpot. **TabSpot still
>   processes no audio.**

## Context

ADR-0002 chose to drive an `open.spotify.com` tab. Its stated revisit trigger was *"seek precision
under this model proves insufficient in practice"*.

**That trigger fired, but for a reason ADR-0002 did not anticipate, and seek precision was never
measured.** The group 1 spike found that Spotify's web player **gates playback initiation on tab
visibility plus a genuine human gesture** — evidently an anti-fraud measure against scripted play
counts. Measured:

- No media element is constructed at all while the tab is hidden.
- Scripted clicks do not satisfy the gesture requirement; a real one does.
- **Once started, a hidden tab plays perfectly** — 1:1 with wall clock, sustained across 25 s of
  hidden playback, via Chrome's picture-in-picture mechanism.

Continuous playback was never the problem. `synchronized-playback` needs the **dozens of stop/start
cycles** a practice session involves — task 7.6 calls this "the requirement that makes TabSpot usable
rather than a demonstration". Under ADR-0002 every restart would require the Spotify tab foregrounded
and physically clicked, while the entire premise is that the user is looking at the **tab**. The model
cannot perform the core requirement.

ADR-0002's central justification is also spent: it chose that model to avoid building an audio engine
before the dominant unknowns were tested, and those unknowns sat in the UG half. **Group 1B retired
them** — UG's player is reachable, exposes elapsed seconds and bar index, offers a synchronous
sub-millisecond position read, and its synth can be muted via `setGeneralVolume`.

**Why pitch shifting nonetheless stays external.** Moving playback into the UG page appeared to break
`key-matching`, since the Transpose extension is associated with `open.spotify.com`. The Product Owner
identified that Transpose has a **Tab Capture mode** that captures the tab's audio generally, and
**tested it directly**: with Tab Capture explicitly enabled and additional permissions granted, it
shifts the pitch of **the UG page's own synth**. Audio produced inside a UG page can therefore be
shifted by the existing extension, so TabSpot does not need its own audio engine.

## Decision

- **Playback:** TabSpot hosts the recording using the **Spotify Web Playback SDK**, creating a Connect
  device under its own programmatic control (`player.seek()`, `player.getCurrentState()`,
  `player_state_changed`). The SDK is injected by a content script into the **Ultimate Guitar tab
  page**, so playback lives in the page the user is already looking at and clicking.
- **Pitch shifting:** unchanged from ADR-0002 — performed by the external extension, in its **Tab
  Capture mode**. **TabSpot processes no audio.**

## Consequences

- **One tab.** No cross-tab coordination, no Spotify Connect routing hazard, no picture-in-picture
  overlay covering the tab being read.
- **The gesture requirement is satisfied naturally** rather than fought — the user already clicks in
  the UG page to start playing.
- **No audio engine.** Group 9 (`key-matching`) remains configuration rather than implementation, and
  the build stays materially smaller.
- **The third-party dependency on a must-have persists**, exactly as ADR-0002 recorded and the Product
  Owner accepted. It is now slightly larger: it needs Tab Capture mode explicitly enabled and extra
  permissions granted, which is setup a future user of this tool would have to repeat.
- **Tab Capture captures the whole tab's audio**, which includes UG's synth. Task 7.5 already mutes the
  synth while an active tab is playing, so during play-along only the recording is captured — but the
  two features are now coupled, and 7.5 failing would be audible as UG's synth being pitch-shifted
  alongside the record.
- **`tabCapture` silences the tab until audio is reconnected** — still the extension's concern, not
  TabSpot's, since TabSpot is not the one capturing.
- **Requires the `streaming` OAuth scope and a Premium account** (confirmed against current Spotify
  documentation).
- **MV3 forbids remotely-hosted code in extension pages**, so the SDK cannot load into an extension
  page or offscreen document; injecting it into a web page is the supported route. Block 1A verified
  UG's CSP is `frame-ancestors 'self' www.911tabs.com;` with **no `script-src`**, so injection is not
  blocked there.
- **`design.md` decision 6 is superseded, not answered.** It framed the choice as Web API
  `/me/player/seek` versus setting `currentTime` on a media element. TabSpot uses neither.
- **New risks replacing the retired ones:** whether the SDK runs correctly inside a page TabSpot does
  not own, and what precision `player.seek()` actually achieves. Both are tested by task 1.6 before
  anything substantial is built on them.

## Alternatives considered

- **Remain on ADR-0002 (drive the web player tab).** Rejected: structurally cannot perform repeated
  starts, which is the core requirement, for reasons outside this project's control.
- **Drive the web player tab via the Web API instead of scripted clicks.** A Web API play command
  targets a Connect *device* rather than scripting the player, so it might bypass the gesture gate.
  Not measured, and rejected as a direction rather than a fact: it preserves a model whose
  justification is spent, and keeps playback in a second tab.
- **B + C — TabSpot also performs its own pitch shifting** via `tabCapture` and an `AudioContext`.
  Drafted and briefly adopted while it appeared that moving playback out of `open.spotify.com` would
  strand `key-matching`. **Rejected once the Product Owner tested Transpose's Tab Capture mode against
  the UG page and it worked** — C would mean writing an audio engine to replace something already
  working, and would reverse ADR-0002's "TabSpot processes no audio" for no gain. It remains reachable
  if the external dependency ever fails.
- **Widevine key-extraction tooling.** Rejected outright, as in ADR-0002. DRM circumvention, out of
  scope.

## Revisit when

The external pitch shifter stops reaching SDK audio in the UG page, or the SDK proves unable to run
inside that page. The first would reopen option C; the second would reopen the whole playback model.
