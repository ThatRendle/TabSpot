# TabSpot spike — block 1A (task 1.1)

**Throwaway code.** This directory is a hand-written, plain MV3 extension with no build step —
deliberately *not* WXT/TypeScript (those bind the real extension from group 2 onward). It exists to
answer one question before anything else in `add-spotify-playalong` group 1 can proceed: **can a
content script reach `tabs.ultimate-guitar.com`'s own JavaScript context at all?**

It is deleted in its own commit at the end of group 1 (`openspec/changes/add-spotify-playalong/DEVLOG.md`).

**Observes only.** Nothing here plays, pauses, mutes, seeks, or otherwise touches the UG player or
any audio. It only reads `window` and logs to the console.

## Why this question, and why two paths

A content script normally runs in an **isolated world**: it shares the page's DOM but not its
JavaScript globals. "Reaching the page's own JS context" means proving one of two mechanisms works
on this specific site, against whatever CSP UG serves:

1. **`world: "MAIN"` content script** (`main-world-probe.js`) — a declarative manifest setting
   (Chrome 111+) that runs the script directly in the page's real world. No injection, so page CSP
   (`script-src`) does not apply to it.
2. **Injected `<script src>`** (`isolated-injector.js` → `injected-script-probe.js`) — an isolated
   content script creates a real `<script>` element pointing at an extension resource (declared in
   `web_accessible_resources`) and appends it to the page. If the page's CSP blocks scripts from the
   extension's origin, this path fails; path 1 does not depend on CSP at all.

Both are wired up so a single load tests both simultaneously, and the console shows which
succeeded (possibly both, possibly only one).

## Load it

1. Open `chrome://extensions` in Chrome (or Edge's equivalent `edge://extensions`).
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select this folder: `/Users/rendle/github/emmz/TabSpot/spike`.
5. Confirm it loads with **no errors** on the extensions page (no red "Errors" button on the
   TabSpot Spike card). If there's a manifest error, it will be shown here — report it back rather
   than trying to fix it in the browser.
6. Navigate to any Ultimate Guitar Pro tab page under `https://tabs.ultimate-guitar.com/...` that
   loads the interactive Pro player (a tab with playable notation/tab, not a plain chord sheet).
7. Open DevTools on that page (F12 or Cmd+Option+I) → **Console** tab.
8. In the console filter box, type `[TabSpot-spike]` to show only this spike's output.

If the page was already open before loading the extension, **reload the tab** — content scripts
only run on navigation.

## What you should see

Filtered on `[TabSpot-spike]`, expect one block of logs per path, each prefixed with which path
produced it:

- `path=MAIN-WORLD (world:MAIN content script)` — present if path 1 works. This manifest sets
  `"minimum_chrome_version": "111"` (the version that introduced `world: "MAIN"`), so on Chrome <
  111 the extension **will not install at all** — `chrome://extensions` will show an error on the
  card at load-unpacked time, and *neither* path's logs will appear, not just this one. That is a
  loud, load-time failure, not a silent one. Chrome version can be checked at `chrome://version`.
- `path=INJECTED-SCRIPT (isolated content script side)` — always expected to appear if the
  extension loaded at all; this is the isolated-world half and does not depend on reaching page
  context. **If even this line is missing**, the cause is the extension not being loaded/enabled,
  or the tab not being reloaded after install — not a page-context failure. See it first when
  triaging "neither appeared" below.
- Either `path=INJECTED-SCRIPT (isolated content script side) injected <script src> element
  loaded...` (success) or `...FAILED to load...` (CSP blocked it) from the same isolated script,
  reporting the outcome of the injection attempt.
- If injection succeeded: `path=INJECTED-SCRIPT (page context)` — the page-context half, meaning
  path 2 also works.

Each successful path additionally logs, for that path:

- How many of `window`'s own properties are **not** present on a freshly created blank iframe's
  window (a proxy for "standard browser globals"), i.e. candidate page-added globals.
- The subset of those matching `/player|tab|synth|audio|midi|sound|transport|playback/i` — the
  interesting ones for later blocks.
- The full list of page-added global names (for anything the regex missed).
- How many `<audio>`/`<video>` elements exist on the page at the time of logging, and the elements
  themselves (expand them in the console to inspect `src`, `paused`, `currentTime`, etc. by hand —
  the script does not read or act on these itself).
- Any `<meta http-equiv="Content-Security-Policy">` tag content. **This will usually be absent even
  if UG sets a real CSP** — CSP is far more commonly sent as an HTTP response header, which a
  content script cannot read. To see the real policy: DevTools → **Network** tab → click the
  top-level document request (the HTML page itself, not a sub-resource) → **Headers** → look for
  `content-security-policy` under Response Headers.

  **Now known, from a live probe:** `tabs.ultimate-guitar.com` serves exactly
  `content-security-policy: frame-ancestors 'self' www.911tabs.com;` — no `script-src` directive
  at all. `frame-ancestors` governs who may embed UG in an iframe; it does not restrict what
  scripts UG itself may load, so it does not block either path. Confirmed two ways: the
  architect's direct probe of the response header, and independently by this spike's own
  `isolated-injector.js` reporting its `load` event (not `error`) when it injects
  `injected-script-probe.js` — a `load` event could not fire if `script-src`/`script-src-elem`
  were blocking it. Expect the CSP `<meta>` tag log above to report "(none present)" and the
  Network tab to match the header quoted here; if either disagrees, UG's CSP has changed and
  that supersedes this note.

## What this tells us

- **If `MAIN-WORLD` logs appear:** path 1 works on this page. Group 3's UG interop module can rely
  on `world: "MAIN"` content scripts to read page state.
- **If `INJECTED-SCRIPT (page context)` logs appear** (i.e. the isolated script's `load` event
  fired): path 2 works. Group 3 can fall back to script injection if needed.
- **If neither appears:** first check whether `path=INJECTED-SCRIPT (isolated content script side)`
  appeared at all — it always should, regardless of page-context reach, since it only needs the
  isolated world, not the page's. If even that line is missing, the extension most likely did not
  load or the tab was not reloaded after install/enable — reload the tab and recheck before
  concluding anything about page-context access. If that line **is** present but nothing else is,
  report back to the architect immediately — this blocks every other group 1 task and the shape of
  group 3 changes. Bring whatever error text and CSP header value you found.
- **If both appear:** note it, but path 1 (`world: "MAIN"`) is architecturally simpler (no DOM
  injection, no CSP dependence, no cleanup) and should be preferred in group 3 unless a later spike
  task finds a reason otherwise.

## Block 1B (tasks 1.2–1.5) — UG's player engine ("xtz")

**Adds one file, `player-probe.js`, to the same extension** — `manifest.json` now has a third
`content_scripts` entry (`world: "MAIN"`, `run_at: "document_start"`). If you already have this
extension loaded, go to `chrome://extensions` → the TabSpot Spike card → click the **reload
icon** (circular arrow) to pick up the latest `player-probe.js`, then reload the UG tab.

**1.2, 1.3 and 1.4 are answered and enumerated from live, ad-hoc runs; 1.5 is retired as moot, not
answered** (`DEVLOG.md`, "Block 1B — LIVE MEASUREMENT" and the reviewer's two block 1B verdicts).
Nothing below is guesswork — this run exists purely to confirm the **committed, re-runnable
probe** reproduces the same results as the architect's ad-hoc console instrumentation, since as of
the most recent reviewer audit the committed code had not yet been executed at all.

**How reaching the live data works, in one paragraph:** UG is Preact, not React (an earlier
correction) — `findXtzApi()` walks Preact's vnode tree (`__k`/`__c`) to the component instance
holding `xtzApi`. Wrapping `xtzApi`'s own `on*` properties directly **does not work** — a second
correction — because those handlers are handed to UG's WASM engine at init and the engine keeps
the original references. The real event surface is `xtzApi._xtzMainWasmModule` (30 `on*`
callbacks) and `xtzApi._xtzAudioModule` (7 driver callbacks); `hookTransportEvents()` wraps
those, which is why it intercepts real engine pushes rather than nothing.

**Confirmed live, decoded from real data (not guessed) — this is what you should see:**

| Task | Event | Confirmed | Still open |
|---|---|---|---|
| 1.3 position | `onPlaybackPositionChanged` (push) + `requestPlaybackSecond()`/`onPlaybackSecondResponse` (pull) | Push: `elapsedSeconds` verified 1:1 against wall clock; `measureIndex` cross-checked against `onPlayingNotesInfo`. Median push gap 201ms, min 198.7ms, **max 1625.9ms — stalls over a second**. Pull: **measured**, both latency AND freshness — synchronous, 25/25 responses during playback, latency 0/0/0.2ms; separately, 14 pulls sampled 25ms apart returned 14 *distinct*, smoothly advancing values (deltas tracking the 25ms sampling interval, not the push's ~200ms step) — proof it's a live read, not a cache of the last push. TabSpot's position-at-start need depends on the pull, not the push | reproduce both the latency and the freshness measurement (`measurePullLatency()`, step 4) |
| 1.2 play/stop | `onPlaybackStatusChanged(n)` | fires on real UI clicks. Enumerated: **play → `0`, pause → `1`**. **Rewind fires no event at all** — status stays whatever it was, but position silently jumps (observed: ~110s → 15.910s, then continuing 15.910 → 17.111 over 1.2s while still playing) | reproduce the play/pause enumeration via the committed probe (step 5) |
| 1.4 synth mute | `onGeneralAudioStateChanged` + engine log `SetGeneralVolume` | `setGeneralVolume` is settable and its effect is observable; `AudioWorkletNode` has zero `AudioParam`s (no worklet-level gain) | nothing — reproduce and confirm |
| 1.5 tempo | — | **NOT answered.** `setBPM`/`setPlaybackSpeed` are setters and say nothing about whether tempo data is *readable* — task 1.5 asks about reading. Retired as **moot**: it exists only as 1.3's fallback, and 1.3 is answered without it | if curious, `checkTempoDataReachable()` (step 7) is the only code that actually probes the question, and has not yet been run |

**Observes only, with one recorded exception:** nothing here plays, pauses, stops, seeks, mutes,
or processes audio. `hookTransportEvents()` *wraps* the WASM module's own callback slots so the
console shows when **the engine itself** calls them (from your clicks in UG's own UI) — the
wrapper never calls anything itself. The one exception is `measurePullLatency()` (step 4), which
calls `requestPlaybackSecond()` — a **read** that does not change transport state (no play, pause,
stop, seek, or mute), unlike `play`/`pause`/`stop`/`setGeneralVolume`/`setPlayPositionByTime`,
which remain untouched everywhere in this probe. **It is not free of side effects, though:** the
response handler dispatches a Redux update (`props.setPlayPosition(...)`) into UG's own store —
the same update UG's own lyrics timer makes at ~10Hz during playback. Harmless — but if you ever
call it while paused, it induces store updates UG would not otherwise have made at that moment.

**Console filter:** `[TabSpot-spike] tag=1B-player-probe` (or just `1B-player-probe` to catch it
alongside the 1A logs, which use `path=` instead of `tag=`).

### PII guard — read this before you run anything, not just when something looks wrong

Two different claims, and only the first is a guarantee:

1. **Your account data is protected.** `UGAPP.store.user` (email, IP, user id, subscription
   rights) is never read as a value anywhere in this probe — only its *key names* are ever
   listed, filtered through the same guard used in block 1A.
2. **Event argument values are NOT all vetted.** `hookTransportEvents()` logs the arguments of
   ~37 engine callbacks; only 2 (`onPlaybackPositionChanged`, `onGeneralAudioStateChanged`) are
   decoded and known-safe (elapsed seconds, bar numbers — not account data). **The other ~35 are
   logged essentially raw** — long string arguments are truncated as a safety net, but that is
   not a guarantee of safety, just a bound on how much of one unvetted value reaches the console.
   Two concrete, non-hypothetical risk shapes: an audio-driver callback (`onDriverOpened`)
   carrying a device name (which can carry a person's name, e.g. "Rendle's AirPods"), or a
   backing-track callback carrying a signed URL (which can embed a token).

   **Two carve-outs on the truncation safety net itself, so it isn't over-trusted:** a *short*
   string (e.g. a device name — "Rendle's AirPods" is 16 characters, well under the 60-char
   truncation threshold) passes through completely untouched, and truncation only looks at
   *string*-typed arguments — an *object*-valued argument (e.g. a shape like `{url: "..."}`) is
   logged whole, untruncated, regardless of size. Separately: `state.callLog` (reachable at
   `window.__tabspotSpike.state`) retains every argument **untruncated**, on purpose, for
   analysis — nothing logs its contents automatically, but it is there if inspected directly.

**If any `[TabSpot-spike]` line ever shows something that looks like your email address, an IP
address, a device or account name, or a URL with a token in it — for any callback, decoded or
not — stop immediately, do not scroll further, and report it back. Do not paste it here.**

### Commands, in order, on a live UG Pro tab page (the `-guitar-pro-` URL, not `-official-`)

**Use real clicks on UG's own Play/Pause controls, not anything else** — the audio engine only
resumes on genuine user activation, and a synthetic trigger would produce a silent, misleading
run (this is how the architect's own run was done).

1. **Confirm the probe loaded** — you should already see, without doing anything:
   `[TabSpot-spike] tag=1B-player-probe player-probe.js installed at document_start. Functions
   available at window.__tabspotSpike — e.g. __tabspotSpike.findXtzApi(), ...`
   If missing, the extension didn't reload or the tab wasn't reloaded — fix that first. **Every
   command below is typed exactly as shown** — `__tabspotSpike.<functionName>(...)`, not the
   bare function name.

2. **Click Play once**, let it run a couple of seconds. This mounts the player and constructs
   the audio engine.

3. **Find the instance and hook the real event surface:**
   ```js
   __tabspotSpike.findXtzApi()
   ```
   This is exhaustive, not "stop at the first match" — it logs how many DOM elements carry an
   own `__k` property, how many vnodes it visited, and how many *distinct* component instances
   it found carrying `xtzApi`, and compares each to the recon's result (exactly 1 of 1634
   elements; exactly 1 hit across 8545 vnodes). **Report all three counts**, and specifically
   whether it found more than one `xtzApi`-bearing instance — that would be a genuine surprise
   worth flagging on its own, not just "it still worked." (See "If `findXtzApi()` fails" below if
   it finds none.)

   Then — **required, not optional**, run:
   ```js
   __tabspotSpike.locateModules()
   ```
   This is one of this block's actual deliverables: it finds UG's audio-engine and transport
   webpack modules by **source-content signature**, not by hard-coded module id (ids are
   build-specific and change on every UG deploy). Expect a line reporting how many modules were
   scanned and `audio-engine candidates=[...]` / `transport candidates=[...]`, each with **exactly
   one** id. **Report the two candidate arrays and their lengths.** If either array has 0 or more
   than 1 entries, `locateModules()` will also log its own `expected exactly 1 ... module, found N`
   warning — **report that warning verbatim if it appears**. That warning is precisely how we'd
   learn UG has redeployed and the source signatures this probe searches for (`AudioContext` +
   `audioWorklet` for the engine; `requestPlaybackSecond` + `xtzApi` for the transport) no longer
   uniquely identify one module each.

   Then:
   ```js
   __tabspotSpike.describeEventSurface()
   ```
   Expect two lines listing `_xtzMainWasmModule` (~30 `on*` names) and `_xtzAudioModule` (~7).
   Report the counts.

   Then:
   ```js
   __tabspotSpike.hookTransportEvents()
   __tabspotSpike.clearCallLog()
   ```
   Expect `wrapped ~37 handler(s) across 2 module(s)`.

4. **Reproduce 1.3 — the push, and then the pull.**

   **Push:** click Play again if paused, let it run at least 10 seconds, then click Pause. You
   should see labelled `_xtzMainWasmModule.onPlaybackPositionChanged(...) called at t=...ms
   args= {elapsedSeconds: ..., posInMeasure: ..., measureIndex: ..., ...}` lines roughly every
   200ms. Then:
   ```js
   __tabspotSpike.summarizeCallIntervals("onPlaybackPositionChanged")
   ```
   Report the `median=/min=/max=` line — confirm it's in the same ballpark as the architect's
   201ms/198.7ms/1625.9ms (exact numbers will vary run to run; the shape — tight most of the
   time, occasional multi-hundred-ms-to-second stall — is the thing to confirm).

   **Pull, part 1 — latency (this is the part that was previously only assumed, not measured):**
   while still playing, run:
   ```js
   await __tabspotSpike.measurePullLatency()
   ```
   (the `await` matters — the function is `async`; DevTools supports top-level `await` in the
   console). This calls `requestPlaybackSecond()` 25 times back-to-back and times each against
   the matching `onPlaybackSecondResponse`. Report the full line — `N response(s), N timeout(s)`
   and `latency min=/median=/max=`. The architect's own run got 25/25 responses, zero timeouts,
   latency 0/0/0.2ms. **Any timeout, or a latency anywhere near the push's 1.6s stall, is a
   real surprise and should be reported as such.**

   **Pull, part 2 — freshness (equally important; latency alone doesn't prove this):** a fast
   back-to-back loop can't tell a *live* answer from a *cached* one — both would come back in
   ~0ms. This second call samples with real gaps between requests, well below the push's ~200ms
   cadence, so a cached value (which would only change every ~200ms) is distinguishable from a
   live one (which should change smoothly at the sampling rate):
   ```js
   await __tabspotSpike.measurePullLatency(14, 25)
   ```
   Report the `values:` line (`first=/last=/distinct=N/M`) **and** whichever of the two follow-up
   lines it logs — either "CONFIRMS the pull is a live read" or the `⚠` "WOULD indicate the pull
   returns a stale/cached value" warning. The architect's own run: 14/14 distinct values, deltas
   tracking the 25ms sampling interval, exactly 1 push observed in the same window — i.e. the
   "CONFIRMS" case. **A "distinct" count noticeably below the response count, or values that only
   change in ~200ms-sized steps, is the surprising result to report carefully** — it would mean
   the pull is not the live source of truth it's assumed to be.

5. **Reproduce 1.2 through the committed probe.** This is already enumerated from an ad-hoc run
   (**play → `0`, pause → `1`**) — this step confirms the committed code reproduces it, the same
   distinction the pull measurement above is making. Before each action, tell the probe what
   you're about to click, then click it:
   ```js
   __tabspotSpike.markPlaybackAction("play")
   ```
   → click **Play** →
   ```js
   __tabspotSpike.markPlaybackAction("pause")
   ```
   → click **Pause** → if UG's UI has a separate **Stop** control, repeat with
   `markPlaybackAction("stop")` → click **Stop**. **If UG's UI has a Rewind control, try marking
   and clicking that too** — the ad-hoc run found it fires **no** `onPlaybackStatusChanged` event
   at all (position jumps silently; `markPlaybackAction("rewind")` would simply time out with no
   recorded value, which is the expected — if unintuitive — result, not a bug in the probe). Then:
   ```js
   __tabspotSpike.summarizePlaybackStatusValues()
   ```
   Report the logged object (e.g. `{ pause: Set(1) {1}, play: Set(1) {0} }`) **and** the
   `full raw onPlaybackStatusChanged history` line logged right after it — if more than one event
   landed close together right after a single mark, say so; that means the mapping may have bound
   the wrong event (status events can fire from causes other than the click you intended, e.g. a
   count-in ending).

6. **1.4 corroboration (optional, automatic)** — look back through the console for
   `AudioContext constructed.` / `AudioWorkletNode constructed.` lines and any
   `onGeneralAudioStateChanged` event (only fires if something changes UG's volume — not
   guaranteed on a default run). Not required; 1.4 is already answered.

7. **1.5 — optional, only if curious; not required for this change.** 1.5 is retired as moot (the
   fallback for 1.3, which is already answered another way), **not answered** — no evidence yet
   shows whether tab tempo data is actually readable. If you want to close that out anyway, run:
   ```js
   __tabspotSpike.checkTempoDataReachable()
   ```
   and report whatever it says, honestly — a "no" or "couldn't tell" here is a fine and expected
   result, not a problem to fix.

   When done, optionally clean up:
   ```js
   __tabspotSpike.unhookTransportEvents()
   ```

### If `findXtzApi()` fails

Try again after the player has visibly rendered and after clicking Play at least once. If it
still fails, stop and report back (per the block's "stop and ask the architect" list) rather than
trying further workarounds — this route (find every `__k` host, walk every vnode from it) has
already succeeded live, so a repeat failure is worth flagging precisely rather than working
around.

## Block 1C-revised (tasks 1.6–1.7) — the Spotify Web Playback SDK inside a UG page

**Re-aimed by ADR-0004.** The original block 1C (driving an `open.spotify.com` tab) is abandoned —
see `spike/FINDINGS-1C.md` — because Spotify's web player gates *starting* playback on tab
visibility plus a genuine human gesture, which is fatal for the dozens of stop/start cycles task
7.6 needs. ADR-0004 moves playback into the UG tab page itself, via the **Spotify Web Playback
SDK**, so the gesture the SDK needs is the same click the user is already making in UG. This block
tests whether that actually works, and how precise `player.seek()` is.

**Adds one file, `spotify-sdk-probe.js`**, wired into `manifest.json` as a fourth `content_scripts`
entry (`world: "MAIN"`, `run_at: "document_idle"`). If you already have this extension loaded, go
to `chrome://extensions` → the TabSpot Spike card → the **reload icon**, then reload the UG tab.

**Not observe-only, by design.** This block's whole purpose is to create a real Spotify device and
issue real seeks against it — that is task 1.6 itself, not a side effect. What it still never does,
per ADR-0004, is anything audio-processing: no `AudioContext`, no `tabCapture`, no audio graph.
Audio comes from the SDK's own media element, exactly as it would on `open.spotify.com`; this probe
never reads or touches it.

### What you'll need before starting

- A **Spotify Premium** account (the SDK produces no audio otherwise).
- An OAuth **access token** for that account, with scopes `streaming`, `user-read-email`,
  `user-read-private`, `user-modify-playback-state`, `user-read-playback-state`. How you obtain one
  is up to you — e.g. the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)'s
  own token-request tooling, or any PKCE flow you run yourself. **This spike takes the token pasted
  at your own DevTools console — it is never typed into, generated by, or stored in this repo.**
  Tokens expire (usually ~1 hour); if commands below start failing with `authentication_error`,
  get a fresh one and call `setToken()` again.
- One or more **track URIs** to play, in the form `spotify:track:XXXXXXXXXXXXXXXXXXXXXX` — copy
  from Spotify's own "Share → Copy Spotify URI" on a track (hold Alt/Option on desktop if the menu
  doesn't show it directly), or from the track's Spotify URL
  (`open.spotify.com/track/XXXXXXXXXXXXXXXXXXXXXX` → `spotify:track:XXXXXXXXXXXXXXXXXXXXXX`).

### Load it

Same as block 1A's steps 1–7 above, on the same UG Pro tab page. Console filter:
`[TabSpot-spike] tag=1C-sdk-probe`.

### Commands, in order

1. **Confirm the probe loaded and the SDK injected:**
   ```
   [TabSpot-spike] tag=1C-sdk-probe spotify-sdk-probe.js installed. ...
   [TabSpot-spike] tag=1C-sdk-probe injectSdk(): appending <script src="https://sdk.scdn.co/spotify-player.js"> to the page...
   ```
   Then, within a second or two, **one of**:
   - `injectSdk(): SDK script tag LOADED ...` followed shortly by
     `window.onSpotifyWebPlaybackSDKReady fired ...` — success, re-verifying block 1A's CSP
     finding by direct observation. Continue to step 2.
   - `injectSdk(): SDK script tag FAILED to load ...` — UG's CSP (or a network issue) is blocking
     it. This **is** the answer to the first half of 1.6: **stop here and report it**, including
     any `Refused to load the script...` CSP line and the Network tab's status for the
     `spotify-player.js` request. Do not proceed to step 2 on a failure here.
   - Nothing at all beyond "installed" — check `[TabSpot-spike] tag=1B-player-probe` still logs
     (confirms the extension loaded generally); if that's present but the SDK lines never appear,
     report it — something is wrong with script injection specifically.

2. **Paste your token:**
   ```js
   __tabspotSpike.sdk.setToken('YOUR_TOKEN_HERE')
   ```
   Expect `setToken(): token stored in a closure variable ...` then, shortly after, a `player
   'ready' event — device_id=...` line. The token is held in a closure variable inside the probe
   — it is never assigned onto `__tabspotSpike.sdk.state` or anything else you can inspect from
   the console, so there is nothing to accidentally expand or paste. **Still keep the token string
   itself out of anything you paste back**, as ordinary hygiene.

   If instead you see `authentication_error`, the token is invalid, expired, or missing a scope —
   get a new one and retry. If you see `account_error`, the account is not Premium.

3. **Make the SDK device the active Connect device — required, not optional:**
   ```js
   await __tabspotSpike.sdk.activateDevice()
   ```
   Expect `activateDevice(): Web API reported 204 ...` then `confirmActiveDevice(): device listed,
   is_active=true, ...`. **If `is_active=false` or the device isn't listed at all, do not proceed**
   — this is exactly the Connect-routing trap `FINDINGS-1C.md` recorded losing a session to. Retry
   `activateDevice()`; if it still won't confirm active, report it rather than measuring anyway.

4. **Show the start button, then CLICK IT — the one human gesture the whole rest of this block
   depends on:**
   ```js
   __tabspotSpike.sdk.showStartButton(['spotify:track:XXXXXXXXXXXXXXXXXXXXXX'])
   ```
   This does **not** start anything by itself — it adds a green button, "TabSpot spike: click to
   start Spotify playback", to the top-right corner of the page. **Click it with a real mouse (or
   keyboard) click — do not call anything else from the console to start playback.** DevTools
   console input does not count as a user gesture to the browser; only a real click on that button
   does, and that is exactly the mechanism ADR-0004's viability rests on ("the user already clicks
   in the UG page to start playing"), so this step has to be the real thing, not a stand-in for it.

   On click, expect:
   ```
   showStartButton(): button clicked ... navigator.userActivation.isActive=true, hasBeenActive=true.
   showStartButton(): player.activateElement() resolved — media element unlocked via the SDK's documented mechanism.
   doStartPlayback(): PUT .../me/player/play?device_id=... uris=[...]...
   doStartPlayback(): Web API accepted the play request (204). ...
   EPOCH CHECK: |playerState.timestamp - Date.now()| = ...ms — within tolerance. B6's accuracy correction is on solid ground.
   player_state_changed: paused=false position=...ms track="..." timestamp=... visibilityState=visible
   ```
   The `player.activateElement()` line matters on its own: this is the SDK's documented way to
   spend the click's gesture on unlocking its media element — the probe calls it synchronously
   inside the click handler, before anything else. **If you instead see `state.player.activateElement
   is not a function on this SDK build`, report that verbatim** — it means this SDK build has no
   documented unlock path, which makes any subsequent start failure unattributable rather than
   evidence of a start gate.

   The `EPOCH CHECK` line appears once, on the first state after playback starts — it verifies the
   assumption every accuracy number in step 5 rests on. **If it instead reads `EPOCH CHECK FAILED`,
   report that verbatim too** and treat step 5's `accuracyErrorMs`/`advanceRatio` numbers as
   untrustworthy for this run.

   **Confirm you can actually hear audio** — this is the human-verified half of 1.6 that no
   console log can substitute for. If the `player_state_changed: paused=false ...` line never
   appears after the 204, that silence is itself the signal — see the failure table below.

5. **Run the seek measurement (dimensions 1–4 of the contract):**
   ```js
   await __tabspotSpike.sdk.runSeekMeasurement(30)
   ```
   First measures a few seconds of undisturbed `player_state_changed` cadence
   (`measureBaselineCadence(): { sampleWindowMs, eventCount, minMs, p50Ms, maxMs }`) — **read every
   latency percentile below against this number**: if the SDK only emits state roughly every
   `p50Ms` milliseconds, no seek latency measurement can resolve finer than that, and the SUMMARY's
   `baselineCadenceMs` field carries this forward so it doesn't get lost.

   Then runs 30 seeks (~800ms apart — see the timing note below for how long this actually
   takes), each logged individually, then a `SUMMARY` line with `latencyMs {min,p50,p95,p99,max}`
   and `accuracyErrorMs {min,p50,p95,p99,max}`, plus `ok`/`failed`/`failureReasons`/`ineffective`/
   `effectivenessIndeterminate` counts and `baselineCadenceMs`. **Report the full SUMMARY line and
   the `n`/`ok`/`failed` counts verbatim**
   — a mean alone hides exactly the outlier that would de-sync a practice session, which is why
   this reports the whole distribution, not an average. **`p99EqualsMaxByConstruction: true`** is
   expected and not a bug — at N=30 the 99th-percentile index and the max index are the same
   position; it's flagged so `p99` isn't read as an independent data point at this sample size.
   The raw samples remain at `__tabspotSpike.sdk.state.seekSamples` if you want to inspect any
   individual seek (each one logs `latencyMs`, `promiseLatencyMs` for comparison,
   `accuracyErrorMs`, `effective`, `advanceRatio`, `visibilityState`).

   **What "effective" means here:** for each seek, the probe waits ~1.5s after detecting the state
   change and checks that playback advanced roughly 1:1 with wall clock from the new position,
   using the SDK's own reported timestamps rather than your machine's clock — a seek that reports
   success and then stalls counts as `effective: false`, not a pass. `effective` is tri-state:
   `null` means no new `player_state_changed` event landed in that ~1.5s window to compare
   against — indeterminate, **not** a stall — and is counted separately as
   `effectivenessIndeterminate`, never folded into `ineffective`. If `ineffective` is anything but
   0, report it explicitly, including which sample indices; the same goes for
   `effectivenessIndeterminate` if it's large relative to `ok`.

   **Keep the tab foregrounded and visible for the whole run.** Every sample records
   `visibilityState` — if you alt-tab away mid-run, that's exactly the condition that killed
   ADR-0002's predecessor mechanism, and a run that was backgrounded partway through must not be
   read as equivalent to one that wasn't. Report if `visibilityState` shows anything but `visible`
   anywhere in the samples.

   If the run stops early with `... current track ... differs from the track this run started
   against ... Stopping early`, the track ended or changed mid-measurement (a short track can run
   out during a 30-seek run) — report the partial results and, if you want a full N=30, pick a
   longer track and re-run.

   **Timing:** a clean N=30 run (each seek resolving within its ~1.5s effectiveness check, plus
   the 800ms gap and the 4s baseline-cadence measurement up front) takes roughly 90 seconds to
   just over 2 minutes. Each individual timeout adds up to 5 more seconds — the target-picking fix
   above (always ≥3s from the live current position) should keep genuine timeouts rare, but a run
   with several real ones can still stretch past 4 minutes; that is not itself a problem to fix,
   just budget for it.

6. **Run the repeated-start-cycle measurement (measurement 5 — load-bearing) — no further gesture
   after step 4's click:**
   ```js
   await __tabspotSpike.sdk.runStartCycleTest()
   ```
   Runs 10 pause/resume cycles, then 5 cycles that **genuinely pause, confirm paused, seek to a
   new position, resume, and confirm playback is actually advancing** — all entirely from script,
   with **zero further clicks from you**. Each restart cycle also records
   `positionAfterSeekWhilePausedMs`, sampled between the seek and the resume — if a cycle fails,
   this field tells you whether the seek itself did anything while paused, separate from whether
   the resume afterward actually started audio. Each cycle logs individually; watch specifically
   for:
   - `pause/resume cycle N/10: {..., resumedStarted: false}` — a resume that did not actually
     start playback with no gesture.
   - `restart-from-new-position cycle N/5: {..., started: false, indeterminate: false}` — a
     stop-then-restart that genuinely did not resume and advance.
   - `restart-from-new-position cycle N/5: {..., indeterminate: true}` — the probe could not tell
     whether playback advanced (no new `player_state_changed` event landed in the sampling
     window). **This is explicitly NOT a start-gate failure** — it's a polling gap, not evidence.
     It is excluded from the `failures` count in the final SUMMARY but reported by name.

   A genuine `started: false` (not `indeterminate`) means **the SDK likely carries the same
   visibility+gesture start gate that killed ADR-0002** — the probe itself logs this as an `err()`
   line, in those words, the moment it happens. **If that fires, stop there** — do not run the
   seek measurement again, do not try more cycles, report it to the architect exactly as described
   (ADR-0004 would be in trouble).

   On success, expect the final line:
   ```
   runStartCycleTest(): SUMMARY: { totalCycles: 15, failures: 0, indeterminateRestarts: 0, verdict: "ALL cycles genuinely stopped and restarted with no further gesture — no evidence of a start gate on this mechanism." }
   ```
   If `indeterminateRestarts` is nonzero but `failures` is still 0, the verdict line says so
   explicitly and suggests extending `gapMs` and re-running rather than treating it as a clean
   pass or a failure. **Report the full SUMMARY line verbatim either way** — a `failures: 0`
   result is exactly as reportable as a nonzero one; it's the finding that makes ADR-0004 viable.

### What good output looks like, end to end

In order: SDK script loads → `onSpotifyWebPlaybackSDKReady` fires → `setToken()` accepted →
`ready` event with a `device_id` → `activateDevice()` confirms `is_active=true` → the start
button appears → **you click it** → a `player_state_changed: paused=false ...` line and audible
audio → `runSeekMeasurement(30)` reports a summary with `failed: 0`, `ineffective: 0`,
`effectivenessIndeterminate` low relative to `ok`, and
latency/accuracy numbers in the tens-to-low-hundreds of milliseconds, read against
`baselineCadenceMs` (report the actual numbers — do not assume this range, it is a rough
expectation, not a pass/fail threshold this probe enforces) → `runStartCycleTest()` reports
`failures: 0`.

### How each failure mode reads, distinctly

| Symptom | Where it appears | What it means |
|---|---|---|
| `injectSdk(): ... FAILED to load` | Right after page load | UG's CSP (or network) blocks the SDK script itself — 1.6 fails at the first hurdle |
| `authentication_error` | After `setToken()` | Token invalid/expired/missing a scope — fix and retry, not a finding about the SDK |
| `account_error` | After `setToken()` | Account isn't Premium — not fixable in-session |
| `is_active=false` after `activateDevice()` | After step 3 | Connect routing trap — another device may own the audio; do not measure |
| `state.player.activateElement is not a function on this SDK build` | Step 4, on click | No documented unlock path on this SDK build — any subsequent start failure is **unattributable**, not evidence of a start gate; report before drawing any conclusion |
| `player.activateElement() REJECTED` | Step 4, on click | The SDK's own unlock call failed — report the error object; same unattributable caveat as above |
| `EPOCH CHECK FAILED: ...` | Step 4, first state after start | `playerState.timestamp` does not share `Date.now()`'s clock — every `accuracyErrorMs`/`advanceRatio` number in step 5 is untrustworthy for this run |
| 204 accepted but no `player_state_changed: paused=false ...` line after clicking the button | Step 4 | Play request accepted but audio never started — the exact ambiguity this probe exists to surface; report it, including whatever `navigator.userActivation` values were logged on click |
| `player_state_changed fired with state=null` anywhere | Any step | This device lost playback — usually Connect routing to another device mid-run. Re-run `activateDevice()`/`confirmActiveDevice()` before trusting anything after this line |
| `failureReasons` in `runSeekMeasurement()`'s SUMMARY shows `getCurrentState()/player_state_changed did not return a numeric .timestamp ...` | Step 5 | This SDK build doesn't populate `.timestamp` — these samples could not be measured at all. **NOT evidence the seek failed** — distinct from a genuine timeout, which has its own separate count in `failureReasons` |
| `resumedStarted: false`, or `started: false` with `indeterminate: false`, in `runStartCycleTest()` | Step 6 | **The load-bearing failure** — same start-gate class that killed ADR-0002; stop and report |
| `indeterminate: true` in a restart cycle | Step 6 | Polling gap, not a failure — excluded from the SUMMARY's `failures` count; extend `gapMs` and re-run if it recurs |
| `effective: false` samples in `runSeekMeasurement()` | Step 5 | Seek reports success but playback stalls afterward — a real precision problem, not a script bug |
| `effective: null` samples (counted in `effectivenessIndeterminate`) | Step 5 | No new `player_state_changed` event landed in the ~1.5s effectiveness window — indeterminate, **not** a stall; do not read this as a precision problem |
| `... current track ... differs ... Stopping early` | Step 5 | Track ended/changed mid-run; report partial results, optionally re-run on a longer track |
| Nothing after `injectSdk()` at all, ever | Step 1 | Check `1B-player-probe` still logs; if so, something specific to script-tag injection is wrong — report the exact console state |
| `player_state_changed:` lines stop appearing partway through step 5 | Step 5 | The general listener may have been removed along with a per-seek one — `removeListener(event, callback)` should only remove the matching callback, but if logging goes silent, every measurement after that point is running blind; report exactly where it stopped |

## Task 1.7 — Tab Capture against the SDK's audio (verification procedure, not code)

**This is a hand-off, not a probe.** 1.7 confirms the external pitch-shifting extension's **Tab
Capture** mode shifts the **SDK's** audio in the UG page and preserves timing, and that it
coexists with TabSpot driving the same tab. Tab Capture on UG's own synth is already confirmed
working by the Product Owner (ADR-0004) — this only extends that confirmation to the SDK's output.

**Procedure:**

1. Complete block 1C-revised above through step 4 (`showStartButton()` + clicking the injected
   button), so the SDK is audibly playing the recording in this UG tab.
2. Open the external pitch-shifting extension (Transpose, or whichever is installed) and switch it
   into **Tab Capture mode**, explicitly enabling it and granting whatever additional permissions
   it asks for, exactly as already done for UG's own synth.
3. Point Tab Capture at **this UG tab** (the one the SDK is playing in), not any Spotify tab.
4. **Shift the key** by some non-zero amount (e.g. +2 semitones) and listen:
   - **Pass:** the recording's pitch audibly changes, the tempo/duration does **not** — a
     changed-timing result fails `key-matching` outright per this project's binding constraints,
     regardless of what Tab Capture reports.
   - **Fail:** no pitch change, or the recording distorts/stutters, or Tab Capture reports an
     error acquiring the tab's audio.
5. While Tab Capture is active and shifting, in the DevTools console **run one more seek, well
   away from wherever playback is currently sitting** (this call does not use `pickDistantTarget()`
   — a target within a few seconds of the current position hits the same ambiguity B8 removed
   elsewhere, so pick the target by hand):
   ```js
   await __tabspotSpike.sdk.measureOneSeek(60000)
   ```
   and confirm the seek still behaves as it did in step 5 above — this is the "coexists with
   TabSpot driving that page" half of 1.7. `measureOneSeek()` **returns** its sample rather than
   logging it, so **report the value the console prints for that `await` expression**, not
   something you need to find in the log. This call does not append to
   `__tabspotSpike.sdk.state.seekSamples`, so it can't be confused with (or dilute) the retained
   1.6 measurement run.
6. If UG's own synth is also audible (e.g. the tab isn't muted), confirm whether Tab Capture is
   shifting **both** the recording and the synth together, or just the recording. ADR-0004 already
   flags this coupling: task 7.5 (muting UG's synth during play-along) is what keeps this from
   being audible in the shipped extension, but this spike does not mute anything, so expect to
   hear both unless you mute UG by hand.

**Report back:** whether the pitch audibly shifted with timing preserved, whether the coexistence
seek in step 5 behaved normally, and anything about steps 2–3's setup that wasn't
straightforward (extra permissions prompts, tab-picker behaviour, etc.) — that setup friction is
itself a consequence ADR-0004 already records ("a future user of this tool would have to repeat
it").

## Uninstalling

`chrome://extensions` → the TabSpot Spike card → **Remove**. UG is untouched once removed — no
storage, no persistent state, nothing written outside this session's page context.
