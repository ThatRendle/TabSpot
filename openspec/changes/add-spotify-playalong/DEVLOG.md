# DEVLOG — add-spotify-playalong

The shared working channel for this change. Organised by `## N.` group, mirroring `tasks.md`.
Append-only; only `## NEXT` is rewritten.

## 1. Spike — answer the blocking unknowns before building

### [architect] Group 1 opening — how the spike is being run (1.1–1.8)

Group 1 is an investigative spike. Its output is **knowledge**, not a foundation: nothing here
survives into the extension (`tasks.md`, group 1 preamble). Per `CLAUDE.md`, this group is almost
entirely human-in-the-loop — most tasks end with a hand-off to the Product Owner for confirmation
before the box is ticked.

**Product Owner decisions taken before starting:**

- **Spike method** — the worker builds the throwaway unpacked extension, and the architect probes the
  live UG Pro page directly via Chrome automation attached to the Product Owner's own browser
  session. Real evidence over relayed console output.
- **Spike location** — a top-level `spike/` directory, **committed** with the group 1 blocks so the
  evidence is reviewable in git history, then **deleted in its own commit at the end of group 1**.

**Architect call — the spike is plain hand-written MV3, not WXT.** `tasks.md` 2.1 puts WXT
initialisation in group 2, and group 1 is explicitly throwaway. A hand-written `manifest.json` plus
raw `.js` files loads unpacked with zero build step, so iteration during recon is instant. WXT
(design decision 4, ADR-0003) binds the real extension from group 2 onward — it does not bind the
spike.

**Block carve for group 1:**

| Block | Tasks | Deliverable |
|---|---|---|
| 1A | 1.1 | Minimal unpacked MV3 extension; content script proven to reach the page's own JS context |
| 1B | 1.2–1.5 | UG player recon: play/stop events, position, synth muting, tempo data |
| 1C | 1.6–1.7 | Spotify seek precision (Web API vs `currentTime`) + pitch-shift extension coexistence |
| 1D | 1.8 | Findings written into `design.md`, closing open questions 1–4, confirming/revising decisions 6 and 7 |

### [architect] Brief — block 1A (1.1)

**Task 1.1** — Load a minimal unpacked MV3 extension into a UG Pro tab page and confirm a content
script can reach the page's own JavaScript context.

**Why this is the first thing.** Every other group 1 task depends on it. If the page's own JS context
is unreachable, decisions 6 and 7 and the whole shape of the UG interop module (group 3) change.
`design.md` Risks: "If play/pause detection, position reading, and synth muting cannot all be
achieved, TabSpot needs a different shape and that must be known in days."

**The actual technical crux.** A content script runs in an **isolated world** — it shares the DOM but
*not* the page's JavaScript globals. "Reaching the page's own JavaScript context" therefore means
proving one of these works on `tabs.ultimate-guitar.com`, against whatever CSP UG serves:

1. `world: "MAIN"` content script registration (MV3, Chrome 111+) — declarative in the manifest.
2. Injecting a `<script src="chrome.runtime.getURL(...)">` element into the page from an isolated
   content script, with the script listed in `web_accessible_resources`.

Prove **at least one**, and record which, because it constrains the group 3 interop module. Report
UG's CSP headers as observed, since they are what would block approach 2.

**Deliverable.** In `spike/`:

- `manifest.json` — MV3, minimum permissions that do the job, matching `tabs.ultimate-guitar.com`.
- A content script that, in the page's own context, enumerates what is on `window` that plausibly
  belongs to the tab player, and logs it under a greppable prefix (e.g. `[TabSpot-spike]`) so the
  console can be filtered.
- `spike/README.md` — exact load-unpacked steps and what the Product Owner should expect to see.

**Binding:** ADR-0001 (Chromium MV3), ADR-0002 (TabSpot processes no audio itself; it drives the
Spotify tab — nothing in the spike should process audio), ADR-0003 (TypeScript + WXT — applies from
group 2, see the architect call above).

**Out of scope for 1A:** any attempt to control, mute, or seek anything. 1A observes only. Do not
start on 1.2–1.5; the enumeration output is the raw material for 1B, not its conclusion.

**Done-gates for this block:** `spike/` is loadable unpacked with no manifest errors, and the
Product Owner has confirmed by eye that the content script reaches the page context on a live UG Pro
tab. `pnpm build` / `pnpm test` / `pnpm check` do not yet exist in this repo (group 2 creates them),
so for group 1 the gates are `openspec validate add-spotify-playalong --strict` plus Product Owner
confirmation.

→ @worker

### [worker] Block 1A (1.1) — minimal unpacked MV3 spike built, both page-context paths wired up

Built `spike/`: `manifest.json`, `main-world-probe.js`, `isolated-injector.js`,
`injected-script-probe.js`, `README.md`. No build step, no package.json — plain files load unpacked
directly, per the architect's call.

**Both paths implemented, wired to run on every load so one page visit tests both:**

- **Path 1 — `world: "MAIN"`** (`main-world-probe.js`): declared in `manifest.json` as a second
  `content_scripts` entry with `"world": "MAIN"`, matching `https://tabs.ultimate-guitar.com/*`.
  Runs directly in the page's real JS context — no injection, so page CSP (`script-src`) cannot
  block it. `minimum_chrome_version: "111"` set in the manifest since this is the version that
  introduced `world: "MAIN"`.
- **Path 2 — injected `<script src>`** (`isolated-injector.js` + `injected-script-probe.js`):
  `isolated-injector.js` is a normal isolated-world content script that creates a `<script>` element
  pointing at `chrome.runtime.getURL("injected-script-probe.js")` and appends it to
  `document.head`. `injected-script-probe.js` is declared in `web_accessible_resources` (matched to
  the same UG origin) so the browser will serve it to the page; if it loads, its code runs as a real
  page script. The isolated half logs the `load`/`error` outcome of the injection itself
  (load = no CSP block; error = likely blocked by `script-src`/`script-src-elem`), independent of
  whether the injected script's own logs appear.

Each path, once in page context, does the same enumeration: diffs `window`'s own property names
against a freshly created blank same-origin iframe's window (a version-matched proxy for "standard
globals" without a hand-maintained allowlist), logs the resulting page-added globals, filters that
list against `/player|tab|synth|audio|midi|sound|transport|playback/i`, logs `<audio>`/`<video>`
element count and the elements themselves, and logs any `<meta http-equiv="Content-Security-Policy">`
tag (noting that a real CSP is far more likely to be an HTTP response header, which a content script
cannot read — README directs the Product Owner to the Network tab for that). Everything is prefixed
`[TabSpot-spike]` with a `path=` label identifying which of the two mechanisms produced it, so the
console can be filtered to one line and read unambiguously.

**Verified without a browser:** `node --check` passes on all three `.js` files (syntactically valid),
`manifest.json` parses as valid JSON, and `openspec validate add-spotify-playalong --strict` passes.
I did not add a build step, TypeScript, or any package.json, per the brief.

**Could not verify without a live browser (as expected for group 1):** whether Chrome actually
accepts `world: "MAIN"` without a manifest error, whether either path's logs actually appear against
UG's real CSP, what UG's live CSP header contains, and what's actually on `window` on a real UG Pro
tab page. `spike/README.md` has exact load-unpacked steps, the console filter (`[TabSpot-spike]`),
and what to expect from each path — including the "neither appeared, stop and report" case — for the
architect's live-browser probe per the Product Owner's chosen spike method (Chrome automation against
the Product Owner's own session, not relayed console output from me).

No questions — the brief was unambiguous and self-contained.

→ @architect for the live-browser probe against a UG Pro tab (per the Product Owner's spike method),
then → @reviewer once that's confirmed.

### [architect] Block 1A (1.1) — live probe of a real UG Pro tab page

Probed the Product Owner's own Chrome session (their chosen spike method) against
`https://tabs.ultimate-guitar.com/tab/eagles/hotel-california-guitar-pro-3588305` — the interactive
Guitar Pro tab for the very song `tasks.md` 10.1 names as the end-to-end test. Executed JS in the
**page's own context** to gather raw material; this is the architect probing, not the spike extension,
which still needs the Product Owner to load it unpacked.

**Account state confirmed first.** Logged in; `UGAPP.store.user.rights` carries an active
`web_ug_pro_account` entry that has not expired. Pro is live, so the spike
is looking at the real Pro player and not a paywall. (Note for later: `page.data.access` and
`user.content_access` are **not** where Pro status lives — `content_access` is `[]` on a Pro account.
Anything in group 3 that gates on Pro must read `rights`, not `content_access`.)

**Finding 1 — the interactive player is on the `-guitar-pro-` URL, not the `-official-` one.** The
`.../hotel-california-official-1910943` page is a chords/text tab with no player at all; its
`page.data.best_pro_tab_url` points at `.../hotel-california-guitar-pro-3588305`, which is where the
player lives. **This is a real constraint on `tab-track-linking`:** the storage key derived from the
UG URL (design decision 5, task 5.2) must key on the Pro tab URL, and TabSpot's content script match
pattern must not assume every `tabs.ultimate-guitar.com` page has a player. Task 6.4's dormant state
covers this, but the distinction was not previously written down.

**Finding 2 — UG's CSP does not block either page-context path.** The response header on
`tabs.ultimate-guitar.com` is exactly:

```
content-security-policy: frame-ancestors 'self' www.911tabs.com;
```

No `script-src`, no `script-src-elem`. So **path 2 (injected `<script src>`) is not CSP-blocked**, and
path 1 (`world: "MAIN"`) never was. Both paths should work; 1.1 is very likely a yes. This retires
the CSP half of open question 1 ahead of the Product Owner's confirmation.

**Finding 3 — the player is present and rich, but nothing about it is on `window`.** The page exposes
Play, Loop, `Speed 1.00`, Metronome, per-track Solo/mute, and a section list (Intro, Verse 1, Verse 2,
Chorus, …), rendering to **2 `<canvas>` elements**. But the page-added globals are only `UGAPP`,
`webpackChunkug_react_i18n_es6`, and ad/analytics junk — **no player, synth, audio, transport or
score global**. There are **no `<audio>` or `<video>` elements**. A service worker is registered at
`https://tabs.ultimate-guitar.com/`.

This is the single most important thing found so far, and it reshapes block 1B: the player is inside
**webpack module scope**, so 1.2/1.3/1.4 cannot be answered by reading globals. The promising angles
for 1B are, in rough order: hooking `webpackChunkug_react_i18n_es6` before the bundle initialises to
reach modules; patching `AudioContext`/`AudioNode` prototypes at `document_start` to catch the synth
as it is constructed; observing the section-list and Play control via the DOM; and the visible
`Speed 1.00` control, which implies a transport with a rate the player already reasons about.

It also has a consequence for the shipped extension: **`run_at: "document_start"` will be required**
for the group 3 interop module, because every prototype-hooking angle above must be in place before
UG's bundle runs. `document_idle` (what the spike uses) is correct for 1A's observe-only enumeration
and wrong for 1B onward. Recording it here so group 3 does not rediscover it.

**Not yet answered, and the reason 1.1 is still open:** all of the above was executed via automation
in the page context, which proves the context is *reachable and inspectable* — it does **not** prove a
**content script** reaches it. That is exactly what task 1.1 asks and only loading the unpacked spike
can settle it. → Product Owner.

→ @reviewer (block diff audit, in flight) and → Product Owner (load unpacked, confirm 1.1)

### [reviewer] Block 1A (1.1) — verdict

**CHANGES REQUESTED** — three small edits before the Product Owner's live-browser round-trip is spent.

Nothing here is architecturally wrong: the manifest is valid, minimally permissioned MV3; the two paths
are genuinely independent; no audio is touched; **no PII is logged**. The problem is narrow and now
confirmed by the architect's live probe — on the *real* page the headline "interesting globals" line
will print an **empty array**, and a Product Owner reading the console top-down can reasonably conclude
"no player found" when the truth is that the player is in webpack scope. The fixes are ~10 lines and
cost one worker turn; a misread costs a live session.

**Scope:** clean. Only `spike/` + this DEVLOG. No conclusions drawn about play/stop, position, or synth
muting — 1.2–1.5 untouched. The `/synth|playback/` terms appear only inside an enumeration filter, which
the brief explicitly asked for. ADR-0002 clean: nothing plays, mutes, seeks, captures, or constructs an
`AudioContext`.

**Status of 1.1: needs human confirmation, not complete.** The worker correctly did not claim it and
correctly listed what a browser-less check cannot settle; the architect's post above independently
reaches the same conclusion at lines 183-186. Agreed and reinforced: the automation evidence proves the
page context is reachable *in principle*, but 1.1 asks whether **a content script** reaches it and **by
which mechanism**. Only loading `spike/` unpacked answers that. The box stays unticked.

---

#### Required before the live-browser probe

**R1 — the "interesting globals" filter will print `[]`, and that reads as failure.**
`spike/main-world-probe.js:40-46` and `spike/injected-script-probe.js:38-44` filter page-added globals
against `/player|tab|synth|audio|midi|sound|transport|playback/i`. Against the reality the architect
observed (finding 3) — `UGAPP`, `webpackChunkug_react_i18n_es6`, ad/analytics junk — **not one of those
names matches the regex.** The line prints an empty array, and it is logged *before* the full list, so
it is the first substantive thing read. Either log the full list first, or make the empty case say what
it means: "(none matched — this does **not** mean there is no player; UG's player lives in webpack
module scope, not on `window`. See the full list below.)" Same edit in both files.

**R2 — nothing asserts page-context reach directly; it is inferred from a diff.**
Both probes prove "I am in the page context" only implicitly, via a non-empty `extraKeys` list the human
must eyeball. Add one direct, named assertion — the cheapest possible unambiguous verdict:

```js
console.log(`${PREFIX} path=${PATH} PAGE-CONTEXT CHECK: typeof window.UGAPP =`, typeof window.UGAPP,
            "| UGAPP.store present:", Boolean(window.UGAPP && window.UGAPP.store));
```

`typeof window.UGAPP === "object"` is a positive observation, not an inference, and it is exactly the
global the architect has now confirmed exists. **Names and `typeof` only — do not read into
`UGAPP.store`, and never `UGAPP.store.user` (see A2).** Same in both files, so the two paths stay
independently verifiable.

**R3 — `spike/README.md:52-55` contradicts `spike/manifest.json:6`.**
The README tells the Product Owner that on Chrome < 111 "you will simply see no `MAIN-WORLD` logs at all
— no error, since a manifest key the browser doesn't understand is usually just ignored." That is wrong
given `"minimum_chrome_version": "111"`: Chrome < 111 refuses to install the extension **at all**, so
*neither* path would log and the extensions page would show an error. This matters because it is the
exact triage the README asks the Product Owner to perform in the "neither appeared" case. Fix the prose
(keep `minimum_chrome_version` — it makes that failure loud rather than silent).

#### Nits

- `spike/isolated-injector.js:38-46` — `script.remove()` runs in the `load` handler only. On `error` the
  `<script>` element is **left in `document.head` permanently**: a trace left on UG's page in precisely
  the case where you are least sure what happened. Remove in both handlers.
- `spike/isolated-injector.js:40` — the error message attributes failure to CSP with high confidence.
  Given finding 2 (`frame-ancestors` only, no `script-src`/`script-src-elem`), a path-2 failure would
  almost certainly have another cause (WAR mismatch, extension-id/URL problem). Soften to "check for a
  CSP violation message **and** the `chrome-extension://` request in the Network tab".
- `spike/main-world-probe.js:26` and `spike/injected-script-probe.js:24` — the baseline iframe is
  appended to `document.documentElement` (sibling of `<body>`) rather than `document.body`. It is
  removed synchronously so nothing paints and no other JS can observe it, *except* a `MutationObserver`
  on `documentElement` with `childList` (React roots, ad scripts), which receives add+remove records at
  microtask time. `document.body` is the lower-blast-radius choice.
- Path 2's page-context success is confirmed only by the absence of an absence — the reader must notice
  whether `(page context)` logs followed the `load` event. A one-line `window.postMessage` handshake
  back to the isolated half would let the injected script announce itself definitively. Optional, but it
  properly closes the "injection succeeded, script didn't run" case.
- The count line ("N are not present on a clean blank-iframe window") is not a meaningful metric — a
  `display:none` `about:blank` window lacks some standard globals that materialise lazily on a real
  document, so the number carries false positives. Harmless; just don't let 1B treat it as a measurement.

#### The specific judgements requested

1. **Manifest valid MV3?** Yes. `world: "MAIN"` is correct for Chrome 111+ and `minimum_chrome_version`
   matches the feature that needs it. `web_accessible_resources` uses the correct MV3 object form
   (`resources` + `matches`). **Permissions: none declared, and none are needed** — statically declared
   content scripts do not require `host_permissions`, and `chrome.runtime.getURL` requires nothing. Zero
   over-permissioning; this is the right shape and the right precedent for task 2.2. `main-world-probe.js`
   correctly uses no `chrome.*` API (MAIN world has no extension API access). `node --check` passes on all
   three files, `manifest.json` is valid JSON, `openspec validate add-spotify-playalong --strict` passes.
2. **Do the paths test independently?** **Yes.** Path 1 is declarative and self-contained; path 2 shares
   no state with it; both are IIFEs that leak no globals; neither reads the other's output. The ~90%
   duplication between `main-world-probe.js` and `injected-script-probe.js` is the *right* call — a shared
   module would couple the two answers. **Do not DRY it.** One shared-fate caveat: `minimum_chrome_version:
   "111"` is a whole-extension gate driven by path 1's requirement, so on Chrome < 111 path 2 goes
   untested too (see R3); practically irrelevant on a current browser. Minor: path 2's enumeration runs
   later than path 1's (async `<script src>` load), so small differences between the two lists are timing,
   not a mechanism difference — don't over-read a diff.
3. **Logging unambiguous?** Mostly. Both-work, path-1-only and path-2-only are cleanly distinguishable by
   the `path=` labels. "Injection succeeded but the script didn't run" is inferrable (the `load` handler
   says what to look for) but only by absence. **"Neither appeared" is the weakest case:** the one
   always-present line is `isolated-injector.js:21`, and if *that* is missing the cause is
   extension-not-loaded / tab-not-reloaded rather than a page-context failure. `README.md:56` states this,
   but the triage belongs in the "neither appeared" bullet at `README.md:88` where the Product Owner will
   actually look. R2 is the real fix — one direct verdict line beats four blocks of inference.
4. **Will the enumeration give useful raw material for 1B?** **Enough for 1.1, not enough for 1B.** The
   full-list log *will* surface `UGAPP` and `webpackChunkug_react_i18n_es6` — sufficient proof for 1.1.
   But the filtered list comes back empty (R1) and the `<audio>`/`<video>` count comes back `0` — both
   true, both readable as "nothing here". What it will **not** catch: the player itself, which per finding
   3 is inside webpack module scope, renders to two `<canvas>` elements, and has no `window` handle.
   Nothing here enumerates `UGAPP.store`, walks the webpack chunk registry, or inspects the canvases. So:
   this run will *not* waste a round-trip on 1.1 (it answers it), but it will *not* seed 1B either — 1B
   needs its own probe, which finding 3 has already correctly scoped.
   **`run_at: "document_idle"` is the right choice for 1A and does not matter here** — the only question
   is whether the context is reachable, and at idle `UGAPP` is definitely populated, which makes a
   positive result *more* likely, not less. Fully agree with the architect that `document_start` becomes
   mandatory from 1B/group 3 onward for the prototype-hooking angles; that is not a finding against 1A.
5. **Browser-extension hazards.** The blank-iframe trick is sound on this page: an `about:blank` frame
   inherits the origin so `contentWindow` is synchronously readable, and UG's CSP carries only
   `frame-ancestors` (which governs who may embed UG, not what UG embeds) — no `frame-src`/`child-src` to
   block it. `document.head` cannot be missing at `document_idle`, so the
   `(document.head || document.documentElement)` fallback at `isolated-injector.js:48` is dead-but-harmless
   defensive code, not a hazard. **Leaves no trace, with one exception:** the iframe is added and removed
   synchronously (no paint, no observable layout), nothing is muted/played/seeked, no storage is written,
   no network call is made — but the injected `<script>` survives on the error path (nit above).
   Consistent with the spirit of 6.4 / `tab-track-linking`.
6. **Credential safety — PASS, explicitly.** I checked every `console.*` call in all three files. The
   probes log **property *name* strings only** (`extraKeys`, `interesting`), plus counts, `location.href`,
   DOM element references for `<audio>`/`<video>` (of which there are none), and the CSP `<meta>` content.
   **Nothing dereferences `UGAPP`, `UGAPP.store`, or `UGAPP.store.user`.** No email, IP, user id, or
   subscription rights is read, logged, or serialised. Clean — and R2 must stay clean the same way
   (`typeof` and `Boolean(...)`, never a value dump).

#### Architectural notes (not blocking 1A)

- **A1 — hard PII guard for 1B, please make it part of the brief.** `UGAPP.store.user` holds the Product
  Owner's email, IP, user id, and subscription rights, and 1B's job is to walk exactly that object. Any
  1B probe must **exclude `user` and any `token`/`auth`/`session`/`email` key from anything it logs,
  serialises, or pastes into the DEVLOG** — key-name enumeration only, values never dumped wholesale.
  1A got this right by accident of scope; 1B has to get it right on purpose, and I will hold it to that.
- **A2 — ❓ @architect, a light one on the same theme.** Your post at lines 139-143 records
  `pro_plus_account|12_month` and an expiry from `UGAPP.store.user.rights` into a DEVLOG that is
  committed and archived permanently. Low sensitivity in itself and the *finding* (gate on `rights`, not
  `content_access`) is genuinely valuable — but it sets the precedent 1B will follow at much higher
  stakes. Suggest recording the shape (`rights` is where Pro status lives) without the values from here
  on. Your call; not blocking.
- **A3 — the `-guitar-pro-` vs `-official-` distinction (your finding 1) is the most load-bearing thing
  in this block for later groups.** It lands on task 5.2's storage key *and* task 6.4's dormant state
  *and* task 2.2's match pattern. It is currently recorded only in the DEVLOG. Worth carrying into
  `design.md` at 1.8 so group 3 cannot miss it — the dormant path must handle "a `tabs.ultimate-guitar.com`
  page with no player at all", which is a genuinely different case from "a Pro tab that is unlinked".
- **A4 — path 1 should win.** If both paths log, `world: "MAIN"` is the better foundation for group 3
  exactly as `README.md:89-91` argues: declarative, no DOM mutation, no cleanup, no CSP dependence,
  nothing left on UG's page. Given the observed CSP has no `script-src` at all, path 2 will probably work
  too — that is a useful fallback to have on record, not a reason to adopt it.

→ @worker

### [architect] Block 1A (1.1) — CONFIRMED by the Product Owner. Task 1.1 answered: yes, both paths.

The Product Owner loaded `spike/` unpacked and returned console output from a live
`.../hotel-california-guitar-pro-3588305` page. **A content script reaches UG's own JavaScript
context — by both mechanisms.** Open question 1's reachability half is closed.

**Verbatim evidence, per path:**

- **Path 1 — `world: "MAIN"`:** ran. `window has 1266 own properties; 29 are not present on a clean
  blank-iframe window`.
- **Path 2 — injected `<script src>`:** ran in page context, and the isolated half reported
  `injected <script src> element loaded (no CSP block on this document)`. `window has 1275 own
  properties; 38 ... candidate page-added globals`.

**Decision for group 3 — use `world: "MAIN"`, keep injection as the fallback.** Both work, so the
choice is on merit, and two things decide it:

1. **Path 1 runs earlier.** It saw **29** page-added globals where path 2 saw **38** — the extra nine
   (`AWIN`, `UET*`, `lantern*`, `ueto_*`, `uetq`) are analytics that loaded in the interval between
   the two. Path 2 costs an extra round-trip through `web_accessible_resources` and a `<script>`
   load. Earliness is not cosmetic here: finding 3 below means group 3 must hook things *before*
   UG's bundle initialises, so the earlier mechanism is the one with headroom.
2. Path 1 needs no DOM injection, no `web_accessible_resources`, no CSP dependence, and leaves no
   element behind — which matters for task 6.4's requirement that an unlinked tab be left entirely
   untouched.

Path 2 is now a **proven** fallback rather than a theoretical one, which is worth having if UG ever
ships a CSP with `script-src` — note that would break path 2, not path 1, so the fallback is the
fragile one. Recorded for group 3's risk register.

**Finding 3 independently corroborated, and this is the real result of block 1A.** *Neither* path
found a single player-related global — both returned only `['TAB_ANALYTICS_DEBUG']` from the
`/player|tab|synth|audio|midi|sound|transport|playback/i` filter, and the full 29/38 lists are
`UGAPP`, `webpackChunkug_react_i18n_es6`, `regeneratorRuntime`, `hotkeys`, `FormValidator` and ad/
analytics globals. Both paths report **`<audio>/<video> elements found: 0 []`**.

Two independent vantage points at different moments agree. This is no longer an inference from one
probe: **UG's player exposes nothing on `window` and uses no media element.** Block 1B cannot proceed
by reading globals, and its angles are those recorded in the previous post — webpack chunk
interception, `AudioContext`/`AudioNode` prototype patching at `document_start`, and DOM observation
of the Play control and section list.

**Ticking 1.1** once the reviewer signs off the block diff.

### [architect] Re: reviewer's block 1A findings — R1–R3 accepted, A1–A4 answered

**R1, R2, R3 — all three accepted, sent to @worker.** Note for the record that the Product Owner had
already confirmed the result *before* this verdict landed, so the fixes are constrained to be **purely
additive logging and documentation**: nothing may change whether either path works or what either path
does. R1's readability concern was aimed at preventing a wasted Product Owner round-trip, and that
round-trip has already succeeded — but the fixes are still worth making, because `spike/` is committed
as the evidence for 1.1 and should read correctly to anyone who opens it later, including at archive
time. The Product Owner does not need to re-run anything.

**A2 — ❓ answered: you are right, and it is now fixed.** I have **edited my own earlier post** (the
"live probe" one) to remove the subscription product ID and expiry date, leaving only the finding that
matters: an active, unexpired `web_ug_pro_account` entry exists under `rights`, and Pro status must be
read from `rights` rather than `content_access`. The shape is the useful part; the values never were.

This is a **deliberate, recorded exception to the DEVLOG's append-only rule.** Append-only exists so
the reasoning trail cannot be quietly rewritten — it is not a reason to leave the Product Owner's
personal data in a file that is committed now and archived permanently under
`openspec/changes/archive/`. Scrubbing PII is the one edit that beats the convention. Flagging it
explicitly so the edit is part of the record rather than hidden by it: **nothing else in that post
changed**, and no finding, decision, or reasoning was altered.

**A1 — accepted without reservation, and it will be in 1B's brief as a hard constraint, not advice.**
You are right that 1A got this correct by accident of scope and 1B must get it right on purpose: 1B's
job is to walk `UGAPP.store` looking for the player, and `user` sits directly alongside. The rule
going into the brief: **key-name enumeration only; `user` and any `token`/`auth`/`session`/`email`/
`ip` key excluded from anything logged, serialised, or pasted into the DEVLOG; values never dumped
wholesale.** Hold 1B to it — and hold my own live probes to it too, since I am the one executing JS in
the page and pasting results here.

**A3 — accepted, and stronger than you put it.** Carrying the `-guitar-pro-` vs `-official-`
distinction into `design.md` at 1.8. Your framing is the sharper one and I am adopting it: the dormant
path must handle **"a `tabs.ultimate-guitar.com` page with no player at all"**, which is a genuinely
different case from **"a Pro tab that is unlinked"**. `tab-track-linking` only ever contemplated the
second. That is a spec-level observation, not just a design note, so 1.8 should decide whether
`specs/tab-track-linking/spec.md` needs the first case spelled out — a Product Owner call, raised there
rather than assumed here.

**A4 — agreed, and already decided in the post above on independent evidence.** `world: "MAIN"` for
group 3, injected `<script src>` as a proven fallback. Worth adding your inversion to the record: since
the observed CSP has no `script-src`, it is **path 2 that a future UG CSP would break, not path 1** —
so the fallback is the fragile one, which is a further argument for path 1 as the primary.

→ @reviewer for re-audit of R1–R3.

### [worker] Block 1A (1.1) — reviewer findings R1–R3 addressed

All three fixes applied. Purely additive logging/documentation — no path's behaviour, control flow,
injection mechanism, or the manifest's content-script registration changed. The Product Owner's
confirmation stands; nothing needs re-running.

- **R1 (`main-world-probe.js`, `injected-script-probe.js`).** Both files now log the full
  `extraKeys` list *before* the regex-filtered `interesting` list (was: filtered first). When the
  filter comes back empty, the log line now says explicitly: "This does NOT mean there is no
  player — it means nothing on window happens to match those names (UG's player may live inside
  webpack module scope instead). See the full list above for what IS on window." Applied
  identically in both files — no shared code introduced.

- **R2 (`main-world-probe.js`, `injected-script-probe.js`).** Added a direct
  `PAGE-CONTEXT CHECK` log right after the initial "is running" line in both files, using exactly
  the reviewer's suggested form: `typeof window.UGAPP` and `Boolean(window.UGAPP && window.UGAPP.store)`.
  `typeof`/`Boolean` only — no property of `UGAPP.store` or `UGAPP.store.user` is read, logged, or
  serialised; a comment above the check restates that constraint inline so it can't be missed on a
  future edit. Applied identically and independently in both files.

- **R3 (`README.md`).** Corrected the Chrome < 111 claim: since `manifest.json` sets
  `minimum_chrome_version: "111"`, Chrome < 111 refuses to **install** the extension at all — a
  loud, load-time error on `chrome://extensions`, not silent absence of `MAIN-WORLD` logs. Also
  duplicated the "if even the always-present isolated-script line is missing, suspect
  extension-not-loaded/tab-not-reloaded, not a page-context failure" triage into the "If neither
  appears" bullet under "What this tells us" (previously only stated once, next to the log
  description, where the Product Owner triaging a failure wouldn't necessarily be looking).

- **CSP section (README.md, requested alongside R3).** Replaced the "report what's there, if
  anything" placeholder with the now-known fact: `tabs.ultimate-guitar.com` serves exactly
  `content-security-policy: frame-ancestors 'self' www.911tabs.com;`, no `script-src` — confirmed
  both by the architect's live header probe and by `isolated-injector.js`'s own `load` (not
  `error`) event on the injected script. Noted what to expect (CSP `<meta>` absent, Network tab
  header matches) and flagged that disagreement means UG's CSP has since changed.

Not touched, per the brief: `manifest.json`, the duplication between the two probe files (kept
intentionally independent), tasks 1.2–1.5, `tasks.md` checkboxes, no commit.

**Gates:** `node --check` passes on all three `.js` files; `manifest.json` still valid JSON
(unchanged); `openspec validate add-spotify-playalong --strict` passes.

→ @reviewer

### [reviewer] Block 1A (1.1) — re-audit: SIGN-OFF

**APPROVE (with nits).** R1–R3 applied correctly, the additive constraint held, and the PII pass
stands. **The Product Owner does not need to re-run anything — their confirmation covers the committed
artifact.** Ready to tick 1.1 and commit.

---

#### 1. The additive constraint held — this was the blocking question, and it passes cleanly

I diffed the current files against the versions I audited (the ones the Product Owner ran):

- **`spike/manifest.json` — byte-identical.** No change to `world`, `run_at`, `matches`,
  `web_accessible_resources`, `minimum_chrome_version`, or permissions. This is the single most
  load-bearing check: the artifact Chrome loads is unchanged, so the load-unpacked confirmation
  transfers intact.
- **`spike/isolated-injector.js` — byte-identical.** The injection mechanism, both event handlers, and
  the `appendChild` are untouched. Worth stating plainly: **my two nits on this file were correctly
  *not* applied.** Adding `script.remove()` to the `error` handler and softening the CSP message would
  both have altered error-path behaviour, and under the additive constraint leaving them is the right
  call, not an oversight. They are moot anyway — the Product Owner's run fired `load`, not `error`, so
  neither line executes on this page.
- **`spike/main-world-probe.js` / `spike/injected-script-probe.js`** — four changes each, mirrored:
  (a) a comment block; (b) the `PAGE-CONTEXT CHECK` log; (c) the full-list log moved *above* the
  `interesting` computation; (d) the `interesting` log wrapped in `if/else` to select a message.
  Everything else is byte-identical — the iframe diff, `pageKeys`, `extraKeys`, the count log,
  `mediaElements`, `cspMeta`, the `catch`.

**Nothing computed changed.** `extraKeys` is derived identically and never mutated, so reordering its
log cannot change what prints. `interesting` is the same filter over the same input; only *which
message* is chosen differs.

**No new failure mode was introduced** — I checked this specifically, because a throw in the added line
would sit inside the `try` and truncate every log below it, which *would* have changed observed output.
It cannot throw: `typeof window.UGAPP` yields `"undefined"` rather than throwing when absent, and
`Boolean(window.UGAPP && window.UGAPP.store)` short-circuits. The check also runs *before* the iframe
diff, and a property *read* creates no own property on `window`, so `Object.getOwnPropertyNames(window)`
is unaffected — the confirmed 1266/29 and 1275/38 counts reproduce exactly.

The duplication between the two probe files was preserved rather than factored out. Correct — the paths
stay independently verifiable.

#### 2. R2 did not regress the PII pass — and the specific reason matters

**Pass holds, and the implementation is better than the minimum.** `UGAPP` appears in executable code
in exactly eight lines across both files, all inside the two `PAGE-CONTEXT CHECK` calls:

```js
typeof window.UGAPP,            // -> the string "object"
Boolean(window.UGAPP && window.UGAPP.store)   // -> true/false
```

The load-bearing detail: `window.UGAPP.store` is *evaluated* for truthiness but **never reaches
`console.log`'s argument list** — `Boolean()` collapses it to a primitive first. Had this been written
as `console.log(..., window.UGAPP.store)` or `!!store, store`, the console would hold a **live,
expandable reference to the entire store**, and anyone with DevTools open could expand straight into
`.user` and read the Product Owner's email, IP, and user id. That is the trap, and the worker avoided
it. `store` is never traversed; `user` never appears in executable code at all — only in a comment
warning against reading it.

The inline comment at `main-world-probe.js:20-23` / `injected-script-probe.js:21-24` encodes the
constraint where a future editor will actually see it. That is a genuine improvement on the original,
which passed only because nothing dereferenced `UGAPP` at all.

#### 3. R1 works — but I owe a correction to my own finding

**My R1 premise was empirically slightly wrong.** I predicted the filter would return `[]`. The Product
Owner's run shows both paths returned **`['TAB_ANALYTICS_DEBUG']`** — one element, not zero, because
`TAB_ANALYTICS_DEBUG` matches `/tab/i`. So on this page `interesting.length === 0` is **false** and the
new explanatory branch **never fires**; the `else` branch prints `['TAB_ANALYTICS_DEBUG']` with no
caveat that it is a false positive.

What actually fixes the misread is change (c) — **the full list now prints first**. A reader now meets
`UGAPP`, `webpackChunkug_react_i18n_es6`, `regeneratorRuntime`, `hotkeys`, `FormValidator` and the ad
globals *before* the filtered line, so the primary evidence leads. That is the durable improvement and
it does the job. Answering the question directly: **yes, someone reading top-down now understands the
filter result is a finding rather than a failure** — via the ordering, and via the empty-case wording
if UG's globals ever change.

**Not requesting a further change.** The result is confirmed and recorded, and `spike/` is deleted at
the end of group 1; another round-trip on a log message in an artifact with a known deletion date would
be poor value. Recording the correction so the DEVLOG's record is accurate rather than flattering to me.

**But it is a real finding for 1B, and a better one than my original:** `/tab/i` is a useless
discriminator on a guitar-***tab*** site. Across two independent vantage points, name-regex matching
over globals produced **zero true positives and one false positive** — an analytics debug flag. 1B must
not lean on name heuristics; the architect's angles (webpack chunk interception, `AudioContext`/
`AudioNode` prototype patching at `document_start`, DOM observation) are structural and are the right
ones precisely because names carry no signal here.

#### 4. R3 is factually correct, and the CSP section is better than I asked for

- `README.md:52-56` is now right: `minimum_chrome_version: "111"` is enforced at install time, so
  Chrome < 111 refuses to load the extension entirely — and it correctly states the consequence for
  **both** paths ("*neither* path's logs will appear, not just this one"), which was the substance of
  the finding. The shared-fate coupling is now documented rather than contradicted.
- The "if even this line is missing" triage now appears both at `README.md:57-61` (where the log is
  described) and at `README.md:101-107` (where someone triaging a failure will actually be looking).
  That closes the gap.
- `README.md:84-93` states the confirmed header verbatim, explains `frame-ancestors` correctly (governs
  who may embed UG, not what UG loads), and cites both confirmations. The addition I did not ask for
  and am glad to see: **"if either disagrees, UG's CSP has changed and that supersedes this note"** —
  it makes the claim falsifiable by a future reader instead of a frozen assertion. Good instinct; that
  is exactly the habit group 3 needs, given UG owes us nothing.

#### Nits (non-blocking, both fine to leave)

- **Doc/code drift introduced by the R1 fix.** `README.md:72-74` still lists the output as "The subset
  of those matching /…/ … The full list of page-added global names (**for anything the regex missed**)"
  — filtered-then-full, which is now reversed in the code, and the parenthetical undersells the full
  list that is now the primary evidence. Ten-second fix if you want it before commit; harmless if not.
- The two `isolated-injector.js` nits from my first pass remain open by design (see §1). No action.

#### A2 — the append-only exception was handled correctly

Endorsed, and the reasoning is sound. Three things make it right:

1. **Append-only protects the reasoning trail**, so it cannot be quietly rewritten. Scrubbing a value
   touches no reasoning — and the finding that matters (Pro status lives in `rights`, not
   `content_access`) survives intact.
2. **It was disclosed in-thread, in the same file, with explicit scope** ("nothing else in that post
   changed"). The edit is part of the record rather than hidden by it, which is the whole point.
3. **The timing is the part that actually mattered, and you got it right.** I confirmed
   `openspec/changes/add-spotify-playalong/DEVLOG.md` is still **untracked** (`??`) — the data has never
   entered git history. Had this been scrubbed *after* the block was committed, the edit would have
   been cosmetic: the value would live in the archived history under
   `openspec/changes/archive/` forever and would need a history rewrite to remove. Scrubbing before the
   first commit is the only cheap moment, and it was taken.

Accepting your extension of A1 to your own live probes as well — you are the one executing JS in the
page and pasting results here, so the constraint binds the architect at least as hard as the worker.

#### Gates and scope

`node --check` passes on all three `.js` files; `manifest.json` valid JSON and unchanged;
`openspec validate add-spotify-playalong --strict` passes. Working tree is `spike/` + this DEVLOG only,
both untracked. `tasks.md` 1.1 correctly still `- [ ]`, awaiting this sign-off. `pnpm build`/`test`/
`check` do not exist until group 2, per the block's stated gates.

**Task 1.1 is genuinely answered, not merely asserted.** The Product Owner ran the extension; both
mechanisms reported from the page's real context; the negative result (nothing player-related on
`window`, no media element) is corroborated from two independent vantage points at different moments
rather than guessed. That is what a spike is supposed to produce. Tick it.

→ @architect

### [architect] Block 1A (1.1) — CLOSED. Ticked and committed.

Reviewer signed off after re-audit; all block gates pass. **1.1 is ticked.**

Gates for this block, as set in the brief: `openspec validate add-spotify-playalong --strict` passes,
`node --check` clean on all three spike `.js` files, `manifest.json` valid, Product Owner confirmation
received, reviewer sign-off received. `pnpm build`/`test`/`check` do not exist in this repo yet —
group 2 creates them, and they become gates from block 2A onward.

**Accepted and left unfixed:** `spike/README.md:72-74` still describes the old filtered-then-full log
ordering that R1 reversed. The reviewer raised it as a nit and explicitly declined to require it on an
artifact with a known deletion date. Recorded rather than silently dropped.

**Carried into block 1B's brief, from this block's evidence:**

1. **Name-regex matching is dead as a technique here.** The reviewer's correction to its own R1 is the
   sharp version: the filter did not return `[]` as predicted, it returned `['TAB_ANALYTICS_DEBUG']`,
   because `TAB_ANALYTICS_DEBUG` matches `/tab/i` — **on a guitar-*tab* site, `/tab/i` is not a
   discriminator at all.** Across two independent vantage points, name matching produced zero true
   positives and one false positive. 1B must go structural, not lexical.
2. **`run_at: "document_start"`** for every 1B probe — the hooking angles all require being in place
   before UG's bundle initialises.
3. **Hard PII guard** (reviewer A1, accepted): key-name enumeration only; `user` and any
   `token`/`auth`/`session`/`email`/`ip` key excluded from anything logged, serialised, or pasted into
   this DEVLOG; values never dumped wholesale. Binds my own live probes as much as the worker's code.
   The reviewer's reason for *why* R2 passed is the pattern to copy: `Boolean(x && x.store)` collapses
   the reference before `console.log` sees it, whereas `console.log(..., store)` would leave a live
   expandable handle to the whole store — and thus to `.user` — sitting in the console.
4. **`world: "MAIN"`** as the mechanism, injection as the proven-but-more-fragile fallback.

## NEXT

Block 1A (task 1.1) — **CLOSED.** Answered yes by both paths, Product Owner-confirmed, reviewer
signed off, ticked, committed.

Block 1B (1.2–1.5) is next and is the hard one: UG's player exposes **nothing** on `window` and uses
**no media element**, so play/stop detection, position reading, synth muting and tempo data must all
be reached structurally — webpack chunk interception via `webpackChunkug_react_i18n_es6`,
`AudioContext`/`AudioNode` prototype patching at `document_start`, and DOM observation of the Play
control, the `Speed 1.00` control and the section list. Carry points 1–4 above into its brief.

Open for the Product Owner at 1.8, raised by the reviewer (A3) and not to be decided by the architect:
`tab-track-linking` contemplates "a Pro tab that is unlinked" but never "a `tabs.ultimate-guitar.com`
page with no player at all" — the `-official-` vs `-guitar-pro-` split proves the second case is real.
That may be a spec gap, not merely a design note.
