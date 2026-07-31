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

## Uninstalling

`chrome://extensions` → the TabSpot Spike card → **Remove**. UG is untouched once removed — no
storage, no persistent state, nothing written outside this session's page context.
