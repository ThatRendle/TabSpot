# RECIPE — block 3E `document_start` load recorder (live run)

Answers whether UG emits an initial per-part volume roster on load — the question 3.4's un-mute is
blocked on (design.md decision 12). You do not need to read the source to run this; the recorder tells
you the answer, including whether the answer is trustworthy.

**Round 2.** The seven-case verdict below replaces round 1's four — several of that round's answers
turned out to be reported with more confidence than the recorder had actually earned, in both
directions. The one that mattered most: a load that emitted nothing could be made to look like a
*positive* answer by touching two part faders in the console before reading the verdict. **Rule for
this run: read `verdict()` and `dump()` before you touch anything else on the page — faders included.**

## Setup

1. `pnpm dev`, then load `.output/chrome-mv3-dev/` as an unpacked extension in Chrome Dev (or reload it
   if already loaded — this block adds a **new** content script, `load-recorder.js`, alongside the
   existing one; reloading the extension picks it up). It is **DEV-only**: `pnpm build` (the production
   build) never includes it at all — not even inertly — so nothing here reaches the shipped extension.
2. Open a UG Pro tab page you can play. **Do not reload it yet** — the recorder starts polling the
   instant a fresh page load begins, so the run you care about is the reload in the next step, not this
   one.

## Run

1. Reload the tab page (F5 / Cmd+R). This is the load being measured — the recorder starts as soon as
   the page starts loading, before you can type anything.
2. Once the page has finished loading and the tab is playable, open DevTools → Console on that tab (the
   default JS context — this runs `world: 'MAIN'`, same as `window.__tabspot`).
3. **Before doing anything else on the page** — no play, no pause, no touching a part fader — run:
   ```js
   window.__tabspotLoad.verdict()
   ```
4. Paste the result here (or into the DEVLOG). It looks like:
   ```js
   { case: 'roster-observed' | 'partial-part-state' | 'post-load-activity-only' |
           'no-emissions-negative' | 'race-lost' | 'module-never-found' | 'hook-integrity-lost',
     reason: '...' }
   ```
5. **Acceptance check, before trusting anything else:** run `window.__tabspotLoad.dump().hookedNames`.
   If this is a non-empty array containing at least `onScoreLoadingStarted`, the recorder genuinely
   started and was listening — the rest of this recipe is meaningful. If it's `[]` or missing, see
   "If something looks wrong" below before reading anything else as an answer.
6. Also run and paste:
   ```js
   window.__tabspotLoad.dump()
   ```
   This carries the full picture behind the verdict: `pollsAttempted`/`maxPolls`, `moduleFoundAtMs`,
   `hookInstalledAtMs`, `hookedNames` (every `on*` member that got hooked this load), `hookFailures`
   (any member that existed but couldn't be hooked, and why), `compromisedNames` (any hooked name UG or
   Emscripten has since reassigned), `windowStartMs`/`windowEndMs` (the load window the verdict reasoned
   about), `partShapedEvidence` and `ambiguousEvidence` (every call that looked plausibly part-related,
   in or out of the window), `log` (every recorded `(name, args, t)` call, duplicates included — expect
   several close together, same as `onPartAudioStateChanged`'s known 3–5-per-value behaviour), and
   `firstEmissionMsSinceHook` (how long after the hook installed each hooked callback first fired, or
   `null` if it never did — copy this as JSON and it will still say `null`, not silently vanish).

Only **after** both of the above are captured is it safe to interact with the page (play, pause, touch a
fader) if you want to explore further — anything you do after this point cannot retroactively taint the
verdict you already have on record.

## Reading the verdict

- **`roster-observed`** — the hook caught per-part emissions covering ≥2 distinct part indices, and both
  ends of the load window are proven. This is a *candidate* roster, not a settled one: the recorder
  classifies purely by argument shape (a small integer index paired with a 0..1 float) and cannot know
  whether the named callback is actually per-part — a callback such as `onGeneralAudioStateChanged` can
  produce this same shape from an ordinary general-volume change. **Read the reason for the callback
  name it caught, then confirm by hand (against `dump().partShapedEvidence`) that callback is genuinely
  per-part before briefing 3.4 to restore from it.**
- **`partial-part-state`** — some part-shaped (or roster-shaped) evidence turned up inside the window,
  but not enough to prove a *full* roster — e.g. only one part index, or the window hasn't closed yet.
  Not a stop, not a go: look at `partShapedEvidence`/`ambiguousEvidence` in `dump()` by hand, and — same
  caveat as `roster-observed` — the callback carrying the evidence still needs a human judgement on
  whether it's per-part at all; that call is yours, not the recorder's.
- **`post-load-activity-only`** — part-shaped evidence exists, but only *after* the load window closed
  (past `onScoreLoaded` + 2s). This is the shape a stray fader touch produces — it says nothing about
  what UG does on load, in either direction.
- **`no-emissions-negative`** — both `onScoreLoadingStarted` and `onScoreLoaded` fired, proving the whole
  load sequence was observed, nothing part-shaped or roster-shaped fired anywhere in between, and every
  `on*` member currently on the module was successfully hooked (no `hookFailures` — that's the one thing
  that still forces `hook-integrity-lost` instead, unconditionally). **This is the only case that can be
  a genuine, definitive negative — and whether it is one this time depends on the reason text, which
  says so itself.** With no "Gap(s)" line it reads *"A definitive negative on every channel covered for
  the whole load; stop pursuing this route"*, and that is actionable as it stands. With a "Gap(s)" line
  it reads *"a negative on every channel covered for the whole load — judge the gap(s) below before
  stopping"*, and stopping is **your** call, not the recorder's. **If the reason includes a "Gap(s)" line**, one
  or more channels were only hooked *after* the load itself started (`onScoreLoadingStarted`'s own
  timestamp, not when this recorder happened to install) — an ordinary Emscripten trickle, not treated as
  disqualifying on its own, but named because this recorder cannot rule out that channel missing an early
  emission in that gap. Read the gap(s) named — a 1ms gap and a 500ms gap on an unnamed callback are
  different situations, and only you can judge which, not the recorder.
- **`race-lost`** — coverage of the load's start could not be proven. The reason names which situation it
  is, each with its own next step: nothing was hooked at all despite polling continuously through the
  window — either because the module never appeared with anything hookable on it (a module-shape
  problem — this is distinct from `module-never-found` below: the module *was* found, it just has
  nothing usable to hook), or because discovery may have found the module only after Emscripten had
  already finished assigning its callbacks (reloading the same way is unlikely to help either way — a
  different hooking mechanism may be needed); `_xtzMainWasmModule` has no own `onScoreLoadingStarted`
  member at all (a module-shape problem, not a timing one — no amount of waiting or hooking earlier fixes
  it); or it was hooked but hasn't fired (the load may not have reached that point yet, or this page's
  sequence never calls it). **Inconclusive** either way. If the reason mentions part-shaped emissions in
  `dump().partShapedEvidence`, read those before deciding what to try next — they may already answer the
  question even though this run couldn't prove it was watching from the start.
- **`module-never-found`** — `_xtzMainWasmModule` itself never appeared on the page at all. The reason
  says whether polling is still running or the budget (20,000 polls) was exhausted, plus the last scan's
  own failure message — check that before re-running. **If the module *was* found but had nothing
  hookable on it, the verdict is `race-lost`, not this** — read that bullet instead.
- **`hook-integrity-lost`** — the log cannot be trusted as complete, for one of two reasons named in
  `dump()`, and **the right next step depends on which**:
  - `dump().compromisedNames` non-empty — a callback we hooked has since been reassigned by UG or
    Emscripten. **Paste `dump()`, then reload and re-run once**: this is a race with UG's own assignment
    of its callbacks, the same kind `race-lost` names elsewhere — a different load may not lose it.
  - `dump().hookFailures` non-empty — a member existed but could not be hooked at all (its message names
    why, typically a non-writable property). **Paste `dump()` and stop; this is not retryable by
    reloading the same way** — it's a property attribute UG defines, not timing.
  A channel hooked a poll or two late no longer lands here on its own — see `no-emissions-negative`'s
  "Gap(s)" note above for that case instead. If the reason also mentions part-shaped emissions, read
  those in `dump().partShapedEvidence` before deciding what's next either way.

## If something looks wrong

If `window.__tabspotLoad` itself is `undefined`: the DEV build isn't loaded on this tab, or you're not
on `tabs.ultimate-guitar.com` — reload the extension, then the tab, and try again.

If `window.__tabspotLoad` **exists** but `verdict()` returns `case: 'module-never-found'` with a reason
starting `"startLoadRecorder threw during setup"`: the recorder itself failed to start (a bug, not a
missing tab) — paste the reason text into the DEVLOG rather than reloading and retrying; reloading won't
fix a startup bug.

## What this run cannot break

The recorder is read-only — it hooks and forwards, it never calls a setter, and it never mutates UG.
Nothing here needs a restore step; you can reload as many times as you like to re-run it.
