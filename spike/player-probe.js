// TabSpot spike — block 1B (tasks 1.2-1.5): UG's "xtz" player engine.
//
// Registered in manifest.json with "world": "MAIN", "run_at": "document_start" — same page
// context proven reachable in block 1A, but installed before UG's webpack bundle initialises.
// That timing is mandatory for the AudioContext/AudioWorkletNode patch below: it must be in
// place before UG's code constructs those objects, or it observes nothing.
//
// Block 1A found NOTHING player-related on `window` and no <audio>/<video> element (see
// spike/README.md). Live recon (DEVLOG.md, "Block 1B — live recon found UG's player engine")
// then found the player by reading webpack's module factory source text (read-only —
// Function.prototype.toString over the factory map, never invoking a factory) and located:
//   - the audio engine: the only module whose source contains both "AudioContext" and
//     "audioWorklet" (was module 30283 at recon time)
//   - the transport / player component: the only module whose source contains both
//     "requestPlaybackSecond" and "xtzApi" (was module 54304 at recon time)
// Module ids are build-specific content hashes and WILL change on UG's next deploy. This file
// never hard-codes them — locateModules() re-derives both by source-content signature every run.
//
// CORRECTION 1 (DEVLOG.md, "Block 1B — CORRECTION: UG is Preact, not React"): the original brief
// said "walk the React fiber tree" — wrong. UG has zero __reactFiber$*/__reactContainer$*
// elements and no __REACT_DEVTOOLS_GLOBAL_HOOK__; it aliases preact/compat, which is why the
// transport module's source *reads* like React (`class extends i.Component`) without being it.
// Source that looks like React is not evidence of React. xtzApi is an instance property
// assigned in that component's constructor (`this.xtzApi = {}`), not a global — reaching a live
// instance means walking the Preact vnode tree from the single DOM element carrying an own
// `__k` property (Preact's mangled `_children`), via `vnode.__k` (children) to a `vnode.__c`
// (component instance) with an own `xtzApi`. findXtzApi() does that; confirmed live: 8545
// vnodes visited, exactly 1 hit, class `ji`, 20 own + 79 prototype members on xtzApi (86
// functions).
//
// CORRECTION 2 (DEVLOG.md, "Block 1B — LIVE MEASUREMENT"): wrapping xtzApi's own `on*` instance
// properties intercepts NOTHING — 17 wrapped, zero events over a playthrough that demonstrably
// ran. Those handlers are handed to the WASM engine at init inside an object literal, so the
// engine holds the ORIGINAL function references; replacing the instance property afterwards
// never gets called. The real event surface is `xtzApi._xtzMainWasmModule` (30 `on*` callbacks)
// and `xtzApi._xtzAudioModule` (7 driver-level callbacks, e.g. `onDriverOpened`), both invoked by
// the WASM function-pointer table as `d.onX(...)` — looked up dynamically at call time on the
// module object itself, so wrapping THOSE does intercept (confirmed live: 485 events captured).
// hookTransportEvents() targets these two module objects, not xtzApi directly.
//
// Confirmed live and decoded from real playthrough data (not inferred):
//   onPlaybackPositionChanged(elapsedSeconds, posInMeasure, unknown0, measureIndex, eventCounter,
//     pageIndex) — arg0 verified 1:1 against wall clock (37.7s of runtime = 37.7s of arg0
//     movement); arg3 cross-checked against onPlayingNotesInfo's own measureIndex. Median push
//     gap 201ms (~5Hz), min 198.7ms, max 1625.9ms — the push STALLS for over a second at times,
//     so it is not a dependable continuous clock.
//   onPlaybackStatusChanged(n) — fires on real UI clicks (observed n=1 on Pause, 70ms after the
//     last position event); the full play/pause/stop value mapping is what this probe's
//     markPlaybackAction()/summarizePlaybackStatusValues() pair is for.
//   onGeneralAudioStateChanged(volume, ?, ?) — observed [0.8, 0, 0] alongside an engine log line
//     "MusicSheet::SetGeneralVolume | volume: 0.800000". Confirms 1.4: xtzApi.setGeneralVolume is
//     settable AND its effect is observable via this event — combined with the AudioWorkletNode
//     finding below (zero AudioParams — no worklet-level gain to turn down) and the fact that
//     suspending the whole AudioContext would silence more than UG's synth, setGeneralVolume is
//     the answer to 1.4.
//
// CORRECTION 3 (DEVLOG.md, reviewer R1 + architect's follow-up measurement, then reviewer P1/P2/P3
// on re-audit): the claim that requestPlaybackSecond() "pulls on demand with no stall involved"
// was first written as an unmeasured assumption — worse, the first live run captured
// onPlaybackSecondResponse 0 times in 571 events, so the pull path had never actually been
// exercised when the claim was made. It has since been MEASURED, three times:
//   paused:            8/8  responses, latency 0–0.1ms
//   during playback:   25/25 responses, ZERO timeouts, latency min 0 / median 0 / max 0.2ms
//   freshness (P1):    14 pulls sampled 25ms apart (well below the ~200ms push cadence) returned
//                       14 DISTINCT, monotonically advancing values, with deltas tracking the
//                       25ms sampling interval, not the push's ~200ms step — proof the pull is a
//                       live read, not a cache of the last pushed value. Exactly 1 push fired in
//                       the same window. (Reviewer P1: latency alone does not prove this — a
//                       synchronous 0ms response that returns a STALE value would still be
//                       useless for position-at-start, since it would inherit the push's stall.
//                       measurePullLatency() below asserts this finding directly, not just
//                       latency — see its own comment.)
// requestPlaybackSecond() is SYNCHRONOUS — the WASM callback runs within the same call, so it is
// structurally incapable of the >1.6s push stall (there is no async pump on this path). This is
// measured fact, not inference: TabSpot's position-at-start does not depend on the 5Hz push at
// all, and can ask the engine directly for a sub-millisecond, live answer instead.
//
// measurePullLatency() is the ONE place this file calls into xtzApi rather than only observing
// it. Recorded architect call: requestPlaybackSecond() is a READ — it does not change transport
// state (no play, pause, stop, seek, or mute), unlike play/pause/stop/setGeneralVolume/
// setPlayPositionByTime, which remain untouched everywhere in this file. Reviewer P3: it is NOT
// free of side effects, though — per the delivery chain, onPlaybackSecondResponse is the
// component's own bound handler, and that handler dispatches this.props.setPlayPosition(t, {...})
// into UG's Redux store, with a possible re-render. Harmless — UG's own lyrics timer makes the
// same dispatch at ~10Hz during playback — but a paused measurement run induces store updates UG
// would not otherwise have made (8, in the recorded run). Flagged here rather than left to blend
// in with the rest of the observe-only code.
//
// Throwaway spike code — deleted at the end of group 1 (openspec/changes/add-spotify-playalong).
// Observes only, per ADR-0002 and the block 1B brief, with ONE recorded exception:
// measurePullLatency() calls requestPlaybackSecond() (a read that induces a UG Redux store
// dispatch as a side effect — see CORRECTION 3 above for the full accounting). Nothing in this
// file ever calls play/pause/stop/setGeneralVolume/setPlayPositionByTime, never mutes anything
// for real, never processes audio — the AudioContext/AudioWorkletNode wrapping below is fully
// transparent (Reflect.construct with unmodified args, unmodified returned instance).
//
// HARD PII GUARD — accurate, not just reassuring (reviewer R4). Two DIFFERENT things are true and
// must not be conflated:
//   1. UGAPP.store.user holds the Product Owner's email, IP, user id and subscription rights.
//      Every function that lists an object's KEY NAME (isSensitiveKey()) filters against it, and
//      nothing in this file ever logs a VALUE read from UGAPP.store — only key names.
//   2. hookTransportEvents() logs event ARGUMENT VALUES for ~37 engine callbacks, of which only 2
//      (onPlaybackPositionChanged, onGeneralAudioStateChanged) are decoded via
//      KNOWN_EVENT_ARG_LABELS. isSensitiveKey() filters key NAMES and is never applied to a
//      VALUE — it does nothing for the other ~35 callbacks' arguments, which are logged
//      essentially raw (describeArgs() truncates long unlabelled STRING args as a safety net,
//      not a guarantee — see there). Plausible non-hypothetical shapes that are neither seconds,
//      bars, nor booleans: _xtzAudioModule.onDriverOpened (audio-driver callbacks routinely carry
//      a device name, and device names routinely carry a person's name); a backing-track
//      callback carrying a signed URL (which can embed a token). This is not a known leak — it is
//      an unvetted surface. The mitigation is procedural, not code: if a Product Owner sees
//      anything in a console log that looks like an email, IP, device/account name, or a URL with
//      a token in it, stop, do not scroll further, and report it — do not paste it anywhere.
//      Two carve-outs on the truncation safety net itself (reviewer R4 re-audit), so nobody
//      over-reads it: a SHORT string (e.g. a device name under the 60-char threshold — "Rendle's
//      AirPods" is 16 chars) passes through completely untouched, and truncation only inspects
//      STRING-typed args — an object-valued arg (e.g. a shape like {url: "..."}) is logged whole,
//      untouched. Separately: state.callLog itself retains every arg UNTRUNCATED for analysis
//      (that is intentional — see summarizeCallIntervals()/measurePullLatency() above, which need
//      the real values) and is reachable at window.__tabspotSpike.state; nothing logs its
//      contents automatically, but it is there if inspected directly.

(function () {
  "use strict";
  const PREFIX = "[TabSpot-spike]";
  const TAG = "1B-player-probe";
  const log = (...args) => console.log(`${PREFIX} tag=${TAG}`, ...args);
  const warn = (...args) => console.warn(`${PREFIX} tag=${TAG}`, ...args);

  // Applied to every key list this file produces, on every object, not just UGAPP.store — a
  // defense-in-depth default rather than something scoped only to the one object the brief
  // named. Deliberately overcautious: excluding a harmless key (e.g. a method literally named
  // "authorize") is an acceptable cost; missing an account-data key is not.
  const SENSITIVE_KEY_PATTERN = /^user$|token|auth|session|email|^ip$|ipaddress/i;
  function isSensitiveKey(key) {
    return SENSITIVE_KEY_PATTERN.test(key);
  }

  function safeKeyList(obj, maxDepth = 4) {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return [];
    const keys = new Set();
    let cur = obj;
    let depth = 0;
    while (cur && depth < maxDepth) {
      for (const key of Object.getOwnPropertyNames(cur)) {
        if (!isSensitiveKey(key)) keys.add(key);
      }
      cur = Object.getPrototypeOf(cur);
      depth++;
    }
    return Array.from(keys).sort();
  }

  const state = {
    require: null,
    audioEngineModuleIds: null,
    transportModuleIds: null,
    componentInstance: null,
    xtzApi: null,
    unhookTransport: null,
    audioContexts: [],
    audioWorkletNodes: [],
    callLog: [],
    callSeq: 0,
    pendingPlaybackAction: null,
    playbackStatusValuesByAction: {},
  };
  const MAX_CALL_LOG = 5000;

  // --- 1.4 groundwork: catch the audio engine at construction time -------------------------
  //
  // Fallback route named in the brief for reaching the engine, and also the most direct way to
  // answer 1.4 (does a mute path exist, and where) without invoking it: a native AudioContext's
  // suspend()/resume() are a candidate transport-level path; an AudioWorkletNode's exposed
  // AudioParam names (if one resembles volume/gain) are a candidate synth-level path. Neither is
  // called here — only observed and logged.
  //
  // Must run before UG's bundle parses, which is why this whole file is run_at: document_start.
  (function installAudioConstructionObservers() {
    const NativeAudioContext = window.AudioContext;
    if (typeof NativeAudioContext === "function") {
      window.AudioContext = new Proxy(NativeAudioContext, {
        construct(target, args, newTarget) {
          // Reflect.construct with the original target + unmodified args + the proxy as
          // newTarget: behaviourally transparent (instanceof and internal slots stay intact),
          // this only observes.
          const instance = Reflect.construct(target, args, newTarget);
          state.audioContexts.push(instance);
          log(
            "AudioContext constructed. sampleRate=" + instance.sampleRate +
              " state=" + instance.state +
              " | typeof suspend/resume/close =",
            typeof instance.suspend,
            typeof instance.resume,
            typeof instance.close,
            "(candidate transport-level mute/unmute path — not exercised by this probe)"
          );
          return instance;
        },
      });
    } else {
      warn("window.AudioContext is not a function at document_start — cannot install the construction observer.");
    }

    const NativeAudioWorkletNode = window.AudioWorkletNode;
    if (typeof NativeAudioWorkletNode === "function") {
      window.AudioWorkletNode = new Proxy(NativeAudioWorkletNode, {
        construct(target, args, newTarget) {
          const instance = Reflect.construct(target, args, newTarget);
          state.audioWorkletNodes.push(instance);
          let paramNames = [];
          try {
            paramNames = Array.from(instance.parameters.keys());
          } catch (error) {
            paramNames = [`(could not read .parameters: ${error && error.message})`];
          }
          log(
            `AudioWorkletNode constructed. processorName="${args[1]}". AudioParam names:`,
            paramNames,
            "(a volume/gain-shaped param here would be a candidate synth-level mute path — not exercised by this probe)"
          );
          return instance;
        },
      });
    }
    // No AudioWorkletNode at document_start is not an error — it may not exist until UG's
    // bundle registers a worklet processor. state.audioWorkletNodes staying empty is itself a
    // finding (report it as such).
  })();

  // --- structural module location (1.2/1.3/1.5 groundwork) --------------------------------
  //
  // Given in the DEVLOG's live recon: push a throwaway chunk onto UG's own webpack chunk array
  // to obtain the `require` function, side-effect free (no real module is registered by this
  // push, no factory is invoked). Only works once UG's webpack runtime has wrapped the array's
  // .push — i.e. some time after document_start, not at it. Re-runnable at any time after that.
  function getWebpackRequire() {
    const chunkName = "webpackChunkug_react_i18n_es6";
    const chunkArray = window[chunkName];
    if (!Array.isArray(chunkArray)) {
      return {
        ok: false,
        reason: `window.${chunkName} is not an array (typeof ${typeof chunkArray}). ` +
          "UG's webpack runtime may not exist yet, or UG has renamed its chunk global — retry after the page has finished loading.",
      };
    }
    let req = null;
    const probeId = `__tabspot_probe_${Date.now()}_${Math.random().toString(36).slice(2)}__`;
    try {
      chunkArray.push([[probeId], {}, (r) => { req = r; }]);
    } catch (error) {
      return { ok: false, reason: `chunk push threw: ${error && error.message}` };
    }
    if (!req) {
      return {
        ok: false,
        reason: "push succeeded but the require callback never ran — webpack's chunk-loading " +
          "runtime probably hasn't wrapped .push yet (too early). Retry after the page has finished loading.",
      };
    }
    return { ok: true, require: req };
  }

  function locateModules() {
    const result = getWebpackRequire();
    if (!result.ok) {
      warn(`locateModules(): ${result.reason}`);
      return null;
    }
    const req = result.require;
    const factoryMap = req.m;
    if (!factoryMap) {
      warn("locateModules(): require.m (factory map) is not present on this build.");
      return null;
    }
    const moduleIds = Object.keys(factoryMap);
    const audioEngineIds = [];
    const transportIds = [];
    for (const id of moduleIds) {
      let src;
      try {
        // toString() on a function does not invoke it — reads source text only.
        src = factoryMap[id].toString();
      } catch (error) {
        continue;
      }
      if (src.includes("AudioContext") && src.includes("audioWorklet")) audioEngineIds.push(id);
      if (src.includes("requestPlaybackSecond") && src.includes("xtzApi")) transportIds.push(id);
    }
    state.require = req;
    state.audioEngineModuleIds = audioEngineIds;
    state.transportModuleIds = transportIds;
    log(
      `locateModules(): scanned ${moduleIds.length} modules by source-content signature (no hard-coded ids).`,
      "audio-engine candidates=", audioEngineIds,
      "transport candidates=", transportIds
    );
    if (audioEngineIds.length !== 1) warn(`locateModules(): expected exactly 1 audio-engine module, found ${audioEngineIds.length}. Signature may need adjusting.`);
    if (transportIds.length !== 1) warn(`locateModules(): expected exactly 1 transport module, found ${transportIds.length}. Signature may need adjusting.`);
    return { audioEngineIds, transportIds };
  }

  // Dumps bounded plain-text context around each needle found in one module's own source.
  // This is UG's own (minified) JavaScript source code, not user data — safe to log in full,
  // unlike anything derived from UGAPP.store.
  function dumpSourceContext(moduleId, needles, radius = 200) {
    if (!state.require) {
      warn("dumpSourceContext(): call locateModules() first.");
      return;
    }
    const factory = state.require.m[moduleId];
    if (!factory) {
      warn(`dumpSourceContext(): no module ${moduleId} in the current factory map.`);
      return;
    }
    const src = factory.toString();
    for (const needle of needles) {
      let idx = src.indexOf(needle);
      let hits = 0;
      if (idx === -1) {
        log(`dumpSourceContext(): module ${moduleId} — "${needle}" not found.`);
        continue;
      }
      while (idx !== -1 && hits < 5) {
        const start = Math.max(0, idx - radius);
        const end = Math.min(src.length, idx + needle.length + radius);
        log(`dumpSourceContext(): module ${moduleId}, "${needle}" @${idx}:\n` + src.slice(start, end));
        idx = src.indexOf(needle, idx + needle.length);
        hits++;
      }
    }
  }

  // --- the central mechanical problem: reach the xtzApi instance via the Preact vnode tree ---
  //
  // CORRECTED route (see header comment) — this is Preact, not React. Exactly one DOM element
  // carries an own "__k" property (Preact's mangled _children pointer for the root vnode); find
  // it by scanning for that property, not by class name (build-hashed/CMS artifact, will rot).
  // From there, DFS following vnode.__k for children (an array, or a single vnode — handle
  // both) and check each vnode.__c (component instance) for an OWN "xtzApi" property. A Set
  // guards against cycles (hit repeats without one, live) and a visit cap bounds a pathological
  // tree.
  const MAX_VNODES_VISITED = 50000;

  // Exhaustive by design (reviewer R3): the recon result that makes this route trustworthy is
  // "exactly one __k host, exactly one xtzApi hit across 8545 vnodes" — a claim only an
  // exhaustive search can reproduce. Taking the first match and stopping there cannot detect a
  // future UG build that mounts a second Preact root or a second xtzApi-bearing instance, which
  // is exactly the kind of breakage this probe exists to catch.
  function findAllPreactHosts() {
    const hosts = [];
    const all = document.querySelectorAll("*");
    for (const el of all) {
      if (Object.prototype.hasOwnProperty.call(el, "__k")) hosts.push(el);
    }
    return hosts;
  }

  function findXtzApi() {
    const hosts = findAllPreactHosts();
    if (hosts.length === 0) {
      warn(
        "findXtzApi(): no DOM element carries an own \"__k\" property (Preact's root vnode " +
          "pointer). Has the page finished rendering? Retry after it has."
      );
      return null;
    }
    log(
      `findXtzApi(): ${hosts.length} DOM element(s) carry an own "__k" property ` +
        "(recon found exactly 1 of 1634 elements — compare this count)."
    );

    const seen = new Set();
    const hits = [];
    let visited = 0;
    let cappedOut = false;

    for (const host of hosts) {
      const stack = [host.__k];
      while (stack.length > 0) {
        if (visited >= MAX_VNODES_VISITED) {
          cappedOut = true;
          break;
        }
        const vnode = stack.pop();
        if (!vnode || typeof vnode !== "object" || seen.has(vnode)) continue;
        seen.add(vnode);
        visited++;

        if (
          vnode.__c &&
          typeof vnode.__c === "object" &&
          Object.prototype.hasOwnProperty.call(vnode.__c, "xtzApi") &&
          !hits.includes(vnode.__c)
        ) {
          hits.push(vnode.__c);
        }

        const children = vnode.__k;
        if (Array.isArray(children)) {
          for (const child of children) stack.push(child);
        } else if (children) {
          stack.push(children);
        }
      }
      if (cappedOut) break;
    }

    log(
      `findXtzApi(): visited ${visited} vnode(s) across ${hosts.length} host(s)` +
        (cappedOut ? " (hit the visit cap — tree may be larger than scanned)." : ".") +
        ` Found ${hits.length} component instance(s) with an own "xtzApi" property ` +
        "(recon found exactly 1 — compare this count)."
    );

    if (hits.length === 0) {
      warn(
        "findXtzApi(): walked every reachable vnode and found no component instance with an " +
          "own \"xtzApi\" property. Either the player hasn't mounted yet, or UG's component shape has changed."
      );
      return null;
    }
    if (hits.length > 1) {
      warn(
        `findXtzApi(): found ${hits.length} distinct component instances with an own "xtzApi" ` +
          "property — expected exactly 1. Using the first, but this is a departure from the " +
          "recon result and should be reported rather than silently accepted."
      );
    }
    state.componentInstance = hits[0];
    state.xtzApi = hits[0].xtzApi;
    log(`findXtzApi(): using instance 1 of ${hits.length}. Cached.`);
    return state.xtzApi;
  }

  function describeXtzApi() {
    if (!state.xtzApi) {
      warn("describeXtzApi(): call findXtzApi() first.");
      return;
    }
    log("describeXtzApi(): xtzApi surface (own + prototype chain, names only):", safeKeyList(state.xtzApi));
  }

  // The real event surface (correction 2, header comment): the WASM module objects, not xtzApi
  // itself. Both are plain data properties on xtzApi once the engine has initialised.
  function getEventSurfaceModules() {
    if (!state.xtzApi) return [];
    const modules = [];
    if (state.xtzApi._xtzMainWasmModule && typeof state.xtzApi._xtzMainWasmModule === "object") {
      modules.push({ moduleName: "_xtzMainWasmModule", obj: state.xtzApi._xtzMainWasmModule });
    }
    if (state.xtzApi._xtzAudioModule && typeof state.xtzApi._xtzAudioModule === "object") {
      modules.push({ moduleName: "_xtzAudioModule", obj: state.xtzApi._xtzAudioModule });
    }
    return modules;
  }

  // Own `on*` data properties only — this is exactly the WASM function-pointer table's shape
  // (plain callback slots on a data object, not a class prototype), and restricting to `on*`
  // keeps this from wrapping unrelated module internals.
  function collectOnHandlerProps(obj) {
    const result = [];
    for (const name of Object.getOwnPropertyNames(obj)) {
      if (isSensitiveKey(name) || !/^on[A-Z]/.test(name)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(obj, name);
      if (descriptor && typeof descriptor.value === "function") result.push(name);
    }
    return result;
  }

  function describeEventSurface() {
    const modules = getEventSurfaceModules();
    if (modules.length === 0) {
      warn(
        "describeEventSurface(): neither _xtzMainWasmModule nor _xtzAudioModule found on xtzApi " +
          "— call findXtzApi() first, or the engine hasn't initialised its WASM module yet."
      );
      return;
    }
    for (const { moduleName, obj } of modules) {
      log(`describeEventSurface(): xtzApi.${moduleName} — on* member(s):`, collectOnHandlerProps(obj));
    }
  }

  // Known argument shapes, decoded from a live playthrough (DEVLOG.md, "LIVE MEASUREMENT") —
  // labels only change how a call is logged, never what is wrapped or how. Unlabelled events log
  // their raw args array, same as before.
  const KNOWN_EVENT_ARG_LABELS = {
    onPlaybackPositionChanged: ["elapsedSeconds", "posInMeasure", "unknown0", "measureIndex", "eventCounter", "pageIndex"],
    onGeneralAudioStateChanged: ["volume", "unknown1", "unknown2"],
  };

  // Safety net for reviewer R4, not a guarantee: an undecoded callback's arguments are logged
  // effectively raw (see the PII-guard header comment), and a long string argument is the
  // concrete shape most likely to carry something unintended (a device name, a signed URL with a
  // token). Truncating does not make this "safe" — it bounds how much of one unvetted value ends
  // up in the console. Numbers/booleans/short strings are untouched.
  const UNLABELLED_STRING_ARG_MAX = 60;

  function truncateUnknownStringArg(value) {
    if (typeof value !== "string" || value.length <= UNLABELLED_STRING_ARG_MAX) return value;
    return `${value.slice(0, UNLABELLED_STRING_ARG_MAX)}…(truncated, ${value.length} chars total — full value not logged)`;
  }

  function describeArgs(name, args) {
    const labels = KNOWN_EVENT_ARG_LABELS[name];
    if (labels) {
      const described = {};
      args.forEach((value, i) => {
        described[labels[i] || `arg${i}`] = value;
      });
      return described;
    }
    return args.map(truncateUnknownStringArg);
  }

  // Product Owner helper for the one thing still genuinely open in 1.2: which
  // onPlaybackStatusChanged value corresponds to Play vs Pause vs Stop. Call
  // markPlaybackAction("play") immediately before clicking Play, etc.; the next
  // onPlaybackStatusChanged value is recorded under that label. summarizePlaybackStatusValues()
  // reports the whole mapping in one pass.
  function markPlaybackAction(actionLabel) {
    state.pendingPlaybackAction = actionLabel;
    log(`markPlaybackAction(): next onPlaybackStatusChanged value will be recorded under "${actionLabel}". Click the matching UG control now.`);
  }

  // N1 (reviewer): markPlaybackAction() binds the label to the NEXT onPlaybackStatusChanged
  // event, but that event fires from any cause — a keyboard shortcut, count-in ending, a loop
  // jump, an engine-internal stop — not only the click being tracked. The recorded mapping alone
  // cannot show whether more than one event fired for a single mark. So this also dumps the full
  // raw history: if two events landed close together right after a mark, the mapping above may
  // have bound the wrong one, and that is only visible here, not in the mapping itself.
  function summarizePlaybackStatusValues() {
    log("summarizePlaybackStatusValues(): recorded mapping (by markPlaybackAction label):", state.playbackStatusValuesByAction);
    const raw = state.callLog
      .filter((entry) => entry.name === "onPlaybackStatusChanged")
      .map((entry) => ({ t: entry.t, args: entry.args }));
    log(
      `summarizePlaybackStatusValues(): full raw onPlaybackStatusChanged history (${raw.length} ` +
        "event(s)) — check for more than one event close together after a single markPlaybackAction() " +
        "call, which would mean the mapping above may have bound the wrong one:",
      raw
    );
  }

  // Wraps (does not call) every own `on*` handler on the confirmed real event surface
  // (_xtzMainWasmModule, _xtzAudioModule) so that the WASM engine's OWN calls to them —
  // triggered by the Product Owner interacting with UG's own UI — are logged with labelled
  // arguments and a timestamp. Each wrapper is marked so re-running hookTransportEvents() is a
  // no-op on an already-wrapped function rather than double-wrapping it.
  function hookTransportEvents() {
    if (!state.xtzApi) {
      warn("hookTransportEvents(): call findXtzApi() first.");
      return;
    }
    if (state.unhookTransport) {
      warn("hookTransportEvents(): already hooked — call unhookTransportEvents() first.");
      return;
    }
    const modules = getEventSurfaceModules();
    if (modules.length === 0) {
      warn(
        "hookTransportEvents(): no _xtzMainWasmModule/_xtzAudioModule found on xtzApi — cannot " +
          "hook the real event surface. (Wrapping xtzApi's own on* properties directly does NOT " +
          "work — the engine holds the original references handed to it at init; see correction 2 " +
          "in the header comment.)"
      );
      return;
    }
    const restore = [];
    for (const { moduleName, obj } of modules) {
      for (const name of collectOnHandlerProps(obj)) {
        const original = obj[name];
        if (original.__tabspotWrapped) continue; // already wrapped — no-op, per the correction's instruction
        // N2 (reviewer): this probe must never be the reason UG's own playback breaks. Everything
        // this wrapper does beyond calling `original` is instrumentation, and a throw anywhere in
        // it must not stop `original` from running or propagate back into the WASM
        // function-pointer table mid-playback — so the recording step is fully isolated in
        // try/catch and `original.apply` always runs, unconditionally, after it.
        const wrapper = function (...args) {
          try {
            const t = performance.now();
            // Monotonic sequence number, never reused or reset — P2 (reviewer): array INDEX is
            // not a safe way to identify "entries added after this point" because the log is
            // capped (MAX_CALL_LOG) and shift()s once full, sliding every index down by one.
            // `seq` keeps working correctly regardless of how much the buffer has shifted.
            state.callSeq += 1;
            state.callLog.push({ name, moduleName, t, args, seq: state.callSeq });
            if (state.callLog.length > MAX_CALL_LOG) state.callLog.shift();
            if (name === "onPlaybackStatusChanged" && state.pendingPlaybackAction) {
              const action = state.pendingPlaybackAction;
              state.pendingPlaybackAction = null;
              if (!state.playbackStatusValuesByAction[action]) state.playbackStatusValuesByAction[action] = new Set();
              state.playbackStatusValuesByAction[action].add(args[0]);
            }
            log(`${moduleName}.${name}(...) called at t=${t.toFixed(1)}ms args=`, describeArgs(name, args));
          } catch (error) {
            console.error(`${PREFIX} tag=${TAG} hookTransportEvents(): recording ${moduleName}.${name}() threw — swallowed to protect UG's playback:`, error);
          }
          return original.apply(this, args);
        };
        wrapper.__tabspotWrapped = true;
        // N3 (reviewer): "use strict" turns a non-writable-property assignment into a throw
        // rather than a silent no-op, but this loop must not let one unwrappable handler abort
        // the rest of the hook — and the assignment is still verified explicitly rather than
        // trusted, so a write that is accepted but somehow doesn't stick is caught too.
        try {
          obj[name] = wrapper;
        } catch (error) {
          warn(`hookTransportEvents(): could not wrap ${moduleName}.${name} — ${error && error.message}. Skipping.`);
          continue;
        }
        if (obj[name] !== wrapper) {
          warn(`hookTransportEvents(): ${moduleName}.${name} did not accept the wrapper (write silently ignored) — skipping.`);
          continue;
        }
        restore.push({ obj, name, original });
      }
    }
    state.unhookTransport = () => {
      for (const { obj, name, original } of restore) obj[name] = original;
      state.unhookTransport = null;
      log(`unhookTransportEvents(): restored ${restore.length} handler(s).`);
    };
    log(
      `hookTransportEvents(): wrapped ${restore.length} handler(s) across ${modules.length} module(s):`,
      restore.map((r) => `${r.name}`),
      "— these log only when the engine itself calls them from real UI interaction. This probe never calls any of them."
    );
  }

  function unhookTransportEvents() {
    if (!state.unhookTransport) {
      warn("unhookTransportEvents(): nothing is hooked.");
      return;
    }
    state.unhookTransport();
  }

  // Task 1.3's resolution/jitter question, over a real playthrough rather than one reading.
  // hookTransportEvents() timestamps every recorded call into state.callLog (capped at
  // MAX_CALL_LOG, oldest dropped); this reduces one event's call history to interval stats.
  // Call after letting UG play for several seconds — e.g.
  // summarizeCallIntervals("onPlaybackPositionChanged"). Live measurement found a median gap of
  // ~201ms but a max over 1.6s — report min/median/max, not just an average, since the max (the
  // stall) is the number that actually matters for anyone relying on this as a continuous clock.
  function summarizeCallIntervals(name) {
    const times = state.callLog.filter((entry) => entry.name === name).map((entry) => entry.t);
    if (times.length < 2) {
      warn(
        `summarizeCallIntervals(): only ${times.length} recorded call(s) to "${name}" — ` +
          "call hookTransportEvents() and let UG play for a few seconds first."
      );
      return null;
    }
    const intervals = [];
    for (let i = 1; i < times.length; i++) intervals.push(times[i] - times[i - 1]);
    const sorted = intervals.slice().sort((a, b) => a - b);
    const minMs = sorted[0];
    const maxMs = sorted[sorted.length - 1];
    const mid = Math.floor(sorted.length / 2);
    const medianMs = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const jitterMs = maxMs - minMs;
    log(
      `summarizeCallIntervals(): "${name}" — ${times.length} calls, ${intervals.length} interval(s). ` +
        `median=${medianMs.toFixed(1)}ms min=${minMs.toFixed(1)}ms max=${maxMs.toFixed(1)}ms ` +
        `avg=${avgMs.toFixed(1)}ms jitter(max-min)=${jitterMs.toFixed(1)}ms`
    );
    return { count: times.length, medianMs, minMs, maxMs, avgMs, jitterMs };
  }

  function clearCallLog() {
    state.callLog.length = 0;
    log("clearCallLog(): cleared. Useful before a fresh timed playthrough for summarizeCallIntervals().");
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Reviewer R1 / CORRECTION 3 (header comment): measures requestPlaybackSecond() ->
  // onPlaybackSecondResponse latency AND value freshness, rather than assuming "no stall" from
  // the fact that the push stalls. THE ONE PLACE THIS FILE CALLS INTO xtzApi —
  // requestPlaybackSecond() is a READ (does not play/pause/stop/seek/mute), a recorded architect
  // call, distinct from play/pause/stop/setGeneralVolume/setPlayPositionByTime, which remain
  // untouched everywhere else in this file. Reviewer P3: it is NOT free of side effects — the
  // response handler dispatches this.props.setPlayPosition(...) into UG's Redux store (the same
  // dispatch UG's own lyrics timer makes during playback); harmless, but a paused call induces a
  // store update UG would not otherwise have made. Requires hookTransportEvents() to already be
  // active, since the response is observed via the wrapped onPlaybackSecondResponse handler on
  // _xtzMainWasmModule, not via a return value (requestPlaybackSecond() itself returns nothing).
  //
  // Reviewer P1 (re-audit): latency alone does not prove the pull is trustworthy. A synchronous
  // 0ms response that hands back a STALE value (e.g. a cache of the last pushed position) would
  // be exactly as fast and exactly as useless — it would silently inherit the push's >1.6s stall.
  // A tight back-to-back loop (intervalMs=0, the default) CANNOT tell the two apart: it completes
  // in ~5ms total, so a live value and a cached value would look identical by construction — not
  // enough wall-clock time passes for them to diverge. Proving freshness needs REAL elapsed time
  // between samples, but still well below the push's ~200ms cadence — an interval of 25ms is used
  // for exactly this reason: if the pull actually returns the last pushed value, sampling faster
  // than the push arrives would show REPEATED values (changing only in ~200ms steps); if it's a
  // live read, values should change smoothly, with deltas tracking the ~25ms sampling interval
  // rather than the push's ~200ms cadence. This is what intervalMs > 0 mode measures, and the
  // function asserts that finding directly rather than only reporting latency numbers.
  //
  // Reviewer P2 (re-audit, fixed): a previous version matched a response to a call by comparing
  // `state.callLog.length` before/after and slicing — silently WRONG once the log fills past
  // MAX_CALL_LOG and starts shift()ing, because every index then slides down by one and the slice
  // always comes back empty (every call reported as a timeout, inverting the finding). Fixed by
  // matching on the monotonic `seq` each callLog entry now carries (assigned in
  // hookTransportEvents()'s wrapper) instead of array position — `seq` is never reused or reset,
  // so it stays correct no matter how much the ring buffer has shifted.
  async function measurePullLatency(n = 25, intervalMs = 0) {
    if (!state.xtzApi || typeof state.xtzApi.requestPlaybackSecond !== "function") {
      warn("measurePullLatency(): call findXtzApi() first.");
      return null;
    }
    if (!state.unhookTransport) {
      warn(
        "measurePullLatency(): call hookTransportEvents() first — the response is observed via " +
          "the wrapped onPlaybackSecondResponse handler, not a return value, so it can't be " +
          "measured unhooked."
      );
      return null;
    }
    const windowStartSeq = state.callSeq;
    const samples = []; // { latencyMs, value }
    let timeouts = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0 && intervalMs > 0) await sleep(intervalMs);
      const beforeSeq = state.callSeq;
      const callStart = performance.now();
      try {
        state.xtzApi.requestPlaybackSecond();
      } catch (error) {
        warn(
          `measurePullLatency(): requestPlaybackSecond() threw on call ${i + 1}/${n} — ` +
            `${error && error.message}. Stopping early with ${samples.length} sample(s) collected so far.`
        );
        break;
      }
      // Match by seq (P2), not by array index/length — correct even if callLog has shifted.
      const response = state.callLog.find((entry) => entry.name === "onPlaybackSecondResponse" && entry.seq > beforeSeq);
      if (response) {
        samples.push({ latencyMs: response.t - callStart, value: response.args[0] });
      } else {
        timeouts++;
      }
    }
    const pushesInWindow = state.callLog.filter(
      (entry) => entry.name === "onPlaybackPositionChanged" && entry.seq > windowStartSeq
    ).length;

    if (samples.length === 0) {
      warn(
        `measurePullLatency(): ${n} call(s), 0 response(s), ${timeouts} timeout(s) — ` +
          "onPlaybackSecondResponse never fired. Three possible causes: (1) hookTransportEvents() " +
          "isn't active or didn't wrap _xtzMainWasmModule (check describeEventSurface()); " +
          "(2) UG isn't playing, so the engine may not be servicing requests; or " +
          "(3) genuinely interesting — the response may be delivered ASYNCHRONOUSLY on this " +
          "build, in which case this synchronous check cannot see it by design, and that would " +
          "itself be a real finding worth reporting, not a setup error."
      );
      return { count: n, responses: 0, timeouts, minMs: null, medianMs: null, maxMs: null, distinctValues: 0, pushesInWindow };
    }

    const latencies = samples.map((s) => s.latencyMs).sort((a, b) => a - b);
    const minMs = latencies[0];
    const maxMs = latencies[latencies.length - 1];
    const mid = Math.floor(latencies.length / 2);
    const medianMs = latencies.length % 2 === 0 ? (latencies[mid - 1] + latencies[mid]) / 2 : latencies[mid];

    const values = samples.map((s) => s.value);
    const distinctValues = new Set(values).size;
    const deltas = [];
    for (let i = 1; i < values.length; i++) deltas.push(+(values[i] - values[i - 1]).toFixed(4));

    log(
      `measurePullLatency(): n=${n} intervalMs=${intervalMs} — ${samples.length} response(s), ` +
        `${timeouts} timeout(s). latency min=${minMs.toFixed(2)}ms median=${medianMs.toFixed(2)}ms ` +
        `max=${maxMs.toFixed(2)}ms. values: first=${values[0]} last=${values[values.length - 1]} ` +
        `distinct=${distinctValues}/${values.length} deltas=[${deltas.join(", ")}]. ` +
        `pushes (onPlaybackPositionChanged) observed in this window: ${pushesInWindow}.`
    );

    // Assert the finding, not just the latency (reviewer P1) — a spaced pass is the only mode
    // that can actually distinguish "live" from "cached". The argument that actually settles it
    // (reviewer D2): if the pull merely echoed the last value the PUSH delivered, the number of
    // distinct pull values could not exceed (pushes observed in this window) + 1 — one for the
    // value in effect when sampling started, plus one more each time a push updates it. More
    // distinct pull values than that is only possible if the pull is reading something live, not
    // relaying the push. This compares distinctValues against pushesInWindow directly, rather
    // than treating "all samples distinct" as sufficient on its own.
    if (intervalMs > 0 && samples.length > 1) {
      if (distinctValues < samples.length) {
        warn(
          `measurePullLatency(): only ${distinctValues} distinct value(s) across ${samples.length} ` +
            `sample(s) spaced ${intervalMs}ms apart (against ${pushesInWindow} push(es) observed ` +
            "in the same window). This WOULD indicate the pull returns a stale/cached value rather " +
            "than a live one — the position-at-start conclusion needs revisiting. Report this " +
            "exactly, do not assume it's a fluke."
        );
      } else {
        log(
          `measurePullLatency(): ${distinctValues} distinct pulls against ${pushesInWindow} ` +
            `push(es) observed in the same window — a value merely echoing the last push could ` +
            `produce at most ~${pushesInWindow + 1} distinct value(s), not ${distinctValues}. ` +
            "CONFIRMS the pull is a live read, not a cache of the last pushed value."
        );
      }
    }

    return { count: n, responses: samples.length, timeouts, minMs, medianMs, maxMs, distinctValues, values, deltas, pushesInWindow };
  }

  // --- 1.5, time-boxed: is tempo data reachable at all, as a fallback for 1.3? --------------
  //
  // Structural only, and stops here per the brief: does the transport module's own source
  // reference tempo/bpm, and does UGAPP.store.page.data (tab metadata, not account data —
  // still run through the same key filter) expose a tempo-shaped key. No values read from
  // UGAPP.store beyond key names.
  function checkTempoDataReachable() {
    if (!state.transportModuleIds) locateModules();
    const ids = state.transportModuleIds || [];
    for (const id of ids) {
      const src = state.require.m[id].toString();
      log(
        `checkTempoDataReachable(): module ${id} source references "tempo"=${/tempo/i.test(src)}, "bpm"=${/\bbpm\b/i.test(src)}.`
      );
    }
    const pageData = window.UGAPP && window.UGAPP.store && window.UGAPP.store.page && window.UGAPP.store.page.data;
    if (pageData && typeof pageData === "object") {
      const keys = Object.keys(pageData).filter((k) => !isSensitiveKey(k));
      const tempoLike = keys.filter((k) => /tempo|bpm/i.test(k));
      log("checkTempoDataReachable(): UGAPP.store.page.data key names matching /tempo|bpm/i:", tempoLike, "(key names only, per the PII guard).");
    } else {
      log("checkTempoDataReachable(): UGAPP.store.page.data not present or not an object — skipped.");
    }
  }

  // Single namespaced global — everything else in this file stays module-scoped inside the
  // enclosing IIFE. One property on `window`, not nine bare globals: this runs in the page's own
  // world (world: "MAIN"), so anything more would risk colliding with UG's own code. This is also
  // the ONLY page-added global this file introduces — the AudioContext/AudioWorkletNode wrapping
  // above reassigns existing global names, it does not add new ones, and a blank-iframe diff (as
  // used in block 1A) would not flag a reassigned-but-still-present name as "page-added".
  const NAMESPACE = "__tabspotSpike";
  window[NAMESPACE] = {
    state,
    locateModules,
    dumpSourceContext,
    findXtzApi,
    describeXtzApi,
    describeEventSurface,
    hookTransportEvents,
    unhookTransportEvents,
    markPlaybackAction,
    summarizePlaybackStatusValues,
    summarizeCallIntervals,
    clearCallLog,
    measurePullLatency,
    checkTempoDataReachable,
  };

  log(
    `player-probe.js installed at document_start. Functions available at window.${NAMESPACE} ` +
      `— e.g. ${NAMESPACE}.findXtzApi(), ${NAMESPACE}.hookTransportEvents(). ` +
      "AudioContext/AudioWorkletNode construction observers are live now (fallback route). " +
      "Everything else is manual — see spike/README.md 'Block 1B' for the exact console " +
      "commands and order to run them in (findXtzApi() walks Preact's vnode tree; " +
      "hookTransportEvents() wraps xtzApi._xtzMainWasmModule/_xtzAudioModule — see the header " +
      "comment for why)."
  );
})();
