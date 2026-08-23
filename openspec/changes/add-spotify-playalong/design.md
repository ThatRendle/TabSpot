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
*(This research predates ADR-0004 and describes the extension's `open.spotify.com` support
specifically. Under the model this document now settles on, the load-bearing fact is different — the
extension's Tab Capture mode, which shifts a tab's audio generally and was confirmed live against the
UG page itself — see decision 2.)*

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

### 2. Spotify control model — TabSpot hosts playback via the Web Playback SDK, injected into the UG tab page

**Superseded once, by ADR-0004.** Three models were considered, with the Product Owner:

| | Model | Verdict |
|---|---|---|
| A | `open.spotify.com` plays in a tab; TabSpot drives it; the existing pitch-shift extension shifts it | **Tried, then abandoned** |
| **B** | TabSpot hosts playback itself via the Web Playback SDK, injected into the UG tab page | **Chosen** |
| C | B, plus TabSpot performing its own pitch shifting via `tabCapture` + `AudioContext` | Rejected |

**Model A was chosen first**, and for a sound reason at the time: both genuine unknowns sat in the UG
half of the system, and A was the only option that let TabSpot attack them without simultaneously
building an audio engine. It also preserved a fallback proven in years of real use.

**A was closed by measurement, not preference.** Block 1C found that Spotify's web player gates
playback *initiation* on tab visibility plus a genuine human gesture — an anti-fraud measure against
scripted play counts. Once started, a hidden tab plays perfectly (1:1 with wall clock, sustained 25 s
hidden via picture-in-picture); the gate is on starting, not on playing. That is fatal specifically
for `synchronized-playback`, which needs the dozens of stop/start cycles a practice session involves
(task 7.6) — under A, every restart would need the Spotify tab foregrounded and physically clicked,
while the whole premise is that the user is looking at the UG tab. Full measurement in
`spike/FINDINGS-1C.md`; the decision record is `docs/adrs/ADR-0004-tabspot-hosts-playback-and-pitch-shifting.md`.

> **On the `spike/` citations in this document.** `spike/` is throwaway and is deleted in its own
> commit at the end of group 1, so the four `spike/FINDINGS-*.md` paths cited here (this decision, and
> decisions 7, 8 and 9) do not resolve in the working tree after that. They are kept as provenance,
> not as live links: every finding they carry is reproduced in this change's `DEVLOG.md` under `## 1.`,
> and the files themselves remain in git history up to the deletion commit.

**Chosen B** once block 1B retired the UG-side unknowns — UG's player is reachable, exposes elapsed
time and bar index, offers a synchronous sub-millisecond position read, and its synth can be muted.
With the dominant risk gone, B's audio-engine cost was no longer being avoided for nothing, and B is
the only model that can satisfy task 7.6's repeated starts: the human gesture that unlocks playback is
spent naturally, in the UG page the user is already clicking in, rather than fought in a second tab.

**Pitch shifting is unchanged by this move.** It stays external — the Product Owner tested the
existing extension's **Tab Capture mode**, which captures a tab's audio generally rather than
targeting `open.spotify.com` specifically, against the SDK's audio playing inside the UG page, and it
shifted pitch correctly (task 1.7). **TabSpot still processes no audio.** This is what closed C: C
existed only as a hedge against B stranding `key-matching`; once the hedge proved unnecessary, C would
have meant building an audio engine to replace something already working, for no gain.

**Trade-off accepted and recorded — carried across the supersession, now slightly larger.** Both A and
B make a must-have requirement depend on a third-party extension outside the Product Owner's control.
Under B it additionally needs Tab Capture mode explicitly enabled and extra permissions granted — setup
a future user would have to repeat. Raised with the Product Owner and accepted both times.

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

**Confirmed live: the same song can have two Pro tab URLs, and they stay two separate records.**
Block 1B found `hotel-california-official-1910943` (key `Bm`) and `hotel-california-guitar-pro-3588305`
(key `D`) both carrying interactive players for "the same song" in the everyday sense. Keying storage
on the tab's URL — as task 5.2 already does — means each gets its own record, with no shared song
identity linking them. This is correct, not an accidental consequence of the keying choice: the two
tabs are different arrangements in different keys, so they genuinely need independent alignment
correction and key offsets. It follows that linking a track on one URL has no effect on the other —
a consequence of the keying choice, not a separately stated requirement.

**Consequence of `world: "MAIN"`, established in block 3B — `chrome.storage` is not reachable from the
UG interop script.** Group 3 found that locating UG's `xtzApi` requires a live object reference from
the page's own realm, which cannot cross the isolated/main-world boundary, so the content script that
talks to UG is declared `world: "MAIN"` (with `minimum_chrome_version: "111"`). A MAIN-world script
shares the page's realm and therefore has **no `chrome.*` extension API access at all**.

This does not change the storage decision — `chrome.storage.local` remains correct — but it changes
**where** storage code can run. Persistence cannot live in the same script as the UG interop. Group 5
must place it in an isolated-world content script or the background service worker, with the two
halves communicating by message passing.

**Group 4 is bound differently, and the distinction matters.** It is tempting to conclude that no
Spotify credential may touch the MAIN world, but that would contradict ADR-0004: the Web Playback SDK
is injected into the UG page, and its `getOAuthToken(cb)` callback runs in that realm. **A short-lived
access token unavoidably transits the page.** That exposure is a cost ADR-0004 already accepted when it
put playback inside the UG page, not a new problem group 3 introduced.

What must be kept out of the page's realm is everything with a longer life than one token: the
**refresh token** and the **PKCE code verifier** stay in the isolated half (service worker or
isolated-world script), which mints access tokens and hands them across by message passing. The
distinction is durability, not secrecy in the abstract — a leaked access token expires in an hour, a
leaked refresh token does not.

Group 4 should therefore split along the same seam as group 5: the MAIN-world script holds the SDK and
receives access tokens; the isolated half owns the OAuth exchange, the refresh token and storage.

**Not "the only way", and worth recording honestly.** Group 1 established *two* routes into the page
context — a `world: "MAIN"` content script and an injected `<script src>`. The injected-script route
would have kept `chrome.*` available in the isolated half. `world: "MAIN"` was chosen on its merits
(simpler, declarative, no injection timing to get right, and group 1 measured UG's CSP as
`frame-ancestors` only, with no `script-src` to fight), not because the alternative was impossible.

### 6. Spotify seek mechanism — `player.seek()`, measured

**Superseded, not merely answered, by ADR-0004.** The question this decision originally posed — Web
API `/me/player/seek` versus setting `currentTime` on `open.spotify.com`'s media element — was framed
for a model TabSpot no longer uses (decision 2). Neither mechanism is used. The equivalent question
under the Web Playback SDK is `player.seek()`'s precision, and that has now been measured live, against
a real UG Pro tab, by the Product Owner: `/tab/eagles/hotel-california-official-1910943`, track
`spotify:track:40riOy7x9W7GXjyGp4pjAv`, 30 seeks.

| Dimension | Result |
|---|---|
| Latency to a real state change | min 1.6 ms, p50 6.45 ms, p95 10.21 ms, p99 10.58 ms, max 10.7 ms |
| Accuracy \|reported − target\| (reconstructed) | 0 ms on 29/30 seeks, 1 ms on the remaining one |
| Effectiveness (reconstructed) | playback advances ~1:1 from the new position (2096–2184 ms measured across 29 inter-seek intervals) |
| Variance | tail flat; no outlier beyond 10.7 ms |

Well inside what starting from an arbitrary bar needs to feel tight.

**Provenance — carried forward because it qualifies every figure above.** The probe tab was closed
before its retained per-sample array (`state.seekSamples`) was exported, so the probe's own
`accuracyErrorMs`/`advanceRatio` fields are gone. The accuracy and effectiveness figures were
**reconstructed by the architect from the logged `player_state_changed` events and per-seek console
lines** — accuracy from each state event's reported position against that seek's target, effectiveness
from each seek's target against the *next* seek's starting position over the fixed inter-seek gap.
Same quantities, independently reconstructed — not the probe's own retained output. **Latency alone is
first-hand**: the probe's own `latencyMs`, logged per seek at measurement time. Treat the accuracy and
effectiveness numbers as corroborating, not as primary data, if this measurement is ever revisited.

Separately, `activateDevice()` needed a **second** `PUT /me/player` call before `is_active` confirmed
true — the first returned `204` but the device was not yet active. See decision 10.

### 7. Position mapping — confirmed, and both directions are available

The proposal assumed position would be computed from cumulative BPM. Block 1B confirmed, on live
measured data, that UG's player exposes elapsed time directly, so the mapping is:

```
spotify_time = ug_time × rate + offset
```

Two calibration points — one near the start of a song, one near the end — determine both terms,
handling the intro offset and a tab whose tempo disagrees with the recording. This sits inside what
`alignment-calibration` already permits, and degrades naturally into the per-section corrections held
in reserve by the proposal. Computing the map from the tab's tempo data as a fallback is no longer
needed — see the closure of open question 2 below.

**Strengthened beyond what was assumed: this map is available in both directions, not just as a
read.** `xtzApi.setPlayPositionByTime` means UG accepts a seek *to* a time, not merely reports one —
confirmed live (block 1B's decoded event table). The design had assumed TabSpot would only ever read
UG's position to derive where Spotify should be; it can equally drive UG's position from Spotify's, or
from a rewind TabSpot itself detects (decision 8).

UG's position is available two ways, both measured, neither the design anticipated in this shape:

- **Push** — `onPlaybackPositionChanged`, ~5 Hz median (measured gap 201 ms), but **stalls past 1.6 s**
  at times. Because of the stall, this is not dependable as the sole basis for reacting promptly to a
  discontinuity; see decision 8. The stall is also load-bearing for the deferred sync-through-the-song
  phase (`proposal.md`, later phases): a push stream that goes quiet for over a second cannot by itself
  carry continuous alignment, so that phase will need the pull path too.
- **Pull** — `requestPlaybackSecond()` → `onPlaybackSecondResponse`, synchronous, sub-millisecond,
  confirmed live (not cached — 25 ms-apart samples returned 25 ms-apart distinct values). TabSpot calls
  this at the moment playback starts, and — per decision 8 — as the basis for watching for a rewind.

What this does **not** mean: TabSpot reads UG's position often enough to *notice* a rewind promptly
(decision 8), but that is detection of a one-off discontinuity, not maintenance of an ongoing lockstep
correction against normal drift through the song. Continuous alignment through the song stays the
deferred capability `proposal.md` already excludes; decision 8's watch reacts to a rewind as a single
re-alignment, the same as any other start, not as a running clock TabSpot keeps correcting against.

### 8. TabSpot must poll for position — neither side volunteers every change that matters

Neither half of the system can be trusted to push every event TabSpot needs to react to:

- **The SDK emits no periodic tick.** `measureBaselineCadence()` observed 0 `player_state_changed`
  events in 4000 ms of undisturbed Spotify playback — the SDK fires on real changes only, never on a
  clock.
- **UG's rewind is a silent seek.** A mid-playback rewind moves UG's position with
  `onPlaybackStatusChanged` never firing — status alone shows nothing happened. `onPlaybackPositionChanged`
  *does* fire across the jump, so the discontinuity is detectable, but only by watching position, not
  status.

**Decision: TabSpot polls UG's position (via the pull, decision 7) and treats a discontinuity in
elapsed seconds — a jump larger than one poll interval should plausibly produce — as a rewind to
follow**, driving Spotify to the corresponding time via `player.seek()` and then playing on, exactly as
after any other start (decision 7; the spec requirement this satisfies is a single re-alignment, not
ongoing correction). This closes the de-sync hole a status-only design would have: a user rewinding
mid-practice would otherwise leave the tab and the recording silently apart until the next stop/start
cycle. `specs/synchronized-playback/spec.md` gains a requirement for this (Product Owner decision,
task 1.8).

**The poll itself is not free, and this design does not fix its rate.** Each call to
`requestPlaybackSecond()` is not side-effect-free: its response handler dispatches
`props.setPlayPosition(...)` into UG's own Redux store, with a possible re-render
(`spike/FINDINGS-1B.md`, reviewer correction P3) — the same dispatch UG's own lyrics timer already
makes during playback, so this is not a new *class* of side effect, but polling turns an occasional
call into one every interval for the length of a song. **The poll rate is deliberately left to group 3
to choose, not fixed here**: it needs to be fast enough to catch a human-scale rewind promptly (block
1B's example moved roughly 94 seconds in the time of one click) while keeping the Redux dispatch rate
low, and that trade-off is an implementation choice against a moving target (how quickly a rewind
needs to be caught to feel instant), not an architectural one.

**Architectural note for group 3.** This is the first thing in the design that runs continuously
against UG's page — everything else described so far is edge-triggered (a click, a state change).
Task 3.1's interop module should own the poll loop and its lifecycle (start on play, stop on
pause/unload, no accumulation across repeated stop/start cycles) rather than leaving it to a caller,
or the repeated-start requirement (task 7.6) and the polling requirement end up maintained in two
places that can drift apart.

### 9. UG's transport is two-state *for user-driven playback* — plus at least one load-time signal

Block 1B enumerated `onPlaybackStatusChanged` against real clicks on UG's own controls: `n=0` on Play,
`n=1` on Pause. **Rewind fires neither.** UG has no observable stop state reachable from its transport
controls — only playing and paused — and rewind does not change which of the two applies.

**⚠ Amended by the block 3E live run: `onPlaybackStatusChanged(2)` was observed once, at t=1011.2 ms
during page load, before any playback.** The original claim — "two values, nothing else" — was measured
only against user clicks on a loaded page, and generalised past its evidence. `2`'s meaning is
**unidentified**: "loaded/ready" and "stopped" are both plausible and neither is established, so it is
**not modelled**. `transport.ts` rejects it explicitly (`"unrecognised transport signal 2; UG measured
only 0 and 1"`), which is a `logger.warn` and no state change — **the guard held live**, and this is
what a rejected-rather-than-guessed unknown is supposed to look like.

The two-state model stands for everything TabSpot acts on. What changes is the claim's scope: it
describes UG's *transport controls*, not every value the callback can carry.

**What rewind does to *position* is narrower than "seek to start", and the design should not claim
more than what was measured.** `spike/FINDINGS-1B.md` records one click moving the position from
roughly 110 s back to `15.910` s, then continuing to advance normally — a jump backwards with no status
event, landing at ~15.9 s. **The destination was not confirmed to be zero.** "Rewind returns to the
start of the song" is an untested hypothesis, not a finding, until it is measured directly against
UG's own Rewind control at more than one starting position.

Task 3.1's interop interface should model `playing`/`paused` as the whole transport, not a three-state
machine with a stop TabSpot would be modelling without UG ever exposing it. Task 7.4's "stop both
together" means pausing both; it should **not** assume a rewind-to-start behaviour on top of that,
since the evidence does not establish where UG's rewind lands.

### 10. Operational hazards from the live run — confirm, then retry; never trust the first read

Two shapes the live measurement run hit, both load-bearing for group 4 and neither obvious from the
SDK's documentation:

- **A `204` from `PUT /me/player` is not proof of transfer.** The measurement run's first activation
  call returned `204` and `confirmActiveDevice()` still reported `is_active=false`; a second call
  confirmed it. Group 4 must treat device activation as *confirm, then retry* — never fire-and-forget
  on a `204`.
- **The SDK reports a stale prior state before playback begins.** `player_state_changed` fired with a
  leftover track (`"Orphan Town"`), `paused=true`, and an unchanged position across several events
  before the linked track actually started. Group 4 must not treat the first state read as current.

### 11. The player's presence and capabilities are not stable properties of a URL

Two findings from block 1B that change what "the player is present" and "the player still works" mean
for TabSpot:

- ~~**Presence is a mode, not a URL property.** The `-official-` page carries a `PRO`/`CHORDS` toggle
  that makes the interactive player appear and disappear with **no navigation**.~~ **REFUTED by the
  block 3C live run (Q4).** Interrogated live *while in CHORDS mode*, `xtzApi` is the **same object**,
  `_xtzMainWasmModule` is the **same module**, and hooks installed before the toggle are **still
  installed after it**. What unmounts is the rendered score view — the vnode count falls from 3446 to
  376 — while the player object and its engine persist, reachable by the same scan. **The view
  disappears; the player does not.** This was an observation about the UI recorded as a fact about the
  engine, the fifth group-1 finding to prove narrower than the live page.

  **Consequence, decided by the Product Owner:** TabSpot does **nothing** on a `PRO`/`CHORDS` toggle.
  Sync continues, because nothing it depends on has changed. 3.5 does not detect this (its silence
  during the live toggle was correct behaviour), and 6.4's dormant state does not treat it as a
  presence change. No detection is built for it — the vnode-count drop is *available* as a signal and is
  deliberately **not** used, since acting on it would be the same class of over-fit that produced this
  bullet.
- **UG can drop the session under a loaded page**, leaving the player rendered but feature-locked
  without a reload. To TabSpot this looks like the player losing capabilities mid-session — task 3.5
  must detect it, not assume a rendered player is necessarily a working one. **Still untested** — the
  3C live run did not exercise it, and it must not be assumed to fall alongside the refuted bullet
  above. 3.5 reports symptoms (`xtz-api-unreachable`, `hook-uninstalled`, `pull-unresponsive`,
  `mute-callback-unavailable`) without claiming to know a cause; classifying a dropped session remains
  open.

Task 7.5 (Tab Capture) is coupled to `key-matching` for the same reason decision 2 already notes:
Tab Capture captures the *whole tab's* audio, so a 7.5 failure to mute UG's synth during play-along
would be audible as the synth being pitch-shifted alongside the record, not silently absent.

### 12. Muting is per-part, on a 0–1 scale — measured by ear, not inferred

Established by the block 3C live run, superseding the muting half of Open Question 1.

- **`setPartVolume(part, 0)` silences UG's synth in the MIDI default** — the mode a tab opens in.
  Confirmed **by ear** by the Product Owner with playback running, on the least invasive of the four
  candidates. The other three (`setPlayableParts`, `selectSinglePart`, `audioContext.suspend()`) were
  deliberately not tested: the candidates were ordered by increasing invasiveness so the run could stop
  at the first that worked.
- **It does not freeze the playback clock 3.3 reads.** While muted, position ran 105.845 → 108.596 with
  *both* sources advancing (pull 12/12 at 249.9 ms, push 5 events at 576.8 ms). This was the hazard
  that could have made the whole investigation moot.
- **Volume is a 0–1 float, not 0–100.** Read live off `onPartAudioStateChanged`.
- **`setPartVolume` accepts out-of-range part indices silently** — 64 parts set without a throw. **The
  part count cannot be discovered by probing it**; 3.4 needs another source.
- **`onPartAudioStateChanged(partIndex, volume, ?, ?)`** pushes per-part volume changes, **only for the
  part that changed**, and **emits duplicates** (3–5 per value). Args 2 and 3 were `0` throughout and
  are **unidentified** — not modelled.
- **There is no getter for part volumes.** `xtzApi`'s 13 own non-function members hold no part state; it
  lives in the WASM heap. This is why the probe's in-page restore was deleted rather than fixed.

~~**Open, and blocking 3.4's implementation: un-muting.**~~ **CLOSED by the block 3E live run — but not
where it was looked for.**

**`onPartAudioStateChanged` never fires during load** (`null` across 110 polls), so the hypothesis this
was tested on is refuted. **`onScoreLoaded`'s second argument is a JSON string carrying the complete
part roster** — `num`, `partName`, `volume`, `mute`, `show` for all **10** parts — emitted in-window at
t=1027.6 ms. Measured volumes ran 0.488 (Drums) to 1.0 (Vocal, Bass Guitar); general volume 0.8.

**3.4's un-mute source is both callbacks together, and neither alone is sufficient:**

- **`onScoreLoaded`'s roster is the baseline** — the only thing that knows a part's volume before
  anyone touches it. It is a **load-time snapshot** and goes stale.
- **`onPartAudioStateChanged` supplies changes** — per part, on change only, duplicated 3–5×. It has no
  starting point of its own.

**The part count is 10, and comes from the roster.** `setPartVolume`'s acceptance of 64 indices without
a throw is confirmed as silent out-of-range tolerance. `onPlayablePartsChanged` fired
`"[0,1,2,3,4,5,6,7,8,9]"` — a JSON string, the same pattern.

Restoring to a guessed default (1.0) remains rejected, and is now also unnecessary: the real values
were 0.488–1.0 and a guess would have silently flattened the mix on eight of ten parts.

**Also carried out of that run, for groups 6 and 7, not for 3.4:** the same JSON holds `duration`,
`startTempoBpm`, `nmeasures`, `key`, `initialTrack`, **`marks`** (song sections with times) and
**`chords`** with millisecond timings — a tempo and section map from UG rather than one TabSpot
computes.

**Consequence of the attribution mechanism's dedup collision (block 3F round 3, R23):** if the user
drags a part's fader to exactly `0` by hand while TabSpot has UG's synth muted, that edit is
indistinguishable from one of TabSpot's own mute echoes (`live` already reads `0` for every muted
part), so it is restored to its pre-mute volume at un-mute rather than left silent. No spec violation
— the part stays silent for the whole muted duration, so UG Pro's synth still produces no sound while
TabSpot is playing — and no discriminator exists to close this without UG's own writer identity.

### 13. The roster is captured at page load, on every UG page — dormancy is about UG's behaviour

`onScoreLoaded` fires **once, during page load**, and TabSpot attaches later. On a tab that was already
open the roster has been broadcast and missed — which is the *common* case, not an edge one. Without a
baseline, un-muting cannot restore what it did not see.

**Product Owner ruling: capture the roster at load, on every UG page, linked or not.** A read-only
listener records the per-part volumes into memory; nothing acts on them until the tab is linked and the
user starts playback.

**This required amending `tab-track-linking`, and the amendment is deliberate.** That spec said an
unlinked tab is "untouched" and TabSpot "changes nothing about the page's behaviour". Capturing at load
is compatible with the letter of that — a wrapped callback that reads and forwards changes no
behaviour — but the spec now says so explicitly rather than leaving it to interpretation, with the
constraint attached: **read-only, no UG method called, no UG state altered, and never acted on if the
tab is never linked.**

**Dormancy is defined by UG's observable behaviour, not by TabSpot's inactivity.** The alternative —
requiring a page reload before muting works on an already-open tab — was rejected: it makes the common
case the broken one, to protect a property the capture does not actually violate.

**Consequence for the implementation:** the roster listener must be installed early enough to precede
`onScoreLoaded`, which is a different lifecycle from `attach()`. Block 3E's `document_start` entrypoint
proved this is reachable; 3.4 must decide whether it reuses that lifecycle or installs earlier from the
existing content script, and must **still handle the case where it saw no roster** — a page TabSpot was
installed onto mid-load can miss it, and 3.4 must report that rather than mute blind.

## Risks / Trade-offs

- **UG Pro's player is proprietary, undocumented, and has no public prior art.** → Spiked before
  building anything (group 1). Play/pause detection, position reading, and synth muting were all
  achieved; see decisions 6–11.
- **UG can change its player at any time and owes TabSpot nothing.** → Isolate all UG interop behind
  one narrow module so breakage is localised and diagnosable. Accepted as an inherent cost of
  building on someone else's page. Sharpened by decision 11: even a page that has not navigated can
  change out from under TabSpot.
- **A must-have depends on a third-party extension** (decision 2). → Mitigated by the fallback being
  proven in years of real use, and confirmed live against the SDK model (task 1.7). Raised with the
  Product Owner and accepted, both under option A and again under the SDK model.
- **Tempo disagreement between tab and recording accumulates with distance into the song.** →
  Two-point calibration (decision 7); per-section corrections in reserve.
- **`tabCapture` silences the tab until audio is reconnected.** → Still not TabSpot's concern — the
  pitch-shifting extension owns that path, and now captures the UG tab rather than an
  `open.spotify.com` tab. Becomes TabSpot's problem only if C is ever adopted.
- **Neither the SDK nor UG volunteers every change TabSpot must react to.** → Poll UG for position
  (decision 8), and do not rely on the SDK to volunteer its own — decision 8 mandates polling UG; for
  the SDK it is a don't-trust, not a do-poll. Treat the SDK's first reported state as unreliable and
  device activation as needing confirmation (decision 10).

## Migration Plan

Not applicable — greenfield, single user, no existing installation or data.

Rollback is uninstalling the extension; UG and Spotify are untouched by its absence, which
`tab-track-linking` already requires of any unlinked tab.

## Open Questions

1. ~~Does UG Pro's player expose play/pause events, a current position, and a means of silencing its
   synth?~~ **Closed — yes to all three.** Block 1B: `onPlaybackStatusChanged` for play/pause
   (decision 9), `onPlaybackPositionChanged`/`requestPlaybackSecond` for position (decision 7),
   ~~`setGeneralVolume` for muting, effect confirmed via `onGeneralAudioStateChanged`~~ — **the muting
   half was WRONG and is superseded by decision 12.** `setGeneralVolume` governs the backing-track
   path only; in the MIDI default the synth plays straight through it. The conclusion was inferred
   from a log line and never verified against actual silence. `spike/FINDINGS-1B.md`.
2. ~~Is elapsed time available from UG, or must the tempo map be computed from tab data?~~ **Closed —
   elapsed time is available, both push and a synchronous pull** (decision 7). The tempo-data fallback
   (task 1.5) was never needed and is retired as moot, not investigated.
3. ~~Which Spotify seek mechanism is available, and what precision does it achieve?~~ **Closed, but
   moot in its original form, not answered as posed.** It asked about the Web API and `currentTime` on
   `open.spotify.com`'s media element — both abandoned with model A (decision 2). The equivalent
   question under the SDK model is answered by decision 6: `player.seek()`, measured p50 6.45 ms / max
   10.7 ms latency, 0 ms accuracy on 29/30 seeks, with the provenance caveat recorded there.
4. ~~Does the pitch-shifting extension coexist cleanly with TabSpot driving the same tab?~~ **Closed —
   yes, confirmed live (task 1.7).** The extension's Tab Capture mode shifted the SDK's audio playing
   inside the UG page; the Product Owner confirmed timing held with no audible drift.
5. Confirm the assumption carried from discovery: TabSpot owns the recording's key; transposing the
   tab itself remains UG's own feature, set independently by the user. **Still open — not addressed by
   group 1.**
