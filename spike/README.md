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

## Uninstalling

`chrome://extensions` → the TabSpot Spike card → **Remove**. UG is untouched once removed — no
storage, no persistent state, nothing written outside this session's page context.
