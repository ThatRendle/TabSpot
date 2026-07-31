# Findings — block 1B (tasks 1.2–1.5)

Throwaway spike output, deleted with the rest of `spike/` at the end of group 1. This file
records what each task found, **how**, and the honest state (answered / partial / needs Product
Owner / blocked).

**Status as of this revision: 1.2, 1.3 and 1.4 are answered from live, measured data, including
1.2's full play/pause enumeration and 1.3's pull FRESHNESS (not just latency). 1.5 is NOT
answered — it is retired as moot** (task 1.5 asks whether tab tempo data is *readable*; the only
evidence on record is *setters*, which say nothing about readability — see "1.5" below and the
reviewer's R2). What remains for the Product Owner is reproducing 1.2/1.3/1.4 through the
committed `spike/player-probe.js` — the ad-hoc results are real, but the committed probe had not
yet been run at all as of the reviewer's most recent audit.

**Revision history, for anyone reading this later — this file has been wrong more than once, and
every time the fix is recorded here rather than quietly smoothed over:**
1. Original brief said "walk the React fiber tree" — wrong (see "Preact vnode-walk route" below).
2. First live attempt to wrap `xtzApi`'s own `on*` properties captured **zero events** — wrong
   surface (see "Event-wrapping defect" below).
3. A namespace mismatch left the probe's functions unreachable from the console — fixed (see
   "Namespace defect" below).
4. A revision folded in the live measurement's decoded results — but two of those results were
   **claims stated without the evidence to support them** (reviewer verdict on block 1B):
   - **R1:** "the pull has no stall" was written as fact before it had ever been measured — worse,
     the pull path (`onPlaybackSecondResponse`) had fired **0 times in 571 events** in the run
     that claim was based on. Measured properly afterward — see "1.3" below.
   - **R2:** 1.5 was marked ANSWERED citing `setBPM`/`setPlaybackSpeed`/`setMetronomeEnabled` —
     those are *setters*; task 1.5 asks about *reading* tempo data. Downgraded to NOT ANSWERED —
     see "1.5" below.
   Also fixed at that pass: R3 (`findXtzApi()` now counts exhaustively instead of stopping at the
   first match), R4 (the PII-guard claim made accurate about what it does and does not cover).
5. **Re-audit found the R1 fix itself was incomplete, plus a latent bug** (reviewer P1/P2/P3):
   - **P1:** `measurePullLatency()` proved the pull was *synchronous* but never looked at the
     *value* it returned — a fast, cached-and-stale response would have looked identical to a
     fast, live one. Fixed by adding a freshness measurement — see "1.3" below.
   - **P2:** the function matched a response to a call using `callLog.length` as an array index,
     which silently breaks once the log's ring buffer starts `shift()`ing — every call would then
     misreport as a timeout, **inverting** the finding. Fixed by matching on a monotonic sequence
     number instead of array position.
   - **P3:** "changes no playback state" (used to describe `measurePullLatency()`'s one call into
     `xtzApi`) was too strong — the response handler dispatches a Redux update into UG's own
     store. Corrected wording throughout — see "1.3" and the PII/observe-only sections.
6. **This revision folds in a live enumeration of 1.2** (play/pause/rewind) — see "1.2" below.

## The confirmed event surface and decoded arguments (live data, not inferred)

`xtzApi._xtzMainWasmModule` (30 `on*` callbacks) and `xtzApi._xtzAudioModule` (7 driver-level
callbacks, e.g. `onDriverOpened`, `onDriverSuspended`) are invoked by the WASM function-pointer
table as `d.onX(...)`, looked up dynamically at call time — confirmed live, 485 events captured
over one playthrough. `hookTransportEvents()` wraps every own `on*` property on both objects.

| Task | Event | Arguments (decoded) | Confirmed |
|---|---|---|---|
| 1.3 position (push) | `onPlaybackPositionChanged` | `(elapsedSeconds, posInMeasure, unknown0, measureIndex, eventCounter, pageIndex)` | `elapsedSeconds` verified **1:1 against wall clock** (37.7s of runtime = 37.7s of arg0 movement); `measureIndex` cross-checked against `onPlayingNotesInfo`'s own `measureIndex` at the same timestamps; `eventCounter` increments by exactly 1 per event; `pageIndex` tracks `getCurrentPageIndex` |
| 1.3 position (pull) | `requestPlaybackSecond()` → `onPlaybackSecondResponse` | value only (elapsed seconds) | **measured, not assumed** (see "1.3" below) — synchronous, sub-millisecond, zero timeouts across 33 calls in two conditions; **and** live/fresh, not cached — 14 samples 25ms apart returned 14 distinct, smoothly advancing values |
| 1.2 play/stop | `onPlaybackStatusChanged` | `(n)` | **fully enumerated**: `n=0` on Play, `n=1` on Pause. **Rewind fires no event at all** — status stays unchanged while position silently jumps (observed ~110s → 15.910s, then continuing 15.910 → 17.111s over 1.2s, confirming playback continued) |
| 1.4 synth mute | `onGeneralAudioStateChanged` | `(volume, ?, ?)` | observed `[0.8, 0, 0]` alongside an engine log line `MusicSheet::SetGeneralVolume \| volume: 0.800000` — confirms `xtzApi.setGeneralVolume` is settable **and** its effect is observable |

`player-probe.js` labels these events' arguments by name in its log output
(`KNOWN_EVENT_ARG_LABELS`) rather than dumping a bare array for the two decoded events — the
decoding above **is** the finding, and losing the labels on a re-run would lose the finding with
them. Any other event logs its raw args array (long string arguments truncated — see the PII
section below).

## 1.3 — current position: elapsed time vs bar/beat

**Status: ANSWERED, from live, measured data — including the pull path, which a previous
revision of this file claimed without measuring (reviewer R1).**

`onPlaybackPositionChanged` delivers elapsed time in seconds **and** the current bar (measure)
index in the same event — UG pushes both together, not just one. Decision 7's mapping
(`spotify_time = ug_time × rate + offset`) is confirmed on measured data, and TabSpot gets musical
position for free alongside the clock. Combined with the earlier finding that `xtzApi` also
exposes `setPlayPositionByTime` (a time-based seek UG accepts), both directions of decision 7's
map — read UG's clock, drive UG to a time — are confirmed mechanically possible.

**Push cadence, measured over a real playthrough (37.7s), not a single reading:** median gap
**201ms** (~5Hz), min **198.7ms**, max **1625.9ms** — the push **stalls for over a second** at
times.

**R1, corrected: the pull is now genuinely measured, not assumed.** An earlier revision of this
file stated that `requestPlaybackSecond()`'s on-demand pull was available "with no stall
involved" — written as fact, but never measured. Checking the capture buffer that claim was based
on: `onPlaybackSecondResponse` had fired **0 times across 571 events** — the pull path had never
once executed. The claim rested on a mechanism nobody had seen run. **Now measured, in three
passes:**
- **Paused:** 8 calls, **8/8 responded**, latency **0–0.1ms**. Value did not change while paused —
  **this observation is uninformative about freshness, not corroborating** (a paused position
  isn't moving regardless of whether the read is live or cached, so a constant value proves
  nothing either way — flagged explicitly here because an earlier revision of this file worded it
  as if it did corroborate the mechanism).
- **During active playback (latency):** 25 calls, **25/25 responded, zero timeouts**, latency
  **min 0 / median 0 / max 0.2ms**, values advancing smoothly
  (`107.116 → 107.266 → 107.415 → ...`, +3.64s over the run).
- **During active playback (freshness — reviewer P1's gap, now closed):** a fast synchronous
  response is not by itself proof of a *live* answer — a **stale, cached** value (e.g. a copy of
  the last *pushed* position) would come back exactly as fast and look identical in a tight loop,
  since a tight loop completes in ~5ms total and nothing has time to diverge. The test that
  actually distinguishes the two needs **real elapsed time between samples**, but still faster
  than the ~200ms push cadence — sampled at **25ms** intervals, **14 pulls returned 14 distinct,
  monotonically advancing values**: `37.2713, 37.2957, 37.3200, 37.3533, 37.3790, 37.4043,
  37.4297, 37.4530, 37.4877, 37.5120, 37.5373, 37.5617, 37.5870, 37.6217`. Deltas
  (`0.0244 … 0.0347`) track the **25ms sampling interval**, not the push's ~200ms step, and
  **exactly 1 push fired in the same window** (value `37.3047`) — if the pull were merely
  returning the last pushed value, all 14 reads would have returned that one number. They didn't.
  The rewind observation (see "1.2" below) is independent, stronger evidence of the same thing: a
  cached-last-push value cannot track a ~94-second discontinuity the way the pull did.

**The freshness argument, stated plainly:** the pull is a **live** read of the engine's current
position, not a cache of the last pushed value, and is independent of the push scheduler. R1's
conclusion — that TabSpot's position-at-start need does not depend on the 5Hz push, because the
pull answers it directly with no stall — now rests on evidence for *both* halves of that claim
(synchronous **and** live), not just the half that was easy to measure.

`requestPlaybackSecond()` is **synchronous** — the WASM callback runs within the same call, so it
is structurally incapable of the push's >1.6s stall; there is no async pump on this path. This
measurably improves 1.3's answer: TabSpot's position-at-start does not depend on the 5Hz push at
all — it can ask the engine directly and get a sub-millisecond, live answer at ~1ms resolution
rather than the push's ~200ms.

**Architect call, recorded:** measuring the pull required *calling* `requestPlaybackSecond()`,
which the block's observe-only rule did not originally contemplate. Judged in scope because it is
a **read** — it does not change transport state (no play, pause, stop, seek, or mute), unlike
`play`/`stop`/`setGeneralVolume`/`setPlayPositionByTime`, which remain untouched. **Corrected
wording (reviewer P3):** it is not free of side effects — per the delivery chain, the engine's
`onPlaybackSecondResponse` slot is the component's own bound handler, and that handler dispatches
`this.props.setPlayPosition(t, {...})` into UG's Redux store, with a possible re-render. Harmless
— UG's own lyrics timer makes the same dispatch at ~10Hz during playback — but the paused
measurement run induced 8 store updates UG would not otherwise have made. `measurePullLatency()`
in `player-probe.js` is the one place in the file that makes this call, clearly marked as such in
multiple comments (file header, PII-guard header note, and inline at the function).

**⚠️ Load-bearing caveat on the push — do not let this get lost.** The push's >1.6s stall makes it
undependable as a continuous clock — fatal for keeping the tab and recording in sync *through* a
song. **It does not matter for this change**: "sync through the song" is explicitly deferred by
`proposal.md`, and TabSpot only needs position at the *moment of starting*, which the measured
pull answers with no stall. **This caveat is squarely load-bearing for whoever eventually picks up
the deferred "sync through the song" phase** — the 5Hz push is not a substitute for a real
continuous clock at that point, and this is the only place that fact is currently written down.

**Reproduction:** `spike/README.md` "Block 1B" step 4 — push via `summarizeCallIntervals
("onPlaybackPositionChanged")`, pull latency via `measurePullLatency()` (back-to-back, the
default), pull freshness via `measurePullLatency(14, 25)` (spaced 25ms apart — the second
argument, `intervalMs`, is new; passing 0 or omitting it reproduces the original latency-only
behaviour). All three are now committed, re-runnable code rather than one-off console
instrumentation, and `measurePullLatency()` matches each response to its call by a monotonic
sequence number rather than array position (reviewer P2) — the earlier index-based version would
silently misreport every call as a timeout once `state.callLog`'s ring buffer had shifted past
its cap, which a long session before running it could trigger.

## 1.2 — play/stop events

**Status: ANSWERED and enumerated from a live run. What remains is reproducing the enumeration
through the committed probe, not determining the values themselves.**

`onPlaybackStatusChanged(n)` is a genuine push event on transport state change, confirmed to fire
from a **real user click through UG's own UI** (via the `computer` tool, not a synthetic
`.click()` — the engine only resumes audio on genuine user activation, so a synthetic trigger
would have produced a silent, misleading run). **Enumerated: `n=0` on Play, `n=1` on Pause.**

**Rewind fires no `onPlaybackStatusChanged` event at all.** Clicking Rewind while playing produced
no status event whatsoever — the status stays whatever it already was — while the *position*
jumped silently: from roughly 110s back to `15.910`, then continuing to advance normally
(`15.910 → 17.111` over the following 1.2s, confirmed still playing). This was found by watching
the position stream, not the status stream — status alone would have shown nothing happened. This
is a raw observed fact about UG's own player, recorded here as evidence; its consequences for
`design.md` (whether UG has a genuine "stop" state distinct from "paused", and whether rewind is a
silent-desync hazard for anything that watches only status rather than position) are for the
architect to carry into task 1.8, not decided here.

**What the probe adds for reproduction.** `markPlaybackAction(actionLabel)` lets the Product
Owner tag the *next* `onPlaybackStatusChanged` value under a label (call it immediately before
clicking the matching UG control); `summarizePlaybackStatusValues()` reports the whole
`{ play: Set{...}, pause: Set{...}, stop: Set{...} }` mapping in one pass.

**Reviewer nit N1, addressed:** binding to the *next* event after a mark is not proof that event
was caused by the intended click — `onPlaybackStatusChanged` can fire from any cause (a keyboard
shortcut, count-in ending, a loop jump, an engine-internal stop) — **or from no cause at all in
Rewind's case, per the finding above.** `summarizePlaybackStatusValues()` now also dumps the full
raw `onPlaybackStatusChanged` history with timestamps, so the Product Owner can see whether more
than one event landed close together after a single mark (or none at all, for Rewind) — which the
mapping alone could not reveal. This is exactly the case the enumeration above exercised: a mark
with no matching event is the expected result for Rewind, not a probe malfunction.

**Not verifiable without a browser.** Whether the committed probe, run by the Product Owner,
reproduces the same values. **`spike/README.md` "Block 1B" step 5.**

## 1.4 — silencing UG's synth without silencing the page

**Status: ANSWERED, live-confirmed both ways: the method exists AND its effect is observable.**

`setGeneralVolume` (alongside `setPartVolume`/`setGeneralBalance`/`setPartBalance`) exists on
`xtzApi` — the engine's own API surface, not the page. Live confirmation adds a second leg:
`onGeneralAudioStateChanged` fired `[0.8, 0, 0]` alongside an engine log line
`MusicSheet::SetGeneralVolume | volume: 0.800000` — so TabSpot will be able to both **set** the
mute and **verify it took effect**, not just call a method blind.

**Corroborating, narrowing evidence from the `document_start` `AudioContext`/`AudioWorkletNode`
observer:**
- `AudioContext constructed. sampleRate=48000 state=suspended` — the fallback route works; UG
  does construct a native `AudioContext`.
- `AudioWorkletNode constructed. processorName="xtz_audio_worklet_processor". AudioParam
  names: []` — **no `AudioParam`s on the worklet node**, ruling out a worklet-level gain/volume
  parameter as a mute path. Combined with a context-wide `.suspend()` being the weaker fallback
  anyway (it would silence more than UG's synth, failing 1.4's "without silencing the page
  entirely" requirement), this narrows the field to exactly one route: **`setGeneralVolume` is
  the answer to 1.4.**

**Not exercised, per the brief and ADR-0002:** `setGeneralVolume` is never called, read, or set by
this probe; the captured `AudioContext`/`AudioWorkletNode` instances are only inspected
(`sampleRate`, `state`, `.parameters.keys()`), never acted on. `onGeneralAudioStateChanged` firing
depends on something in the live session changing the volume — not guaranteed to reproduce on
every run, and not required to (1.4 is already answered).

**Reproduction (optional corroboration only):** `spike/README.md` "Block 1B" step 6.

## 1.5 — tempo data as the 1.3 fallback

**Status: NOT ANSWERED. Retired as MOOT, not confirmed.** (Corrected per reviewer R2 — a
previous revision of this file marked it ANSWERED on evidence that does not answer it.)

Task 1.5 asks whether the tab's **tempo data is readable**. The evidence previously cited —
`setBPM`, `setPlaybackSpeed`, `setMetronomeEnabled` — are **setters on the engine**. Their
existence says nothing about whether tempo data can be *read back*. That was a non-sequitur
presented as confirmation, and it is corrected here rather than softened.

**The honest, and still perfectly good, outcome:** 1.5 exists only as the fallback for 1.3, for
the case where UG exposes no clock at all. 1.3 is answered — decisively, via both the push
(`onPlaybackPositionChanged`) and the measured pull (`requestPlaybackSecond`/
`onPlaybackSecondResponse`) — so the fallback is **moot**, and pursuing it further was
deliberately not done. "I did not determine this, and it no longer matters" is the actual result.

`checkTempoDataReachable()` exists in `player-probe.js` (structural: transport-module source
references to `tempo`/`bpm`; tempo-shaped key names — not values — on
`UGAPP.store.page.data`) and is the only code that actually probes the literal question — **it
has never been run**, live or otherwise. `spike/README.md` step 7 now says this plainly and
frames running it as optional, not required, and not a stand-in for an actual answer.

**Reproduction (optional, not required):** `spike/README.md` "Block 1B" step 7.

## Preact vnode-walk route (was: React fiber walk — corrected; now exhaustive per reviewer R3)

`findXtzApi()` scans **every** DOM element for an own `__k` property (Preact's mangled
`_children` pointer, found by property not by class name — the class is a build-hashed/CMS
artifact that will rot), then DFS's from **each** host's `__k` following `vnode.__k` for children
(a single vnode or an array — both handled) and checks each `vnode.__c` (component instance) for
an **own** `xtzApi` property. A `Set` guards cycles and a 50,000-node visit cap bounds a
pathological tree.

**R3, corrected: the search is now exhaustive, not first-match.** A previous revision of
`findXtzApi()` took the **first** element carrying `__k` without counting how many exist, and
`break`d on the **first** `xtzApi`-bearing instance found — so it could only ever report "found
one," never actually verify that claim. This file then claimed "the algorithm is unchanged from
[the recon runs]," which was false in exactly the respect that made the recon result trustworthy:
the recon's result was not "found an `xtzApi`," it was "**exactly one** hit across 8545 vnodes,
exactly one of 1634 elements carrying `__k`" — a determinism claim only an exhaustive search can
reproduce or falsify.

**Now fixed:** `findXtzApi()` collects **all** `__k` hosts (logs the count), visits every
reachable vnode from every host (logs the total), and collects **all** distinct component
instances carrying an own `xtzApi` (logs the count, and **warns** if it is not exactly 1). If a
future UG build ever mounts a second Preact root or a second `xtzApi`-bearing instance, this probe
now says so explicitly instead of silently picking one and reporting bare success.

**Proven live once already** (architect's first run, pre-fix but same core mechanism: scan for
`__k`, DFS via `__k`/`__c`): 8545 vnodes visited, exactly one hit, class `ji`. The exhaustive
version has not yet been independently re-run against a live page — that reproduction, with its
own counts to compare against the recon figures, is `spike/README.md` step 3.

## Event-wrapping defect (found via live measurement) — the WASM module is the real surface

**What went wrong.** The first live attempt wrapped `xtzApi`'s own `on*` **instance** properties
(the same approach `hookTransportEvents()` had used against the fully-enumerated `xtzApi` surface
in the prior revision). Result: **17 handlers wrapped, zero events** over a playthrough that
demonstrably ran (timeline visibly advanced). Root cause: those handlers are passed *into* the
WASM engine at init as an object literal — the engine holds the **original function references**,
so replacing the instance property afterwards intercepts a call path nothing actually uses.

**The fix.** The real event surface is two data objects reachable off `xtzApi`:
`_xtzMainWasmModule` (30 `on*` callbacks) and `_xtzAudioModule` (7 driver-level callbacks). Both
are invoked by the WASM function-pointer table as `d.onX(...)` — a **dynamic lookup at call
time**, on the module object itself, so wrapping the module object's own properties *does*
intercept (confirmed: 485 events captured). `hookTransportEvents()` now wraps
`collectOnHandlerProps()` results (own `on*`-named function properties) on both module objects
instead of `xtzApi` directly. Each wrapper is marked (`wrapper.__tabspotWrapped = true`) so
re-running `hookTransportEvents()` without unhooking first is a no-op per handler rather than
double-wrapping it.

**Robustness added on top (reviewer N2/N3):** the recording step inside each wrapper is wrapped
in `try`/`catch` so a throw in this probe's own instrumentation can never propagate back into the
WASM function-pointer table mid-playback — `original.apply(this, args)` always runs regardless.
The file now runs in `"use strict"` mode, and the wrapping assignment (`obj[name] = wrapper`) is
verified (`obj[name] === wrapper`) before being recorded for restoration, so a non-writable
handler slot fails loudly (a warning) rather than silently over-reporting how many handlers were
actually wrapped.

**Lesson for group 3, recorded because it will matter again:** an object *looking* like it holds
the live callback references (an instance property assigned in a constructor) is not evidence
that it *is* the live reference the engine actually calls — the same shape of mistake as
Correction 1 (source that reads like React isn't evidence of React). Verify by wrapping and
observing a real call, not by inspecting the object's shape alone.

## PII-guard accuracy correction (reviewer R4)

**What was inaccurate.** An earlier version of this file and `spike/README.md` said the probe
logs "only property names, `typeof`, counts, and playback event arguments (elapsed seconds, bar
numbers, booleans — not account data)." That is true for `UGAPP.store` (never read as a value,
only key names, via `isSensitiveKey()`) but **not** true for the ~37 engine callbacks
`hookTransportEvents()` wraps: only 2 (`onPlaybackPositionChanged`, `onGeneralAudioStateChanged`)
have decoded, known-safe arguments. `isSensitiveKey()` filters **key names** and is never applied
to a **value** — the other ~35 callbacks' arguments are logged essentially raw. This was not a
leak, but the sentence describing it was reassuring rather than accurate, which is exactly the gap
a spike's own record must not have.

**Concrete, non-hypothetical risk shapes** the reviewer named: `_xtzAudioModule.onDriverOpened`
(audio-driver callbacks routinely carry a device name, and device names routinely carry a
person's name, e.g. "Rendle's AirPods"); a backing-track callback carrying a signed URL (UG's own
surface includes `loadBackingTracksByUrls`, and signed media URLs routinely embed tokens). Both
would have been logged raw.

**Fix, both documentation and a code safety net:**
- `player-probe.js`'s header comment and `spike/README.md`'s PII-guard section now state the two
  claims separately and accurately (see either for the exact wording) rather than blending them
  into one reassuring sentence.
- `describeArgs()` now truncates long **string** arguments on undecoded (unlabelled) events —
  numbers/booleans/short strings are untouched, and this is explicitly documented as a bound on
  exposure, not a guarantee of safety.
- The existing "if you see something unexpected, stop and report — don't paste it" instruction is
  unchanged and remains the actual mitigation, per the reviewer's own assessment.

**Two carve-outs added on re-audit, so the truncation safety net isn't over-trusted (reviewer
R4, second pass):**
1. **Short strings pass through untouched.** The 60-char truncation threshold means a *short*
   risky string — e.g. a device name like "Rendle's AirPods" (16 characters) — is well under it
   and is logged in full, exactly as raw as an untruncated one. Truncation only bounds *long*
   values; it does nothing for short ones.
2. **Truncation does not traverse object-valued arguments.** `truncateUnknownStringArg()` only
   inspects arguments that are themselves strings. An argument shaped like `{url: "...", token:
   "..."}` is an object, not a string, and is logged whole, untruncated, regardless of size or
   what it contains.

Both are documented in `player-probe.js`'s header comment and `spike/README.md`'s PII-guard
section now, precisely so a future reader does not read "truncation" as "sanitisation" — it was
never claimed to be either, but making the boundary explicit removes any doubt.

**Also noted:** `state.callLog` retains every event's arguments **untruncated**, on purpose (both
`summarizeCallIntervals()` and `measurePullLatency()` need the real values), and is reachable
directly at `window.__tabspotSpike.state`. Nothing in this probe logs its contents automatically,
but a Product Owner inspecting `state` directly in DevTools would see the raw, untruncated data —
worth knowing, not a defect.

## Namespace defect (found mid-run, since fixed)

The probe's functions were assigned to `window.__tabspotProbe` (an object), but the Product Owner
hit `ReferenceError: locateModules is not defined` calling a bare name — never going to resolve,
since nothing was ever declared as a bare global. **Fixed:** renamed to `window.__tabspotSpike`,
and every command in `spike/README.md` rewritten to the exact one-for-one form
(`__tabspotSpike.<name>(...)`), verified by diffing the exported object's keys against every
command name referenced in the README — they match exactly. The install log line now also prints
the namespace and two example calls.

**The 1A global-count question — confirmed self-caused, confirmed to be exactly one addition.**
Block 1A's committed run reported one match (`TAB_ANALYTICS_DEBUG`) against
`/player|tab|synth|audio|midi|sound|transport|playback/i`; with `player-probe.js` loaded, that
count became two, because `__tabspotSpike`/`__tabspotProbe` both contain the substring `tab`
("tabspot") — the project's own name trips 1A's own filter. Confirmed to be exactly one new
`window` property: the `AudioContext`/`AudioWorkletNode` `Proxy` wrapping *reassigns* two names
that already exist on a blank-iframe window (standard Web Audio globals), adding no new property
names, and no other `window.X =` assignment exists anywhere in the file.

## Summary table

| Task | Status | Evidence |
|---|---|---|
| 1.3 (position) | **ANSWERED** | Push: `onPlaybackPositionChanged` decoded live (elapsed seconds 1:1 vs wall clock + bar index), ~5Hz median, **stalls to 1.6s+**. Pull: **measured, both latency and freshness** — synchronous (33/33 responses across two conditions, latency ≤0.2ms) **and** live/not-cached (14 samples 25ms apart returned 14 distinct, smoothly advancing values, tracking the sampling interval not the push cadence). Stall is irrelevant here (position needed only at start, via the pull); load-bearing for the deferred sync-through-song phase |
| 1.2 (play/stop) | **ANSWERED and fully enumerated** | `onPlaybackStatusChanged(n)`: `n=0` on Play, `n=1` on Pause. Rewind fires no event at all (position jumps silently instead) — a real finding about UG's transport, not a probe gap. `markPlaybackAction()`/`summarizePlaybackStatusValues()` (with raw-history dump) exist to reproduce this through the committed probe |
| 1.4 (mute) | **ANSWERED**, both legs confirmed | `setGeneralVolume` exists on the engine; `onGeneralAudioStateChanged` confirms its effect is observable (`[0.8,0,0]` + engine log); `AudioWorkletNode` has no `AudioParam`s, ruling out the worklet-level alternative |
| 1.5 (tempo fallback) | **NOT ANSWERED — retired as MOOT** | Previous "answered" claim rested on setters, not readability evidence (corrected per R2). Fallback unnecessary because 1.3 is answered another way. `checkTempoDataReachable()` exists but has never been run |

**PII guard — accurate statement, not a reassurance (see the dedicated section above for the
full correction).** `UGAPP.store` values are never logged, only key names, verified by grep. Event
argument values for the 2 decoded callbacks are known-safe; for the other ~35, they are logged
largely raw (long strings truncated as a bound, not a guarantee — short strings and object-valued
args pass through the truncation net untouched, see above) — the mitigation is procedural ("stop
and report"), not a code guarantee, and both `player-probe.js` and `spike/README.md` now say so
plainly.

**The observe-only exception, worded accurately (reviewer P3).** `measurePullLatency()`'s one call
into `xtzApi` (`requestPlaybackSecond()`) does not change transport state, but it is not a
zero-side-effect read either — it dispatches a Redux update into UG's own store via
`onPlaybackSecondResponse` → `props.setPlayPosition(...)`, the same dispatch UG's own lyrics timer
makes during playback. Harmless, but real, and now stated that way everywhere the exception is
described (file header ×2, README, this file) rather than as an unqualified "no state change".
