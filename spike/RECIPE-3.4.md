# RECIPE — block 3.4 mute investigation (live run)

Run this on a live Ultimate Guitar Pro tab page, with the TabSpot DEV build loaded as an unpacked
extension. Everything is driven from the DevTools **console** on that tab — the default JS context,
not the extension's own context (the content script runs `world: 'MAIN'`, so `window.__tabspot` and
`window.tabspotMuteProbe` both land on the page's own `window`).

Answers four questions:

- **Q1** — which mechanism actually silences UG's synth in the MIDI default (the mode a tab opens in)?
- **Q2** — does the winning mechanism freeze the position clock 3.3 reads?
- **Q3** — does position reporting look different once you switch to `LISTEN BACKING TRACK`?
- **Q4** — what does UG's `PRO`/`CHORDS` toggle look like through TabSpot's `onFailure`?

You do not need to read `spike/mute-probe.js` to run this. Nothing here uses `prompt()`/`confirm()`/
`alert()` — the page and the console stay responsive throughout.

## The cost of this round, stated up front

**This probe never restores anything in-page. A page reload is the only restore path.** Rounds 1–3
each tried a different way to prove and reverse a candidate in-page to save you a reload, and each one
produced a fresh way to lie about it. That's gone now, on purpose, in exchange for this: **the recipe
below reloads the tab and re-pastes the script five times, end to end** — once after each of the four
candidates, plus the final pass for Q3/Q4. Each reload costs you a re-paste of `spike/mute-probe.js`,
which is one line to select-all-and-run again. In exchange, nothing this probe reports can be an
artefact of a restore that didn't actually happen — there isn't one to get wrong.

Your findings (samples and ear judgements) **do** survive every reload automatically, via
`sessionStorage` — you never need to copy anything down mid-run. What does **not** survive a reload,
deliberately, is the MIDI baseline: every page load records its own, via `tabspotMuteProbe.baseline()`
— a dedicated command, not `sample()` with a label — which never collides with a baseline rehydrated
from an earlier page load, so it types identically on every single pass.

## Acceptance check for this recipe

If you ever change this file or the probe, re-walk it end to end and confirm: **five loads, four
judgments, no refusals, typing exactly what this recipe says on every pass.** That is: page-load →
`baseline()` → `apply(<candidate>)` → `sample(<label>)` → `silent()`/`audible()` → reload, four times
(one per candidate), plus the final Q3/Q4 pass — and `tabspotMuteProbe.report()` at the end shows four
entries under `judgments`, none of them produced by retyping a refused command with a different label.

## Setup

1. Build and load the DEV build if it isn't already loaded: `pnpm dev`, then load
   `.output/chrome-mv3-dev/` as an unpacked extension in Chrome Dev.
2. Open a UG Pro tab page you can play (any bass/guitar tab with playback). Leave it in the **MIDI
   default** — do **not** turn on `LISTEN BACKING TRACK` yet.

## The loop — repeat once per candidate (four passes total)

Candidates, in the order `surface()` prints them (increasing invasiveness — do not reorder):
`setPartVolume`, `setPlayableParts`, `selectSinglePart`, `audioContextSuspend`.

### 1. Load

Open DevTools → Console on the tab (or just switch to it if it's already open), paste the entire
contents of `spike/mute-probe.js`, press enter.

**What you should see** — one of:

- `[tabspotMuteProbe] installed as window.tabspotMuteProbe. Start with probe.surface(), then record the
  mandatory MIDI baseline for THIS page load (see spike/RECIPE-3.4.md) before applying anything.` — a
  brand-new run; this is what you'll see on your very first paste.
- `[tabspotMuteProbe] started run <id> for this page (<href>).` — same as above, plus the run id it just
  stamped.
- `[tabspotMuteProbe] already installed on this page load — keeping the existing probe and its state …`
  — you pasted the script again on a page load that already has a live probe. This is a no-op by
  design: the existing probe (and whatever it has already applied or baselined) is kept, not replaced.
  Nothing to do — just carry on with the next command in this pass. **If you just edited
  `mute-probe.js`, this message means your edit did NOT take** — a re-paste never replaces a live probe.
  Reload the page first, then paste the edited file.
- `[tabspotMuteProbe] rehydrated run <id> (started <time>, href matches this page): N sample(s), M
  judgment(s) carried over. Check this is the run you expect …` — this is a continuing run, picked back
  up after a reload. **Check it**: does the run id match what you expect to still be running, and do the
  sample/judgment counts look like where you left off? If yes, carry on. If not — e.g. you're starting a
  fresh sitting on a tab you used hours ago — run `tabspotMuteProbe.startFreshRun()` before continuing.
- A `console.warn` naming a **DIFFERENT page** (a different `href`, a different `runId`, with its sample
  and judgment counts) and saying it was **NOT adopted**. This means `sessionStorage` held a payload from
  another URL — most likely a different song, or an old sitting on this same tab. This page load starts
  its own fresh run automatically; the old data is left alone until this run's first `sample()` or
  judgement overwrites it. If you need that old data, copy it out of the printed warning before doing
  anything else this pass.
- `[tabspotMuteProbe] not installed: window.__tabspot is missing …` — the DEV build isn't loaded on this
  tab. Reload the extension, reload the tab, and re-paste.

From here on, everything is a command typed into the console. Several return a `Promise` — **always
type `await` in front of them**, DevTools' console supports top-level `await` directly. Never paste two
of these calls back to back without `await`-ing the first: `sample()`/`baseline()` refuse a second
concurrent call rather than silently corrupt the first (you'll see it named in the error), and
`apply()` claims its slot before its mutation runs, so a second `apply()` fired without awaiting the
first is refused by name too, not silently landed alongside it. `apply()` also refuses outright while a
`sample()` or `baseline()` window is still open — if you paste an `apply(...)` call before a running
`baseline()` finishes its 3 seconds, it now names the in-flight sample and refuses rather than letting
the mutation land mid-window and get filed as part of that baseline.

### 2. (Optional) discover the raw surface — read-only, informational only

```js
tabspotMuteProbe.surface()
```

Two tables, and this touches nothing on the page — run it as many times as you like. It no longer
forecasts or decides anything: `apply()` doesn't consult it, and neither should you when deciding what
to do next — it's here so you and whoever implements 3.4 can see what's actually on the live object.

1. **Matching members** — every `xtzApi` member (including inherited/prototype ones — `xtzApi` is a
   class instance) whose name contains "part", "volume", "mute", "solo", "playable", or "select".
2. **Candidate surface** — one row per candidate: `present`, `arity`, `skip`/`skipReason`. That's all it
   reports now; there is no restore-path forecast to show.

### 3. The mandatory MIDI baseline — every page load, no exceptions

**Do this before touching any candidate, even if `report()` shows a baseline sample from a previous
pass.** The baseline gate is scoped to this page load only and is never carried over by a reload — that
is deliberate, so a control taken on a different page can never satisfy it. Press UG's play button,
then type **exactly this, every pass**:

```js
await tabspotMuteProbe.baseline()
```

`baseline()` is its own command, distinct from `sample()` — it mints its own label internally each
time, so it never collides with a baseline recorded on an earlier page load and rehydrated into this
one. You never need to think about labels here; just type the same line every pass.

**What you should see:** a table with `push`/`pull` rows, both showing `advanced: true` (or at least
one of the two — some engines may only push reliably). If you instead see `advanced: false` or
`'no-data'` on both, UG likely wasn't actually playing — press play and run `tabspotMuteProbe.baseline()`
again (safe to repeat; each call is independent). Every call to `apply()` this page load refuses until
this has succeeded once — `advanced` means nothing without a control that shows the clock genuinely
moves when nothing is applied.

If instead you see `ok: false, reason: 'candidate "…" is already applied this page load …'`, this page
load already has a candidate applied — a baseline taken now would be measuring a muted page, not a
control, so `baseline()` refuses outright rather than record a table that looks like a control but
isn't. This means you're on a dirty page — reload before continuing this pass.

### 4. Apply this pass's candidate

**Press UG's play button first**, before this step, if it isn't already playing — you need the tab
actually playing, both to judge silence by ear and because `audioContextSuspend` will refuse outright
otherwise.

```js
await tabspotMuteProbe.apply('setPartVolume')   // substitute the candidate id you're testing
```

**What you should see if it worked:** `applied "…". <note>. The page is dirty now — this probe does not
restore it. Listen now, then …`. The real mutation has happened — there is nothing proven, nothing
staged, and nothing to undo in-page.

**If instead you see `ok: false`,** it's a finding, not an error to work around — note the `reason` and
move on. There are seven distinct refusal shapes:

| refusal | what it means | what to do |
|---|---|---|
| `unknown candidate "…"` | you mistyped the id | re-check the id against `surface()`'s table |
| `no MIDI baseline recorded yet on THIS page load` | you skipped step 3, or it happened on an earlier page load | run step 3 now, on this page load |
| `candidate "…" is already applied this page load — this probe never restores in-page. RELOAD THE PAGE …` | you called `apply()` twice this pass | this is the "one candidate per page load" rule — reload and start this candidate's pass over |
| `candidate "…" is not applicable: … is not present on this xtzApi …` | the candidate genuinely doesn't exist on this build | record it as absent and move to the next candidate |
| `a sample ("…") is in progress — await it before calling apply()` | a `sample()`/`baseline()` window is still open — most likely you pasted `apply()` without `await`ing the previous line | wait for the sample to print, then call `apply()` again; nothing was applied, so the pass is intact |
| `no MIDI baseline is on record for this run …` | the baseline was taken, but `startFreshRun()` since discarded it | run step 3's `baseline()` again on this page load |
| the mutation itself threw (e.g. `setPartVolume(0, 0) threw immediately — no part could be muted`, `audioContext.state is "…", not "running" …`, `selectSinglePart(0) threw: …`) | the underlying call failed | note the exact reason; for the `audioContext` case, press play and retry — for the others it's itself a finding worth recording |

A **partial** success (e.g. `setPartVolume` mutes parts 0–1 before something throws on part 2) still
reports `ok: true` and names exactly how many/which parts it touched — nothing is rolled back, and
nothing claims otherwise. Whatever is on the page after `apply()` — full mutation, partial, or none —
is what step 6's reload will clear.

### 5. Listen, then measure the clock

While it's applied, **listen**. Then measure the clock — this doubles as Q2 for whichever candidate this
pass is testing:

```js
await tabspotMuteProbe.sample('setPartVolume-during')   // use a distinct label each pass
```

**What you should see:** one table with a `push` row and a `pull` row. Each row shows what it *asked
for* beside what it *got*: `pull` shows `requested` (timer ticks fired) and `received` (responses that
actually arrived) — if `requested` is much bigger than `received`, the engine went quiet partway
through, which is itself a finding, not silence in the data. Read `advanced` as one of three things:

- `true` — the clock moved during the window (needs 2+ decoded points).
- `false` — 2+ points decoded cleanly and the clock did **not** move. This is the real clock-freeze
  finding Q2 is about.
- `'no-data'` — fewer than 2 points decoded (check `decodeErrors`/`pullErrors`, and for `pull`, whether
  `received` is far below `requested` — that's *not* evidence of a frozen clock, just a failed sample
  window). **This is the one you're most likely to hit.** It is not a refusal and not an error — retry
  the same command with a **different label** (e.g. `-2` appended: `'setPartVolume-during-2'`), the same
  way step 3 tells you `baseline()` is safe to repeat. Retyping the *exact same* label instead gets you
  `label "…" was already recorded` — actionable, but not the fix; change the label and sample again.

Also printed: the window you asked for vs. the window you actually got (`durationRequestedMs` /
`durationElapsedMs`) — they should be close; a big gap means something (a breakpoint, a slow tab) ate
time mid-sample.

### 6. Record your verdict

Call **exactly one** of `silent()`/`audible()`, plus `note()` if you want to add something:

```js
tabspotMuteProbe.silent()          // the synth was silent
tabspotMuteProbe.audible()         // the synth was still audible
tabspotMuteProbe.note('anything else worth recording — e.g. only some parts silenced')
```

These file against whichever candidate is currently applied and refuse if nothing is.

### 7. Reload — this pass's restore

```js
// nothing to run — just reload the tab page
```

Reload the tab. That is the entire restore step; there is no in-page equivalent and nothing else to
call. Go back to **1. Load** for the next candidate. Once you've been through all four, move on to the
final pass below.

## Final pass — Q3 (backing-track mode) and Q4 (failure classification)

This is a fifth page load: **1. Load** again (fresh paste), and this time **do not** `apply()` any
candidate — you're not testing a candidate this pass.

### Q3 — backing-track mode

1. Run the mandatory baseline (step 3 above): `await tabspotMuteProbe.baseline()`, in the MIDI default,
   before switching modes — this pass's own comparison point.
2. Turn **`LISTEN BACKING TRACK`** on in UG's player.
3. Press play, then:
   ```js
   await tabspotMuteProbe.sample('backing-track-baseline')
   ```
4. Compare its `push`/`pull` `decoded`/`advanced`/`cadenceMs` against the `midi-baseline#…` sample you
   just recorded (`tabspotMuteProbe.report()` shows both, carried over from every earlier pass this
   run — look for the entry under this pass's `baseline()` label). Note anything different — cadence,
   or one source going quiet where the other doesn't (check `requested` vs. `received` on the pull row).
5. Turn `LISTEN BACKING TRACK` back off.

### Q4 — failure classification (the dev handle, not the probe)

This step doesn't use `tabspotMuteProbe` at all — it uses `window.__tabspot`, the same dev handle
group 3 already built. The probe's position hooks and `window.__tabspot`'s interop hooks touch the same
`_xtzMainWasmModule` callbacks, and the probe refuses to install *or keep* its own hooks while
`window.__tabspot.interop` is attached — checked on **every** `sample()` call, not just the first. If you
call `sample()` after `attach()` below without `detach()`-ing first, it will be refused every time you
try, not just once.

```js
window.__tabspot.attach()
```

**What you should see:** `{ ok: true, interop: {...} }`. If `ok: false`, note the `reason` and stop —
something about the live page has changed since 3.2–3.4 landed.

```js
const unsubscribeQ4OnFailure = window.__tabspot.interop.onFailure((failure) => console.log('[Q4] onFailure:', failure, 'at', performance.now()))
```

Now, in UG's UI, click the **`PRO` ⇄ `CHORDS`** toggle. Watch the console.

**What you should see:** either an `onFailure` log within a couple of seconds, or nothing. Record:

- did it fire at all, and if so how long after the click (roughly)?
- which `kind` (`'xtz-api-unreachable'`, `'hook-uninstalled'`, `'pull-unresponsive'`, or
  `'mute-callback-unavailable'`) and what `reason` string?
- if it did **not** fire within ~5 seconds, note that too — a toggle that changes nothing `onFailure`
  currently models is itself a finding for 3.5.

Toggle back to `PRO` when done, then:

```js
unsubscribeQ4OnFailure()
window.__tabspot.detach()
```

That's the whole run. There's no `restoreAll()`/cleanup step — a reload always puts the page back to
clean, and this pass didn't apply a candidate to begin with.

## When you're done

```js
tabspotMuteProbe.report()
```

**Where this data lives:** everything `report()` shows (samples, ear judgements, run id, href, start
time) is mirrored to `sessionStorage` under the key `tabspotMuteProbe:v4`, scoped to this browser tab. It
survives every reload you did during this run, and it is refused (never silently merged) if you ever
land on a different `href` under the same key — see the Load step's warning above. It does **not**
survive closing the tab or opening the page in a new tab. If you want a clean slate mid-run on the same
page, run `tabspotMuteProbe.startFreshRun()` — it clears the stored record and starts a new run id
immediately, no reload needed. **It does not un-apply a candidate** — that's a fact about the page, not
the run, and only a reload clears it; `startFreshRun()` on a page with a candidate applied still leaves
`apply()`/`baseline()` refusing on that account until you reload. **It does close the baseline gate**,
though not by clearing the page-side flag: `apply()` requires both that a baseline was measured on this
page load *and* that its sample is still on file this run, and `startFreshRun()` deletes the sample —
so after it, `apply()` refuses until you run `await tabspotMuteProbe.baseline()` again, even though
`report().baselineArmedOnPage` still reads `true`. Check `report().baselineOnRecordThisRun` if you want
to see this directly.

`report()` also carries `baselineArmedOnPage`, `baselineOnRecordThisRun` and `baselineSummary`, so a
reader can tell whether a verdict had a control behind it without having been there.

Copy the printed table and the returned object — that's the finding set for whoever implements 3.4
next: which candidate(s) were tested, which were silent by ear, which advanced the clock and which
didn't (push vs. pull, with `requested`/`received` alongside), the backing-track comparison, and the Q4
observation. Each judgement row also carries `contextStateAtJudgment` for `audioContextSuspend` — if
that doesn't say `"suspended"` at the moment you called `silent()`/`audible()`, the verdict was taken
against a context that wasn't actually suspended and should be re-run rather than trusted.

## If something goes wrong mid-run

Every command here is safe to re-run and designed to fail with a specific message rather than a wrong
number — if you're ever unsure what state the page is in, `tabspotMuteProbe.surface()` and
`tabspotMuteProbe.report()` are both read-only and safe to call at any point. When in doubt, reload the
tab; it always puts UG back to a clean state, and your recorded findings survive the reload in
`sessionStorage` regardless (as long as you re-paste on the same `href`).
