/**
 * spike/mute-probe.js — live probe for block 3.4 (the mute mechanism). ROUND 7.
 *
 * Paste this whole file into the DevTools *console* on a live UG Pro tab page — the default JS
 * context, since `entrypoints/content.ts` runs as `world: 'MAIN'` and lands `window.__tabspot` on the
 * page's own `window`. Precondition: the DEV build is loaded (`import.meta.env.DEV`), which is the
 * only thing that installs `window.__tabspot` at all. If it isn't there, this file says so and stops
 * — it never guesses at a fallback route into the page.
 *
 * Installs `window.tabspotMuteProbe`. See spike/RECIPE-3.4.md for the run, in order, with what you
 * should see at each step.
 *
 * ## Round 4 — the in-page restore subsystem is deleted, not fixed
 *
 * Rounds 1–3 each shipped a different mechanism for proving and reversing an accessor pairing so a
 * candidate could be tested and undone without a reload, and each round's mechanism produced a fresh
 * way to print "restored, verified" over a page that was not actually restored (round 1: a guessed
 * getter name; round 2: a guessed pairing with a vacuous read-back; round 3: a proof value — `0` — that
 * every derived accessor collapses to, plus a proof write committed before it was proven). Product
 * Owner ruling: stop requiring it. **This probe never restores anything in-page. A page reload is the
 * only restore path, and it always works.**
 *
 * Deleted entirely: accessor discovery/pairing for restore purposes, proof-by-write-and-watch,
 * `restore()`, restore verification, the `'in-page'`/`'reload-only'` classification, residual-mutation
 * tracking, `restoreAll()`. `apply()` now performs the real mutation directly and reports it; there is
 * nothing to prove and nothing to undo. **One candidate may be applied per page load** — a second
 * `apply()` call is refused by name, not attempted. `surface()`'s enumeration table is unchanged in
 * kind (it was always read-only) but no longer forecasts a restore outcome, because there is no longer
 * a restore outcome to forecast.
 *
 * `sessionStorage` is now the *only* thing that carries findings across the run (there is no other way
 * to survive a reload), so it is stamped with a run id, the page's `href`, and a start timestamp on
 * first write. A reload of the *same* page rehydrates and continues the run. A payload found under a
 * *different* `href` (a different tab navigation, a stale sitting from hours ago) is never silently
 * merged — it is reported, and this page load starts a fresh run instead. `startFreshRun()` clears the
 * key and starts over explicitly, for when you want a clean slate on the same page.
 *
 * **The MIDI baseline gate is scoped to one page load, by construction**, not by tracking: `baselineOk`
 * (and `appliedCandidateId`) live in a small object parked on `window` (see `getPageState()`, round 6),
 * cleared only by a reload — never by re-pasting this script, and never read from or written to
 * `sessionStorage`. A baseline recorded on a page you have since reloaded away from can never satisfy
 * this page load's gate, and neither guard can be reset short of a reload.
 *
 * ## What survives from earlier rounds, unchanged in substance
 *
 * - **Every measurement prints what it asked for, not just what it got** (`requested` vs `received`;
 *   `durationRequestedMs` vs `durationElapsedMs`; `advanced` requires 2+ decoded points and is
 *   `'no-data'`, never a bare `false`, when it can't tell).
 * - **The interop-conflict guard** (`window.__tabspot.interop` vs. this probe's own position hooks)
 *   runs first, unconditionally, on every `sample()` call, not only at install.
 * - **It does not reimplement the Preact vnode walk.** Every operation that needs `xtzApi` calls
 *   `window.__tabspot.findXtzApi(document)` fresh — the same proven scan `lib/ug-interop/find-xtz-api.ts`
 *   uses — so a stale reference from an earlier step is never silently reused.
 * - **It never prints anything that reads as "muted", "silenced", or "confirmed" on the strength of a
 *   return value or a callback firing.** `setGeneralVolume` got wrongly recorded as the mute mechanism
 *   exactly that way. Ear judgement is the only thing that closes Q1, recorded via `probe.silent()` /
 *   `probe.audible()` / `probe.note(...)` — explicit calls, never a blocking `prompt()`/`confirm()`/
 *   `alert()`.
 * - A repeated `sample()` label is refused outright rather than silently overwriting the earlier one.
 *   The pull timer re-locates `xtzApi` fresh on every tick instead of closing over one stale reference.
 *
 * ## Round 5
 *
 * `sample('midi-baseline')` collided with itself from pass 2 onward: `state.samples` rehydrates across
 * the reload, and the duplicate-label guard — doing real work for candidate samples — refused the
 * baseline as a re-use of a label it had already seen, which then left `apply()` refusing for the rest
 * of the run. Fixed by giving the baseline its **own verb**, `probe.baseline()`: it generates its own
 * label from a token unique to this page load, so it can never collide with anything rehydrated from a
 * previous one, and every pass types the identical command. `sample()` is unchanged and keeps its
 * label discipline, which is exactly where the duplicate guard belongs.
 *
 * Also this round: `apply()` claims its slot before awaiting the mutation (was after — two concurrent
 * `apply()` calls could both land, M8); a non-finite `startedAt` in a stored payload is now refused by
 * the shape guard instead of crashing the install with a bare `RangeError` (M9); a rehydrated or
 * foreign payload's age is printed alongside its timestamp (M10); `startFreshRun()` re-arms
 * `baselineOk` along with everything else it resets (N8); a partial `setPartVolume` failure says which
 * part it stopped at (N9).
 *
 * ## Round 6 — the third instance: a guard whose lifetime was shorter than the fact it guards
 *
 * R9 fixed a *run*-lifetime guard colliding with something *page*-lifetime (a rehydrated sample label).
 * R10 was the same defect at a boundary nobody had named: **the re-paste**, which `RECIPE-3.4.md`
 * instructs on every pass. `appliedCandidateId` and `baselineOk` lived in `makeProbe()`'s closure, which
 * a re-paste always rebuilds from scratch — while the mutation `apply()` performs is a fact about the
 * *page*, which a re-paste does not reset. Two individually-correct rules ("one candidate per page
 * load" and "a fresh paste starts from clean in-memory state") collided, and a re-paste after `apply()`
 * could land a second real mutation credited to one candidate, with an install log identical to a fresh
 * page load.
 *
 * Fixed by matching each guard's lifetime to the fact it guards: `appliedCandidateId` and
 * `baselineOk`/`baselineSummary` now live in `getPageState()`, parked on `window`, cleared by a reload
 * and nothing else. The install itself is now idempotent — a re-paste that finds a live probe already
 * on `window` keeps it and its state rather than replacing it, and says so, which also stops each paste
 * stacking another wrapper on `_xtzMainWasmModule`'s callbacks. `pageLoadId` is unchanged: it is
 * genuinely closure state and still never persists. `runId`/`href`/`startedAt`/`samples`/`judgments`
 * are unchanged: they are genuinely run state and still live only in `sessionStorage`.
 *
 * Also this round: `apply()`'s two guards are checked in the more-specific-first order (M11) — a
 * candidate-already-applied refusal now fires even when `startFreshRun()` was called in between,
 * instead of a `baseline()`-shaped message that cannot be acted on; `baseline()` now refuses outright
 * on a dirty page (M12) instead of recording a table measured on a muted page and silently declining to
 * arm the gate; `RECIPE-3.4.md` documents the retry path for a `'no-data'` sample window (N12) and
 * quotes the install message verbatim (N13); `formatAgo()` no longer rounds a minute count up (N14).
 *
 * ## Round 7 — a guard's lifetime must match the fact it guards, both directions
 *
 * Round 6 closed the gate being armed too *short* (a page-lifetime fact tracked at closure lifetime,
 * R8/R9/R10). This round closes it being armed too *long*: `apply()`'s baseline gate checked only
 * `pageState.baselineOk` (page-lifetime), but "a control is on file" is a conjunction — a baseline was
 * *measured* this page load (page-lifetime) AND its *sample is still on file* this run (run-lifetime,
 * `state.samples`, which `startFreshRun()` rightly clears). Checking only the first let
 * `baseline()` → `startFreshRun()` → `apply()` succeed with the gate armed over a record that no longer
 * existed (M13). Fixed by `hasBaselineOnRecord()`, checked alongside `pageState.baselineOk` — each
 * conjunct at its own lifetime, neither smuggled into the other. `apply()` also now refuses while a
 * `sample()`/`baseline()` window is open (`state.activeSink !== undefined`, M14) — without it, an
 * `apply()` pasted mid-baseline could land its mutation inside that baseline's sampling window and get
 * filed as part of the control it was corrupting. `report()` now surfaces `baselineArmedOnPage`,
 * `baselineOnRecordThisRun` and `baselineSummary` (N17) so a reader can tell whether a verdict had a
 * control behind it without re-deriving it from `samples`. `getPageState()` now validates the adopted
 * `window.__tabspotMuteProbePageState` object's field types rather than trusting its marker alone
 * (N15). The no-op re-paste log now says to reload if the file was just edited (N16).
 */
(() => {
  const PART_INDEX_SEARCH_CAP = 64;
  const DEFAULT_SAMPLE_DURATION_SECONDS = 3;
  const DEFAULT_PULL_INTERVAL_MS = 250;
  const SURFACE_MEMBER_PATTERN = /part|volume|mute|solo|playable|select/i;
  const SESSION_STORAGE_KEY = 'tabspotMuteProbe:v4';
  const BASELINE_LABEL_PREFIX = 'midi-baseline';
  const PAGE_STATE_KEY = '__tabspotMuteProbePageState';

  function isObject(value) {
    return typeof value === 'object' && value !== null;
  }

  function isFn(value) {
    return typeof value === 'function';
  }

  /**
   * `appliedCandidateId` and `baselineOk`/`baselineSummary` are facts about the *page*, not about a
   * paste of this script: a candidate applied stays applied, and a baseline taken stays taken, across
   * any number of re-pastes, and only a reload — a fresh `window` — clears them. Parking them here
   * (rather than in `makeProbe()`'s closure, which a re-paste always recreates from scratch) is what
   * makes `apply()` on a page you forgot was dirty refuse instead of landing a second real mutation.
   * Never persisted to `sessionStorage` — that would survive a reload too, which these must not.
   */
  /**
   * N15: validates the shape rather than trusting the marker alone — the marker is the only thing
   * getPageState() checked before, so an adopted object carrying `baselineOk: true` with no real
   * evidence behind it would let apply() through. Everything here is optional-or-typed, matching what
   * getPageState()'s own `fresh` object produces.
   */
  function isValidPageState(value) {
    return (
      isObject(value) &&
      value.__tabspotMuteProbePageState === true &&
      (value.appliedCandidateId === undefined || typeof value.appliedCandidateId === 'string') &&
      (value.currentApplyOptions === undefined || isObject(value.currentApplyOptions)) &&
      typeof value.baselineOk === 'boolean' &&
      (value.baselineSummary === undefined || isObject(value.baselineSummary))
    );
  }

  function getPageState() {
    const existing = window[PAGE_STATE_KEY];
    if (isValidPageState(existing)) {
      return existing;
    }
    const fresh = {
      __tabspotMuteProbePageState: true,
      appliedCandidateId: undefined,
      currentApplyOptions: undefined,
      baselineOk: false,
      baselineSummary: undefined,
    };
    window[PAGE_STATE_KEY] = fresh;
    return fresh;
  }

  /** "3m ago" / "2h 14m ago" / "5d ago" — for disclosing how stale a rehydrated or foreign payload is. */
  function formatAgo(startedAt) {
    if (!Number.isFinite(startedAt)) {
      return 'unknown time ago';
    }
    const ms = Date.now() - startedAt;
    if (ms < 0) {
      return 'in the future (clock skew?)';
    }
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) {
      return `${seconds}s ago`;
    }
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
      return `${minutes}m ago`;
    }
    const hours = Math.floor(minutes / 60);
    const remainderMinutes = minutes % 60;
    if (hours < 24) {
      return `${hours}h ${remainderMinutes}m ago`;
    }
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  }

  /** `xtzApi` methods: prototype-aware, matching `getXtzApiControls` in create-ug-interop.ts. */
  function isXtzApiFn(xtzApi, name) {
    return isObject(xtzApi) && typeof xtzApi[name] === 'function';
  }

  /** `_xtzMainWasmModule`'s own callback properties: own-property check, matching xtz-hooks.ts. */
  function hasOwnValue(target, key) {
    return isObject(target) && Object.hasOwn(target, key);
  }

  /**
   * M13: the fact apply() must gate on is a conjunction of two facts at two different lifetimes — *a
   * baseline was measured this page load* (page-lifetime: `pageState.baselineOk`) AND *its sample is
   * still on file this run* (run-lifetime: a `midi-baseline#...` entry in `state.samples`). Checking
   * only the first lets `startFreshRun()` — which is run-lifetime by design and rightly clears
   * `state.samples` — leave the page-lifetime gate armed over evidence that no longer exists. Checking
   * both, each at its own lifetime, closes that without smuggling run state back into the page or
   * making startFreshRun() preserve samples it should discard.
   */
  function hasBaselineOnRecord(state) {
    return Object.keys(state.samples).some((label) => label.startsWith(BASELINE_LABEL_PREFIX));
  }

  /**
   * Fresh scan every call — never cache `xtzApi` across steps. Mirrors why `find-xtz-api.ts` itself
   * scans unconditionally: a cached reference surviving a page re-render is exactly the failure mode
   * that turned a one-character transcription error into a whole module going to zero, live.
   */
  function locateXtzApi() {
    const handle = window.__tabspot;
    if (!isObject(handle) || !isFn(handle.findXtzApi)) {
      return {
        ok: false,
        reason:
          'window.__tabspot is missing (or window.__tabspot.findXtzApi is not a function). ' +
          'This means the DEV build is not loaded on this tab. Fix: build/run the DEV build ' +
          '(`pnpm dev`, or a build with import.meta.env.DEV true), load .output/chrome-mv3-dev/ ' +
          'as an unpacked extension in Chrome Dev, then reload this UG tab page.',
      };
    }
    const result = handle.findXtzApi(document);
    if (!result.ok) {
      return { ok: false, reason: `findXtzApi failed: ${result.reason}` };
    }
    return { ok: true, xtzApi: result.xtzApi };
  }

  function getWasmModule(xtzApi) {
    if (!hasOwnValue(xtzApi, '_xtzMainWasmModule') || !isObject(xtzApi._xtzMainWasmModule)) {
      return { ok: false, reason: 'xtzApi has no own _xtzMainWasmModule object' };
    }
    return { ok: true, module: xtzApi._xtzMainWasmModule };
  }

  function getAudioContext(xtzApi) {
    const audioModule = isObject(xtzApi) ? xtzApi._xtzAudioModule : undefined;
    if (!isObject(audioModule)) {
      return { ok: false, reason: 'xtzApi._xtzAudioModule is not reachable' };
    }
    const audioContext = audioModule.audioContext;
    if (
      !isObject(audioContext) ||
      !isFn(audioContext.suspend) ||
      typeof audioContext.state !== 'string'
    ) {
      return {
        ok: false,
        reason: '_xtzAudioModule.audioContext is not reachable as a live AudioContext (missing suspend/state)',
      };
    }
    return { ok: true, audioContext };
  }

  // ---------------------------------------------------------------------------------------------
  // Enumerate-and-show: walk `xtzApi`'s own properties plus every prototype up the chain, so a
  // prototype-only method (which `setPartVolume` et al. almost certainly are) is seen. Pure
  // information — surface() never selects or trusts anything from this, and neither does apply().
  // ---------------------------------------------------------------------------------------------

  function enumerateXtzApiMembers(xtzApi) {
    const seen = new Set();
    const members = [];
    let target = xtzApi;
    while (isObject(target) && target !== Object.prototype) {
      for (const name of Object.getOwnPropertyNames(target)) {
        if (name === 'constructor' || seen.has(name)) {
          continue;
        }
        seen.add(name);
        let value;
        try {
          value = xtzApi[name];
        } catch (_error) {
          continue; // a throwing getter — skip rather than let enumeration blow up surface()
        }
        members.push({
          name,
          kind: isFn(value) ? 'function' : typeof value,
          arity: isFn(value) ? value.length : undefined,
        });
      }
      target = Object.getPrototypeOf(target);
    }
    return members;
  }

  // ---------------------------------------------------------------------------------------------
  // Candidate registry, in the brief's increasing-invasiveness order. Each `apply*` performs the real
  // mutation directly and reports it — there is no accessor to prove and nothing to restore in-page.
  // ---------------------------------------------------------------------------------------------

  function describeCandidateSetPartVolume(xtzApi) {
    const present = isXtzApiFn(xtzApi, 'setPartVolume');
    return {
      id: 'setPartVolume',
      order: 1,
      label: 'setPartVolume(part, 0) across every part',
      present,
      arity: present ? xtzApi.setPartVolume.length : undefined,
      skip: !present,
      skipReason: present
        ? undefined
        : 'setPartVolume is not present on this xtzApi (typeof xtzApi.setPartVolume, walking the prototype chain)',
    };
  }

  function applySetPartVolume(xtzApi) {
    const mutated = [];
    let stoppedAtPart;
    for (let part = 0; part < PART_INDEX_SEARCH_CAP; part += 1) {
      try {
        xtzApi.setPartVolume.call(xtzApi, part, 0);
        mutated.push(part);
      } catch (_error) {
        stoppedAtPart = part; // could mean "ran out of parts" or "the call broke on this part" — no read-back to tell which
        break;
      }
    }
    if (mutated.length === 0) {
      return { ok: false, reason: 'setPartVolume(0, 0) threw immediately — no part could be muted' };
    }
    const stopNote =
      stoppedAtPart !== undefined
        ? ` Stopped at part ${stoppedAtPart} (threw) — may be the end of the real parts, or a failed call; no way to tell without a read-back.`
        : ` Reached the search cap of ${PART_INDEX_SEARCH_CAP} parts without a throw.`;
    return { ok: true, note: `muted ${mutated.length} part(s): [${mutated.join(', ')}].${stopNote}` };
  }

  function describeCandidateSetPlayableParts(xtzApi) {
    const present = isXtzApiFn(xtzApi, 'setPlayableParts');
    return {
      id: 'setPlayableParts',
      order: 2,
      label: 'setPlayableParts([])',
      present,
      arity: present ? xtzApi.setPlayableParts.length : undefined,
      skip: !present,
      skipReason: present
        ? undefined
        : 'setPlayableParts is not present on this xtzApi (typeof xtzApi.setPlayableParts, walking the prototype chain)',
    };
  }

  function applySetPlayableParts(xtzApi) {
    try {
      xtzApi.setPlayableParts.call(xtzApi, []);
    } catch (error) {
      return { ok: false, reason: `setPlayableParts([]) threw: ${String(error)}` };
    }
    return { ok: true, note: 'set playable parts to [].' };
  }

  function describeCandidateSelectSinglePart(xtzApi) {
    const present = isXtzApiFn(xtzApi, 'selectSinglePart');
    return {
      id: 'selectSinglePart',
      order: 3,
      label: 'selectSinglePart(part) — part defaults to 0, pass {part} to apply() to change it',
      present,
      arity: present ? xtzApi.selectSinglePart.length : undefined,
      skip: !present,
      skipReason: present
        ? undefined
        : 'selectSinglePart is not present on this xtzApi (typeof xtzApi.selectSinglePart, walking the prototype chain)',
    };
  }

  function applySelectSinglePart(xtzApi, options) {
    const part = options && typeof options.part === 'number' ? options.part : 0;
    try {
      xtzApi.selectSinglePart.call(xtzApi, part);
    } catch (error) {
      return { ok: false, reason: `selectSinglePart(${part}) threw: ${String(error)}` };
    }
    return { ok: true, note: `applied part=${part}.` };
  }

  function describeCandidateAudioContextSuspend(xtzApi) {
    const reachable = getAudioContext(xtzApi);
    return {
      id: 'audioContextSuspend',
      order: 4,
      label: '_xtzAudioModule.audioContext.suspend() — the engine route, last: bluntest, and the one Q2 is about',
      present: reachable.ok,
      arity: undefined,
      audioContextState: reachable.ok ? reachable.audioContext.state : undefined,
      skip: !reachable.ok,
      skipReason: reachable.ok ? undefined : reachable.reason,
    };
  }

  async function applyAudioContextSuspend(xtzApi) {
    const reachable = getAudioContext(xtzApi);
    if (!reachable.ok) {
      return { ok: false, reason: reachable.reason };
    }
    if (reachable.audioContext.state !== 'running') {
      return {
        ok: false,
        reason:
          `audioContext.state is "${reachable.audioContext.state}", not "running" — make sure UG is ` +
          'actually playing before applying this candidate. An already-suspended context would ' +
          'otherwise make suspend() a no-op and let you record a false audible() verdict.',
      };
    }
    const before = reachable.audioContext.state;
    try {
      await reachable.audioContext.suspend();
    } catch (error) {
      return { ok: false, reason: `audioContext.suspend() threw: ${String(error)}` };
    }
    return { ok: true, note: `audioContext.state before suspend: ${before}, after: ${reachable.audioContext.state}.` };
  }

  const CANDIDATE_HANDLERS = {
    setPartVolume: {
      describe: (xtzApi) => describeCandidateSetPartVolume(xtzApi),
      apply: (xtzApi) => applySetPartVolume(xtzApi),
    },
    setPlayableParts: {
      describe: (xtzApi) => describeCandidateSetPlayableParts(xtzApi),
      apply: (xtzApi) => applySetPlayableParts(xtzApi),
    },
    selectSinglePart: {
      describe: (xtzApi) => describeCandidateSelectSinglePart(xtzApi),
      apply: (xtzApi, options) => applySelectSinglePart(xtzApi, options),
    },
    audioContextSuspend: {
      describe: (xtzApi) => describeCandidateAudioContextSuspend(xtzApi),
      apply: (xtzApi) => applyAudioContextSuspend(xtzApi),
    },
  };

  const CANDIDATE_ORDER = ['setPartVolume', 'setPlayableParts', 'selectSinglePart', 'audioContextSuspend'];

  function describeCandidate(id, xtzApi) {
    return CANDIDATE_HANDLERS[id].describe(xtzApi);
  }

  // ---------------------------------------------------------------------------------------------
  // Position sampling (Q2 / Q3) — push (`onPlaybackPositionChanged`) and pull (`requestPlaybackSecond`
  // → `onPlaybackSecondResponse`), hooked directly on `_xtzMainWasmModule`, the same object
  // `lib/ug-interop/xtz-hooks.ts` hooks and for the same reason (its header comment): the engine looks
  // these callbacks up dynamically at call time, so wrapping the property here does intercept, where
  // wrapping the component wouldn't. Installed once, lazily, and left in place for the rest of this
  // page load — a reload is what tears it down, same as everything else this probe touches.
  // ---------------------------------------------------------------------------------------------

  /** The interop-conflict check runs first, unconditionally, on every call — not only at install. */
  function installPositionHooksIfNeeded(state, wasmModule) {
    const handle = window.__tabspot;
    if (isObject(handle) && handle.interop !== undefined) {
      return {
        ok: false,
        reason:
          'window.__tabspot.interop is already attached — the extension holds the _xtzMainWasmModule ' +
          'position hooks right now. Call window.__tabspot.detach() first; this probe refuses to ' +
          'install (or keep) a hook alongside it, which would silently fight it for the same callbacks.',
      };
    }
    if (state.positionHooks) {
      return { ok: true };
    }
    if (!isFn(wasmModule.onPlaybackPositionChanged) || !isFn(wasmModule.onPlaybackSecondResponse)) {
      return {
        ok: false,
        reason:
          '_xtzMainWasmModule.onPlaybackPositionChanged or .onPlaybackSecondResponse is not a function — cannot sample position',
      };
    }
    const originalOnPlaybackPositionChanged = wasmModule.onPlaybackPositionChanged;
    const originalOnPlaybackSecondResponse = wasmModule.onPlaybackSecondResponse;

    const wrappedOnPlaybackPositionChanged = function (...args) {
      if (state.activeSink) {
        try {
          const decoded = window.__tabspot.decodePlaybackPositionEvent(args);
          state.activeSink.push.push({ t: performance.now(), argsLength: args.length, decoded });
        } catch (_recordError) {
          // never let recording break the real callback UG depends on
        }
      }
      return originalOnPlaybackPositionChanged.apply(this, args);
    };
    const wrappedOnPlaybackSecondResponse = function (...args) {
      if (state.activeSink) {
        try {
          state.activeSink.pull.push({ t: performance.now(), args });
        } catch (_recordError) {
          // never let recording break the real callback UG depends on
        }
      }
      return originalOnPlaybackSecondResponse.apply(this, args);
    };

    wasmModule.onPlaybackPositionChanged = wrappedOnPlaybackPositionChanged;
    wasmModule.onPlaybackSecondResponse = wrappedOnPlaybackSecondResponse;
    state.positionHooks = { wasmModule };
    return { ok: true };
  }

  /** `requested` (pull only) sits beside `received`; `advanced` needs >= 2 decoded points. */
  function summarizeSamples(rawSamples, kind, requested) {
    const received = rawSamples.length;
    const errored = kind === 'pull' ? rawSamples.filter((s) => s.error).length : 0;
    const usable = kind === 'pull' ? rawSamples.filter((s) => !s.error) : rawSamples;
    const decodedPoints = usable
      .map((s) => {
        const value =
          kind === 'push'
            ? s.decoded && s.decoded.ok
              ? s.decoded.sample.elapsedSeconds
              : undefined
            : typeof s.args[0] === 'number'
              ? s.args[0]
              : undefined;
        return typeof value === 'number' && Number.isFinite(value) ? { t: s.t, value } : undefined;
      })
      .filter((p) => p !== undefined);
    const decodeErrors = usable.length - decodedPoints.length;

    let advanced = 'no-data';
    let cadenceMs;
    let firstSeconds;
    let lastSeconds;
    if (decodedPoints.length >= 2) {
      firstSeconds = decodedPoints[0].value;
      lastSeconds = decodedPoints[decodedPoints.length - 1].value;
      advanced = lastSeconds - firstSeconds > 0.01;
      cadenceMs =
        (decodedPoints[decodedPoints.length - 1].t - decodedPoints[0].t) / (decodedPoints.length - 1);
    } else if (decodedPoints.length === 1) {
      firstSeconds = lastSeconds = decodedPoints[0].value;
    }
    return { received, requested, errored, decodeErrors, count: decodedPoints.length, advanced, cadenceMs, firstSeconds, lastSeconds };
  }

  async function sampleImpl(state, label, durationSeconds, pullIntervalMs, isBaseline) {
    if (state.activeSink !== undefined) {
      return {
        ok: false,
        reason:
          `a sample ("${state.activeSink.label}") is already in progress — await it before starting ` +
          'another. Two concurrent sample() calls share one sink and will fabricate a false reading.',
      };
    }
    if (state.samples[label] !== undefined) {
      return {
        ok: false,
        reason: `label "${label}" was already recorded — use a distinct label, or read tabspotMuteProbe.report() first`,
      };
    }
    const located = locateXtzApi();
    if (!located.ok) {
      return { ok: false, reason: located.reason };
    }
    const wasmResult = getWasmModule(located.xtzApi);
    if (!wasmResult.ok) {
      return { ok: false, reason: wasmResult.reason };
    }
    const installed = installPositionHooksIfNeeded(state, wasmResult.module);
    if (!installed.ok) {
      return { ok: false, reason: installed.reason };
    }

    const sink = { label, push: [], pull: [], requested: 0 };
    state.activeSink = sink;

    const pullTimer = setInterval(() => {
      sink.requested += 1;
      // Re-locate xtzApi fresh on every tick — never close over one reference for the whole window.
      const freshLocated = locateXtzApi();
      if (!freshLocated.ok) {
        sink.pull.push({ t: performance.now(), error: `xtzApi unreachable: ${freshLocated.reason}` });
        return;
      }
      try {
        freshLocated.xtzApi.requestPlaybackSecond.call(freshLocated.xtzApi);
      } catch (error) {
        sink.pull.push({ t: performance.now(), error: String(error) });
      }
    }, pullIntervalMs);

    const startedAt = performance.now();
    await new Promise((resolve) => setTimeout(resolve, durationSeconds * 1000));
    const elapsedMs = performance.now() - startedAt;

    clearInterval(pullTimer);
    if (state.activeSink === sink) {
      state.activeSink = undefined;
    }

    const pushSummary = summarizeSamples(sink.push, 'push', undefined);
    const pullSummary = summarizeSamples(sink.pull, 'pull', sink.requested);
    const report = {
      label,
      t: Date.now(),
      durationRequestedMs: durationSeconds * 1000,
      durationElapsedMs: elapsedMs,
      push: pushSummary,
      pull: pullSummary,
    };
    state.samples[label] = report;

    if (
      isBaseline === true &&
      state.pageState.appliedCandidateId === undefined &&
      (pushSummary.advanced === true || pullSummary.advanced === true)
    ) {
      state.pageState.baselineOk = true;
      state.pageState.baselineSummary = { push: pushSummary, pull: pullSummary };
    }

    persistState(state);
    console.log(
      `[tabspotMuteProbe] sample("${label}") — window requested ${durationSeconds}s, elapsed ${(elapsedMs / 1000).toFixed(2)}s:`,
    );
    console.table({
      push: {
        received: pushSummary.received,
        decoded: pushSummary.count,
        decodeErrors: pushSummary.decodeErrors,
        advanced: pushSummary.advanced,
        cadenceMs: pushSummary.cadenceMs,
      },
      pull: {
        requested: pullSummary.requested,
        received: pullSummary.received,
        pullErrors: pullSummary.errored,
        decoded: pullSummary.count,
        decodeErrors: pullSummary.decodeErrors,
        advanced: pullSummary.advanced,
        cadenceMs: pullSummary.cadenceMs,
      },
    });
    return { ok: true, report };
  }

  // ---------------------------------------------------------------------------------------------
  // sessionStorage persistence — the only thing carrying samples and ear judgements across a reload.
  // Stamped with a run id, this page's href, and a start timestamp so a stale or foreign payload is
  // never silently merged: a state that survives a reload must carry what it is a state of.
  // ---------------------------------------------------------------------------------------------

  function generateRunId() {
    return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function persistState(state) {
    try {
      const payload = {
        version: 4,
        runId: state.runId,
        href: state.href,
        startedAt: state.startedAt,
        samples: state.samples,
        judgments: state.judgments,
      };
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
    } catch (_error) {
      console.warn('[tabspotMuteProbe] could not persist to sessionStorage — report() will not survive a reload this run');
    }
  }

  /**
   * Starts a brand-new, empty run in `state` (in-memory only — caller decides whether to persist).
   * Does NOT touch `state.pageState` — `appliedCandidateId` and `baselineOk` are facts about the page,
   * not about the run's sessionStorage-carried findings, and only a reload clears them.
   */
  function beginFreshRun(state, href) {
    state.runId = generateRunId();
    state.href = href;
    state.startedAt = Date.now();
    state.samples = {};
    state.judgments = {};
  }

  /**
   * Reads any existing sessionStorage payload and decides whether this page load continues that run
   * (same href — a genuine reload) or starts a fresh one (no payload, unreadable payload, or a payload
   * stamped with a *different* href — a different tab navigation or a stale sitting). A foreign payload
   * is reported, never merged, and is only overwritten once this run actually persists something.
   */
  function installRun(state) {
    const href = location.href;
    let raw;
    try {
      raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    } catch (_error) {
      console.warn('[tabspotMuteProbe] sessionStorage is not readable — starting a fresh run in-memory only');
      beginFreshRun(state, href);
      return;
    }
    if (!raw) {
      beginFreshRun(state, href);
      persistState(state);
      console.log(`[tabspotMuteProbe] started run ${state.runId} for this page (${href}).`);
      return;
    }
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (_error) {
      console.warn(
        `[tabspotMuteProbe] sessionStorage held content that was not valid JSON under ${SESSION_STORAGE_KEY} — starting a fresh run.`,
      );
      beginFreshRun(state, href);
      persistState(state);
      return;
    }
    if (
      !isObject(payload) ||
      payload.version !== 4 ||
      typeof payload.href !== 'string' ||
      !Number.isFinite(payload.startedAt)
    ) {
      console.warn(
        `[tabspotMuteProbe] sessionStorage held a payload under ${SESSION_STORAGE_KEY} that isn't a recognisable run ` +
          '(wrong shape, an old version, or an unreadable start time) — starting a fresh run. It will be ' +
          'overwritten once this run persists anything.',
      );
      beginFreshRun(state, href);
      return;
    }
    if (payload.href !== href) {
      const sampleCount = isObject(payload.samples) ? Object.keys(payload.samples).length : 0;
      const judgmentCount = isObject(payload.judgments) ? Object.keys(payload.judgments).length : 0;
      console.warn(
        `[tabspotMuteProbe] sessionStorage holds run ${payload.runId} for a DIFFERENT page ` +
          `(${payload.href}, started ${new Date(payload.startedAt).toISOString()}, ${formatAgo(payload.startedAt)}, ` +
          `${sampleCount} sample(s), ${judgmentCount} judgment(s)) — NOT adopted. This page load starts a fresh ` +
          "run instead. If that other run's data still matters, copy it now — it will be overwritten the moment " +
          `this run persists anything. To discard it deliberately, call tabspotMuteProbe.startFreshRun().`,
      );
      beginFreshRun(state, href);
      return;
    }
    state.runId = payload.runId;
    state.href = payload.href;
    state.startedAt = payload.startedAt;
    state.samples = isObject(payload.samples) ? payload.samples : {};
    state.judgments = isObject(payload.judgments) ? payload.judgments : {};
    console.log(
      `[tabspotMuteProbe] rehydrated run ${state.runId} (started ${new Date(state.startedAt).toISOString()}, ` +
        `${formatAgo(state.startedAt)}, href matches this page): ${Object.keys(state.samples).length} sample(s), ` +
        `${Object.keys(state.judgments).length} judgment(s) carried over. Check this is the run you expect — ` +
        'if not, call tabspotMuteProbe.startFreshRun(). The MIDI baseline is NOT carried over: this page load ' +
        'still needs its own baseline() before apply() will work.',
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Top-level state + public API.
  // ---------------------------------------------------------------------------------------------

  function makeProbe() {
    const state = {
      runId: undefined,
      href: undefined,
      startedAt: undefined,
      positionHooks: undefined,
      activeSink: undefined,
      samples: {},
      judgments: {}, // candidateId -> { verdict: 'silent'|'audible', notes: string[], contextStateAtJudgment? }
      // Page-lifetime, not closure-lifetime: `appliedCandidateId` and `baselineOk`/`baselineSummary` must
      // survive a re-paste (only a reload clears them) — see getPageState().
      pageState: getPageState(),
      // Fresh every page load, never persisted — makes baseline() labels impossible to collide with a
      // rehydrated sample dictionary, which is exactly what rehydrating `midi-baseline` verbatim did not do.
      pageLoadId: generateRunId(),
      baselineCallCount: 0,
    };
    installRun(state);

    /** Judgements file only against the currently-applied candidate, never a sample label. */
    function recordJudgment(verdict, note, contextStateAtJudgment) {
      const target = state.pageState.appliedCandidateId;
      if (target === undefined) {
        return {
          ok: false,
          reason:
            'no candidate is currently applied — ear judgements file against the applied candidate. ' +
            'Call probe.apply(id) first, then probe.silent()/probe.audible()/probe.note(...).',
        };
      }
      const entry = state.judgments[target] ?? { verdict: undefined, notes: [] };
      if (verdict !== undefined) {
        entry.verdict = verdict;
      }
      if (note !== undefined) {
        entry.notes.push(note);
      }
      if (contextStateAtJudgment !== undefined) {
        entry.contextStateAtJudgment = contextStateAtJudgment;
      }
      entry.t = Date.now();
      state.judgments[target] = entry;
      persistState(state);
      return { ok: true, target, entry };
    }

    /** For audioContextSuspend, capture audioContext.state fresh at judgement time. */
    function contextStateNow() {
      if (state.pageState.appliedCandidateId !== 'audioContextSuspend') {
        return undefined;
      }
      const located = locateXtzApi();
      if (!located.ok) {
        return `xtzApi unreachable: ${located.reason}`;
      }
      const reachable = getAudioContext(located.xtzApi);
      return reachable.ok ? reachable.audioContext.state : `unreachable: ${reachable.reason}`;
    }

    return {
      /**
       * Discovers what's actually on the live `xtzApi`: presence/arity of each candidate and
       * `_xtzAudioModule.audioContext.state`. Touches nothing, and is pure information — it does not
       * forecast or influence anything `apply()` does. Re-runnable at any time — always a fresh scan.
       */
      surface() {
        const located = locateXtzApi();
        if (!located.ok) {
          console.error(`[tabspotMuteProbe] surface() failed: ${located.reason}`);
          return { ok: false, reason: located.reason };
        }
        const members = enumerateXtzApiMembers(located.xtzApi);
        const matchingMembers = members.filter((m) => SURFACE_MEMBER_PATTERN.test(m.name));
        const candidates = CANDIDATE_ORDER.map((id) => describeCandidate(id, located.xtzApi));
        const audioContextSuspendCandidate = candidates.find((c) => c.id === 'audioContextSuspend');

        console.log(
          `[tabspotMuteProbe] xtzApi members matching /part|volume|mute|solo|playable|select/i (${matchingMembers.length} of ${members.length} total) — informational only:`,
        );
        console.table(matchingMembers.map((m) => ({ name: m.name, kind: m.kind, arity: m.arity })));

        console.log('[tabspotMuteProbe] candidate surface (increasing invasiveness order) — informational only:');
        console.table(
          candidates.map((c) => ({
            order: c.order,
            id: c.id,
            present: c.present,
            arity: c.arity,
            skip: c.skip,
            skipReason: c.skipReason,
          })),
        );

        console.log('[tabspotMuteProbe] engine state:');
        console.table({ audioContextState: { value: audioContextSuspendCandidate.audioContextState } });

        return { ok: true, candidates, audioContextState: audioContextSuspendCandidate.audioContextState };
      },

      /**
       * Applies one candidate, for real, with no restore path. Refuses if no MIDI baseline has been
       * recorded THIS page load, if a candidate is already applied this page load (reload before
       * testing another — that is the only restore path there is), or if the candidate isn't present.
       * `options.part` is read only by `selectSinglePart`, defaulting to 0.
       */
      async apply(id, options) {
        if (!CANDIDATE_ORDER.includes(id)) {
          return { ok: false, reason: `unknown candidate "${id}" — one of ${CANDIDATE_ORDER.join(', ')}` };
        }
        // M14: refuse while a sample() or baseline() is mid-window. Without this, a mutation can land
        // inside a baseline's sampling window and get filed as part of the control it is corrupting —
        // the gate itself isn't fooled (sampleImpl's arm condition still requires appliedCandidateId
        // to be undefined), but the record is, and the record is the deliverable. Mirrors sampleImpl's
        // own concurrency refusal (`state.activeSink !== undefined`); the reverse direction (apply()
        // in flight, then baseline() started) is already closed because apply() claims the slot
        // synchronously below, so baseline()'s appliedCandidateId check (M12) catches it immediately.
        if (state.activeSink !== undefined) {
          return {
            ok: false,
            reason:
              `a sample ("${state.activeSink.label}") is in progress — await it before calling apply(). ` +
              'Applying now would land the mutation mid-window and file it as part of that sample, ' +
              'possibly a MIDI baseline, corrupting it as a control without any error appearing.',
          };
        }
        // Checked before baselineOk deliberately (M11): a candidate already applied is the more
        // specific, more actionable diagnosis, and it can be true even while baselineOk is also true.
        if (state.pageState.appliedCandidateId !== undefined) {
          return {
            ok: false,
            reason:
              `candidate "${state.pageState.appliedCandidateId}" is already applied this page load — this ` +
              'probe never restores in-page. RELOAD THE PAGE before applying another candidate.',
          };
        }
        if (!state.pageState.baselineOk) {
          return {
            ok: false,
            reason:
              'no MIDI baseline recorded yet on THIS page load — run `await tabspotMuteProbe.baseline()` ' +
              'first, with nothing applied and UG playing in the MIDI default, and it must show advanced: true ' +
              'on at least one of push/pull. advanced means nothing without a baseline to compare it against, ' +
              'and the baseline does not carry over a reload — every page load needs its own.',
          };
        }
        // M13: baselineOk (page-lifetime) can stay true while its sample (run-lifetime) is gone — e.g.
        // after startFreshRun(), which correctly clears state.samples without touching pageState. That
        // combination must also refuse: a baseline "recorded" with no record on file is not a control.
        if (!hasBaselineOnRecord(state)) {
          return {
            ok: false,
            reason:
              'a MIDI baseline was recorded on this page load, but its sample is no longer on file this ' +
              'run — most likely startFreshRun() discarded it. Run `await tabspotMuteProbe.baseline()` ' +
              'again so this run carries its own control before applying a candidate.',
          };
        }
        const located = locateXtzApi();
        if (!located.ok) {
          return { ok: false, reason: located.reason };
        }
        const candidate = describeCandidate(id, located.xtzApi);
        if (candidate.skip) {
          return { ok: false, reason: `candidate "${id}" is not applicable: ${candidate.skipReason}` };
        }
        // Claim the slot synchronously, before the await — matches sampleImpl's `activeSink` pattern.
        // Without this, two apply() calls issued without awaiting the first both pass the check above.
        state.pageState.appliedCandidateId = id;
        state.pageState.currentApplyOptions = options;
        const result = await CANDIDATE_HANDLERS[id].apply(located.xtzApi, options);
        if (!result.ok) {
          state.pageState.appliedCandidateId = undefined;
          state.pageState.currentApplyOptions = undefined;
          console.error(`[tabspotMuteProbe] apply("${id}") failed: ${result.reason}`);
          return result;
        }
        console.log(
          `[tabspotMuteProbe] applied "${id}". ${result.note ?? ''} The page is dirty now — this probe does not ` +
            'restore it. Listen now, then call probe.silent()/probe.audible(), sample position if this is a Q2 ' +
            'check, record with probe.report(), then RELOAD THE PAGE before testing the next candidate.',
        );
        return { ok: true };
      },

      /**
       * Samples position for `durationSeconds` (default 3) via both push and pull, polling pull every
       * `pullIntervalMs` (default 250). Works whether or not a candidate is currently applied — use it
       * applied (Q2) or unapplied, in either transport mode (Q3: MIDI default vs. `LISTEN BACKING
       * TRACK`). Returns a Promise — `await probe.sample(...)` works directly in the DevTools console.
       * Refuses a second concurrent call, and refuses a label already recorded — always `await` this.
       */
      sample(label, durationSeconds = DEFAULT_SAMPLE_DURATION_SECONDS, pullIntervalMs = DEFAULT_PULL_INTERVAL_MS) {
        return sampleImpl(state, label, durationSeconds, pullIntervalMs, false);
      },

      /**
       * Records THIS page load's mandatory MIDI baseline. Its own verb, not `sample()` with a
       * conventional label: it mints a label from a token generated fresh in `makeProbe()`, so it can
       * never collide with a label rehydrated from `sessionStorage` across a reload — every pass types
       * the exact same `await tabspotMuteProbe.baseline()`. Same refusals as `sample()` (concurrent
       * call, xtzApi unreachable, …) since it's the same sampling machinery underneath; the only thing
       * that never changes across passes is the label it types, not the label it stores.
       *
       * Refuses outright if a candidate is already applied this page load (M12): a baseline measured
       * on a muted page is not a control, and letting it through would file a sample labelled
       * `midi-baseline` that was actually measured with the page dirty — the exact class of confident
       * wrong finding this instrument exists to prevent.
       */
      baseline(durationSeconds = DEFAULT_SAMPLE_DURATION_SECONDS, pullIntervalMs = DEFAULT_PULL_INTERVAL_MS) {
        if (state.pageState.appliedCandidateId !== undefined) {
          return {
            ok: false,
            reason:
              `candidate "${state.pageState.appliedCandidateId}" is already applied this page load — a ` +
              'baseline measured now would be measured on a muted page, not a control. RELOAD THE PAGE ' +
              'before taking a fresh baseline.',
          };
        }
        state.baselineCallCount += 1;
        const label = `${BASELINE_LABEL_PREFIX}#${state.pageLoadId}-${state.baselineCallCount}`;
        return sampleImpl(state, label, durationSeconds, pullIntervalMs, true);
      },

      /** Records "the applied candidate was silent". Refuses if nothing is currently applied. */
      silent() {
        return recordJudgment('silent', undefined, contextStateNow());
      },
      /** Records "the applied candidate was still audible". Refuses if nothing is currently applied. */
      audible() {
        return recordJudgment('audible', undefined, contextStateNow());
      },
      /** Attaches a free-text note to the applied candidate. Refuses if nothing is currently applied. */
      note(text) {
        return recordJudgment(undefined, String(text), undefined);
      },

      /**
       * Clears the sessionStorage run record and starts a brand-new one on this page, right now. Use
       * this when you deliberately want a clean slate mid-session on the same page — not needed for the
       * normal reload-between-candidates flow, which continues the same run automatically.
       */
      startFreshRun() {
        try {
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
        } catch (_error) {
          // fall through — beginFreshRun still resets in-memory state even if the key can't be cleared
        }
        beginFreshRun(state, location.href);
        persistState(state);
        console.log(`[tabspotMuteProbe] started a fresh run: ${state.runId}. Previous run's data was discarded.`);
        return { ok: true, runId: state.runId };
      },

      /**
       * Prints and returns everything recorded so far this run: samples and ear judgements, plus (N17)
       * the baseline gate's own state — both conjuncts apply() checks, named separately, so a reader
       * months from now can tell whether a verdict in `judgments` had a control behind it without
       * having to re-derive it from `samples` by hand.
       */
      report() {
        const summary = {
          runId: state.runId,
          href: state.href,
          startedAt: state.startedAt,
          samples: state.samples,
          judgments: state.judgments,
          currentlyApplied: state.pageState.appliedCandidateId,
          baselineArmedOnPage: state.pageState.baselineOk,
          baselineOnRecordThisRun: hasBaselineOnRecord(state),
          baselineSummary: state.pageState.baselineSummary,
        };
        console.log('[tabspotMuteProbe] report:');
        console.table(
          Object.entries(state.judgments).map(([target, j]) => ({
            target,
            verdict: j.verdict,
            contextStateAtJudgment: j.contextStateAtJudgment,
            notes: j.notes ? j.notes.join(' | ') : '',
          })),
        );
        return summary;
      },

      // Marks this as a real, installed probe (as opposed to the DEV-absent stub below) so a re-paste
      // can tell the two apart and decide whether to adopt or replace what's already on `window`.
      __tabspotMuteProbeLive: true,
    };
  }

  // Idempotent install (R10): the recipe pastes this file on every pass, and doing that once too many
  // — or once on a tab left dirty from an earlier pass — must not silently replace a live probe with a
  // fresh one. A fresh probe's in-memory guards start clean while the *page* still carries whatever the
  // previous probe applied, and sessionStorage rehydrates the findings either way, so the install log
  // would read identically to a genuine fresh load. Adopt what's already there instead, and say so.
  if (isObject(window.tabspotMuteProbe) && window.tabspotMuteProbe.__tabspotMuteProbeLive === true) {
    const pageState = getPageState();
    const appliedNote =
      pageState.appliedCandidateId !== undefined ? ` — candidate "${pageState.appliedCandidateId}" is applied` : '';
    const baselineNote = pageState.baselineOk ? ', a baseline is recorded' : ', no baseline recorded yet';
    console.log(
      `[tabspotMuteProbe] already installed on this page load — keeping the existing probe and its state` +
        `${appliedNote}${baselineNote}. Re-pasting this file is a no-op once a live probe exists; call ` +
        'tabspotMuteProbe.report() to see what is recorded. If you just edited this file, reload the ' +
        'page first — the edit will not take otherwise. Reloading also gives you a clean slate.',
    );
    return;
  }

  // Only the __tabspot precondition is checked at install time — not xtzApi's reachability, which
  // every method below re-checks fresh on every call anyway. Failing hard here on a transient "UG
  // hasn't rendered yet" would lock the probe into a permanently-broken stub for the rest of the
  // session; the __tabspot check is the one precondition worth failing the whole install over, since
  // no method here can work around a DEV build that was never loaded.
  if (!isObject(window.__tabspot) || !isFn(window.__tabspot.findXtzApi)) {
    const reason =
      'window.__tabspot is missing (or window.__tabspot.findXtzApi is not a function). ' +
      'This means the DEV build is not loaded on this tab. Fix: build/run the DEV build ' +
      '(`pnpm dev`, or a build with import.meta.env.DEV true), load .output/chrome-mv3-dev/ ' +
      'as an unpacked extension in Chrome Dev, then reload this UG tab page.';
    console.error(`[tabspotMuteProbe] not installed: ${reason}`);
    const failure = { ok: false, reason };
    window.tabspotMuteProbe = {
      surface: () => failure,
      apply: async () => failure,
      sample: async () => failure,
      baseline: async () => failure,
      silent: () => failure,
      audible: () => failure,
      note: () => failure,
      startFreshRun: () => failure,
      report: () => failure,
    };
    return;
  }

  window.tabspotMuteProbe = makeProbe();
  console.log(
    '[tabspotMuteProbe] installed as window.tabspotMuteProbe. Start with probe.surface(), then record the ' +
      "mandatory MIDI baseline for THIS page load (see spike/RECIPE-3.4.md) before applying anything.",
  );
})();
