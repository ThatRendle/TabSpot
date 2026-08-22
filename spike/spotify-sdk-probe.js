// TabSpot spike — block 1C-revised (tasks 1.6-1.7), re-aimed by ADR-0004.
//
// ADR-0002's model (drive an open.spotify.com tab) is dead — see spike/FINDINGS-1C.md and
// ADR-0004. This probe answers ADR-0004's own open risk instead: can the Spotify Web Playback
// SDK be injected into and run inside a UG Pro tab page, how precise is player.seek(), and —
// the measurement this block adds — can it be started and restarted dozens of times (task 7.6)
// after a single human gesture, or does it carry the same visibility+gesture start gate that
// killed ADR-0002?
//
// Registered in manifest.json with "world": "MAIN" — same page context proven reachable in
// block 1A. Runs at document_idle: unlike player-probe.js this does not need to race UG's own
// bundle, and SDK injection only needs a DOM to append <script> to.
//
// NOT observe-only, by design and by the brief: this task's entire purpose is to create a real
// Spotify playback device and measure real seeks against it. The one thing it still must not do
// is anything ADR-0004 forbids — no AudioContext, no tabCapture, no audio graph. This probe
// never touches an audio API; playback audio is whatever the SDK's own <video>/media element
// produces, same as open.spotify.com would, and TabSpot never reads or processes it.
//
// AUTHENTICATION: this probe does nothing until window.__tabspotSpike.sdk.setToken(token) is
// called by hand, at the Product Owner's own DevTools console, with a token they obtained
// themselves (Product Owner decision, DEVLOG.md "block 1C-revised" brief). No token, client id,
// or client secret is hard-coded anywhere in this file or committed to the repo. The token is
// held in a closure variable, never assigned onto the exposed window.__tabspotSpike.sdk object —
// see the reviewer's N1: a value that is merely "never logged" is still one console keystroke
// from being printed if it also sits on an inspectable object, so it does not sit on one. The
// token needs scopes streaming, user-read-email, user-read-private (SDK requirements), plus
// user-modify-playback-state and user-read-playback-state (device transfer, playback start).
// Spotify Premium is required for the SDK to produce audio at all.
//
// GESTURE: playback is started by a real click on a button this probe injects into the page
// (showStartButton() + the click handler it wires up), never by a console call. DevTools console
// input does not grant the page user activation — ADR-0004's whole premise is "the user already
// clicks in the UG page to start playing", so this probe must exercise that honestly rather than
// fake it with a scripted trigger. The pause/resume/restart cycles in runStartCycleTest() stay
// deliberately gesture-free after that one click — that absence is exactly what dimension 5
// measures, not an oversight to fix the same way.
//
// Shares window.__tabspotSpike with player-probe.js (block 1B) — merges in under a `sdk` key
// rather than overwriting the namespace object, since load order between the two files is not
// guaranteed (this file also runs "world": "MAIN" but at document_idle, after player-probe.js's
// document_start).

(function () {
  "use strict";
  const PREFIX = "[TabSpot-spike]";
  const TAG = "1C-sdk-probe";
  const log = (...args) => console.log(`${PREFIX} tag=${TAG}`, ...args);
  const warn = (...args) => console.warn(`${PREFIX} tag=${TAG}`, ...args);
  const err = (...args) => console.error(`${PREFIX} tag=${TAG}`, ...args);

  const SDK_URL = "https://sdk.scdn.co/spotify-player.js";
  const WEB_API_BASE = "https://api.spotify.com/v1";

  // Named, stable failure reasons — used both as the sample's own .reason string and as the
  // bucketing key in summarizeSeekSamples()'s failureReasons breakdown, so the SUMMARY can show
  // WHICH failure mode fired instead of collapsing every non-ok sample into one "failed" count.
  const REASON_TIMEOUT = "timeout waiting for a player_state_changed event matching the seek target";
  const REASON_DEVICE_LOST = "device lost playback mid-seek (player_state_changed fired null — likely Spotify Connect routed to another device)";
  const REASON_TIMESTAMP_MISSING = "getCurrentState()/player_state_changed did not return a numeric .timestamp — cannot apply the SDK-clock correction (B6); accuracy cannot be measured for this sample. NOT evidence the seek failed.";

  // Never exposed on window.__tabspotSpike.sdk — see the AUTHENTICATION note above (N1).
  let token = null;
  // R4: checked once, on the first non-null player_state_changed — see that listener below.
  let epochCheckedOnce = false;

  const state = {
    sdkReady: false,
    player: null,
    deviceId: null,
    activeDeviceConfirmed: false,
    startButton: null, // the injected DOM button, while a start is pending
    lastKnownState: null, // most recent non-null player_state_changed payload, for effectiveness checks
    stateHistory: [], // { t: performance.now(), state } — bounded, see pushStateHistory(). state may be null (device loss, B3)
    seekSamples: [], // pushed only by runSeekMeasurement()/runStartCycleTest() callers, never by measureOneSeek() itself (N5)
    cycleLog: [], // one entry per pause/resume/restart cycle in runStartCycleTest()
  };

  const MAX_STATE_HISTORY = 200;
  function pushStateHistory(playerState) {
    if (playerState === null) {
      // The SDK fires player_state_changed(null) when this device loses playback — typically
      // Spotify Connect routing to another device, the exact trap FINDINGS-1C.md records losing
      // a session to. Recording it here (rather than only in whichever handler happens to be
      // listening) makes every code path see it, not just the one that was awake for it.
      warn(
        "player_state_changed fired with state=null — this device just lost playback (most " +
          "likely Spotify Connect routed to another device). Any measurement in flight right now " +
          "is invalid. Re-run activateDevice()/confirmActiveDevice() before trusting anything " +
          "further."
      );
      // N10: clear lastKnownState too, not just history — otherwise currentPositionMs() keeps
      // answering with a position from before the device lost playback, silently.
      state.lastKnownState = null;
      state.stateHistory.push({ t: performance.now(), state: null });
      if (state.stateHistory.length > MAX_STATE_HISTORY) state.stateHistory.shift();
      return;
    }
    state.lastKnownState = playerState;
    state.stateHistory.push({ t: performance.now(), state: playerState });
    if (state.stateHistory.length > MAX_STATE_HISTORY) state.stateHistory.shift();
  }

  function trackName(playerState) {
    return playerState && playerState.track_window && playerState.track_window.current_track
      ? playerState.track_window.current_track.name
      : "(unknown track)";
  }

  function trackId(playerState) {
    return playerState && playerState.track_window && playerState.track_window.current_track
      ? playerState.track_window.current_track.id
      : null;
  }

  // --- Step 1: inject the SDK script tag, and log the outcome explicitly ----------------------
  //
  // Block 1A found UG's CSP is `frame-ancestors 'self' www.911tabs.com;` with no `script-src` —
  // a finding, not an assumption to build silently on. Re-verify by observation here: a `load`
  // event means nothing blocked it; an `error` event means something did (CSP or otherwise), and
  // that is itself the answer to the first half of 1.6.
  function injectSdk() {
    if (document.querySelector(`script[src="${SDK_URL}"]`)) {
      log("injectSdk(): a <script> for the SDK URL is already present — not injecting twice.");
      return;
    }
    log(`injectSdk(): appending <script src="${SDK_URL}"> to the page...`);
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.addEventListener("load", () => {
      log(
        "injectSdk(): SDK script tag LOADED (no CSP block on this document). Waiting for " +
          "window.onSpotifyWebPlaybackSDKReady, which the SDK calls once it has finished its own " +
          "internal setup — that has not necessarily happened yet just because the <script> loaded."
      );
    });
    script.addEventListener("error", (event) => {
      err(
        "injectSdk(): SDK script tag FAILED to load — most likely blocked by the page's " +
          "Content-Security-Policy (script-src / script-src-elem), or a network failure. Check " +
          "the console for a 'Refused to load the script...' CSP violation message and the " +
          "Network tab for the request's actual status. This is itself the answer to the first " +
          "half of 1.6: report it, do not retry blindly.",
        event
      );
    });
    (document.head || document.documentElement).appendChild(script);
  }

  // The SDK looks for this exact global function name and calls it once, when ready.
  window.onSpotifyWebPlaybackSDKReady = () => {
    log(
      "window.onSpotifyWebPlaybackSDKReady fired — window.Spotify.Player is now constructible. " +
        "Call __tabspotSpike.sdk.setToken('<token>') to proceed (nothing happens before that)."
    );
    state.sdkReady = true;
    maybeCreatePlayer();
  };

  // --- Step 2: token setter — the ONLY entry point that starts anything -----------------------
  function setToken(t) {
    if (typeof t !== "string" || t.length < 20) {
      warn("setToken(): argument does not look like a real OAuth access token — ignoring. Pass the token string itself, not an object.");
      return;
    }
    token = t;
    log("setToken(): token stored in a closure variable — not on any exposed object, never logged, never persisted. Attempting player creation if the SDK is ready...");
    maybeCreatePlayer();
  }

  function hasToken() {
    return Boolean(token);
  }

  function maybeCreatePlayer() {
    if (!state.sdkReady || !token || state.player) return;
    log("maybeCreatePlayer(): creating Spotify.Player instance...");
    const player = new window.Spotify.Player({
      name: "TabSpot spike (1C-revised)",
      getOAuthToken: (cb) => {
        // Called by the SDK whenever it wants a (possibly refreshed) token. This probe does not
        // implement refresh — if the pasted token expires mid-run, call setToken() again with a
        // fresh one before the next measurement; do not expect this callback to fetch anything.
        cb(token);
      },
      volume: 1.0,
    });

    player.addListener("ready", ({ device_id }) => {
      state.deviceId = device_id;
      log(
        `player 'ready' event — device_id=${device_id}. This device now exists on your account ` +
          "but is NOT necessarily the active Connect device yet. Call " +
          "__tabspotSpike.sdk.activateDevice() before taking any measurement — FINDINGS-1C.md " +
          "records a session lost to Connect routing reporting a plausible playing state while " +
          "another device owned the audio."
      );
    });

    player.addListener("not_ready", ({ device_id }) => {
      warn(`player 'not_ready' event — device_id=${device_id} went offline. Measurements taken after this point are invalid until 'ready' fires again.`);
      state.activeDeviceConfirmed = false;
    });

    player.addListener("initialization_error", ({ message }) => err("initialization_error:", message));
    player.addListener("authentication_error", ({ message }) => err("authentication_error — token likely invalid, expired, or missing a required scope (streaming, user-read-email, user-read-private):", message));
    player.addListener("account_error", ({ message }) => err("account_error — Spotify Premium is required for SDK playback:", message));
    player.addListener("playback_error", ({ message }) => err("playback_error:", message));

    // B4: this is the general listener the README's "expect a player_state_changed line" step
    // refers to — it now actually logs, so "started fine, just not logged" and "204 accepted, no
    // audio ever began" (silence) read distinctly rather than looking identical.
    player.addListener("player_state_changed", (playerState) => {
      if (playerState === null) {
        pushStateHistory(null);
        return;
      }
      if (!epochCheckedOnce) {
        epochCheckedOnce = true;
        // R4: the whole B6 correction (waitForSeekEffect, advanceRatioBetween) assumes
        // playerState.timestamp shares Date.now()'s epoch. Assert it once, loudly either way,
        // instead of leaving that as an unverified premise the accuracy numbers silently rest on.
        if (typeof playerState.timestamp === "number") {
          const skewMs = Math.abs(playerState.timestamp - Date.now());
          if (skewMs > 5000) {
            err(
              `EPOCH CHECK FAILED: |playerState.timestamp - Date.now()| = ${skewMs}ms. ` +
                "playerState.timestamp does NOT appear to share Date.now()'s epoch/clock. Every " +
                "accuracy/effectiveness number this run reports (B6's correction) rests on that " +
                "assumption — treat accuracyErrorMs and advanceRatio as UNTRUSTWORTHY and report " +
                "this exactly rather than the seek numbers."
            );
          } else {
            log(`EPOCH CHECK: |playerState.timestamp - Date.now()| = ${skewMs}ms — within tolerance. B6's accuracy correction is on solid ground.`);
          }
        } else {
          err("EPOCH CHECK: playerState.timestamp is not a number on this SDK build — B6's correction cannot run; expect timestampMissing reasons in the SUMMARY, not silent inaccuracy.");
        }
      }
      log(
        `player_state_changed: paused=${playerState.paused} position=${playerState.position}ms ` +
          `track="${trackName(playerState)}" timestamp=${playerState.timestamp} ` +
          `visibilityState=${document.visibilityState}`
      );
      pushStateHistory(playerState);
    });

    state.player = player;
    player
      .connect()
      .then((success) => {
        log(`player.connect() resolved: success=${success}. This resolving does not by itself mean playback works — wait for the 'ready' event above.`);
      })
      .catch((e) => err("player.connect() rejected:", e));
  }

  // --- Step 3: make the SDK device the active Connect device (Web API) ------------------------
  //
  // PUT /me/player with device_ids — the sequencing the brief calls out explicitly. play:false
  // so activation does not itself start anything; playback is started separately, by a real
  // click (see showStartButton() below).
  async function activateDevice() {
    if (!token) return warn("activateDevice(): no token set — call setToken() first.");
    if (!state.deviceId) return warn("activateDevice(): no device_id yet — wait for the 'ready' event.");
    log(`activateDevice(): PUT ${WEB_API_BASE}/me/player device_ids=[${state.deviceId}]...`);
    const res = await fetch(`${WEB_API_BASE}/me/player`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ device_ids: [state.deviceId], play: false }),
    });
    if (res.status === 204 || res.status === 202) {
      log(`activateDevice(): Web API reported ${res.status} — device transfer accepted. Confirming with confirmActiveDevice()...`);
    } else {
      state.activeDeviceConfirmed = false;
      const body = await res.text().catch(() => "<unreadable body>");
      err(`activateDevice(): Web API returned ${res.status} — device NOT confirmed active. Body:`, body);
    }
    return confirmActiveDevice();
  }

  // Independent confirmation via GET, rather than trusting the PUT's status code alone — the
  // FINDINGS-1C.md session was lost to exactly this kind of unverified trust.
  async function confirmActiveDevice() {
    if (!token) return warn("confirmActiveDevice(): no token set.");
    const res = await fetch(`${WEB_API_BASE}/me/player/devices`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      err(`confirmActiveDevice(): GET /me/player/devices returned ${res.status} — cannot confirm.`);
      return false;
    }
    const body = await res.json();
    const mine = (body.devices || []).find((d) => d.id === state.deviceId);
    if (!mine) {
      err("confirmActiveDevice(): this probe's device_id is not even listed among /me/player/devices. Not active.");
      state.activeDeviceConfirmed = false;
      return false;
    }
    log(`confirmActiveDevice(): device listed, is_active=${mine.is_active}, name="${mine.name}", volume_percent=${mine.volume_percent}.`);
    state.activeDeviceConfirmed = Boolean(mine.is_active);
    if (!state.activeDeviceConfirmed) {
      err("confirmActiveDevice(): device exists but is_active=false — DO NOT take measurements yet. Call activateDevice() again, or start playback from Spotify Connect on another app pointed at this device.");
    }
    return state.activeDeviceConfirmed;
  }

  // --- Step 4: a REAL click starts playback — never a console call ----------------------------
  //
  // Fix for reviewer B5. DevTools console input executes with no relationship to the page's
  // user-activation state, so a fetch() issued directly from a typed command cannot honestly
  // stand in for "the user clicks in the UG page" — ADR-0004's own justification for this whole
  // model. showStartButton() injects a real, visible <button> into the page; only its click
  // handler — a trusted DOM event — issues the play request. The click's
  // navigator.userActivation state is logged so the run records what activation actually looked
  // like at the moment of the click, not merely assumed.
  function showStartButton(uris) {
    if (!state.activeDeviceConfirmed) {
      warn("showStartButton(): device not confirmed active — call activateDevice() first.");
      return;
    }
    if (!Array.isArray(uris) || uris.length === 0 || !uris.every((u) => typeof u === "string" && u.startsWith("spotify:track:"))) {
      warn("showStartButton(): pass an array of spotify:track:... URIs, e.g. ['spotify:track:...'].");
      return;
    }
    if (state.startButton) {
      state.startButton.remove();
      state.startButton = null;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "TabSpot spike: click to start Spotify playback";
    button.style.cssText =
      "position:fixed;top:12px;right:12px;z-index:2147483647;padding:14px 22px;font:600 15px/1.2 " +
      "-apple-system,system-ui,sans-serif;background:#1db954;color:#fff;border:none;border-radius:24px;" +
      "cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.35);";
    button.addEventListener("click", async () => {
      const activation = window.navigator.userActivation;
      log(
        "showStartButton(): button clicked — this is the one genuine human gesture the rest of " +
          `this run depends on. navigator.userActivation.isActive=${activation ? activation.isActive : "unsupported"}, ` +
          `hasBeenActive=${activation ? activation.hasBeenActive : "unsupported"}.`
      );
      // R3 (architect ruling, not optional): spend this gesture on the SDK's own documented
      // unlock mechanism, synchronously and before any await, so a subsequent negative
      // dimension-5 result is attributable to a real SDK-level start gate rather than to this
      // probe never having used the path the SDK documents for exactly this problem.
      if (typeof state.player.activateElement === "function") {
        try {
          await state.player.activateElement();
          log("showStartButton(): player.activateElement() resolved — media element unlocked via the SDK's documented mechanism.");
        } catch (e) {
          err("showStartButton(): player.activateElement() REJECTED — media element may NOT be unlocked. Report this exactly; a subsequent start failure would not be attributable to a genuine start gate:", e);
        }
      } else {
        err("showStartButton(): state.player.activateElement is not a function on this SDK build — cannot spend the gesture via the documented unlock path. Report this; any start failure below is UNATTRIBUTABLE, not evidence of a start gate.");
      }
      button.disabled = true;
      button.textContent = "Starting…";
      await doStartPlayback(uris);
      button.remove();
      if (state.startButton === button) state.startButton = null;
    });
    document.body.appendChild(button);
    state.startButton = button;
    log(
      "showStartButton(): a green button has been added to the top-right of the page — " +
        "'TabSpot spike: click to start Spotify playback'. CLICK IT (a real mouse/keyboard " +
        "click, not a console call) to start playback."
    );
  }

  async function doStartPlayback(uris) {
    log(`doStartPlayback(): PUT ${WEB_API_BASE}/me/player/play?device_id=${state.deviceId} uris=${JSON.stringify(uris)}...`);
    const res = await fetch(`${WEB_API_BASE}/me/player/play?device_id=${state.deviceId}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ uris }),
    });
    if (res.status === 204) {
      log("doStartPlayback(): Web API accepted the play request (204). Watch for the 'player_state_changed: paused=false ...' line above to confirm audio actually started — a 204 alone does not prove that, and this is exactly where a start-gate failure would show up as silence instead.");
    } else {
      const body = await res.text().catch(() => "<unreadable body>");
      err(`doStartPlayback(): Web API returned ${res.status} — playback NOT started. Body:`, body);
    }
  }

  function currentPositionMs() {
    return state.lastKnownState ? state.lastKnownState.position : null;
  }

  // Picks a seek target at least minDistanceMs away from currentPosMs. Fix for reviewer B8: a
  // target close to the current position makes the "seeked" vs. "still advancing" trajectories
  // in waitForSeekEffect() indistinguishable, so a perfectly good seek times out and is recorded
  // as a failure identical to a genuine one. Rejecting and redrawing removes that false-positive
  // class rather than papering over it with a special-cased reason string.
  function pickDistantTarget(durationMs, currentPosMs, minDistanceMs = 3000) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = Math.floor(durationMs * 0.1 + Math.random() * durationMs * 0.8);
      if (Math.abs(candidate - currentPosMs) >= minDistanceMs) return candidate;
    }
    // Fallback: a track shorter than ~2*minDistanceMs could exhaust 20 random attempts — jump to
    // whichever fixed end of the track's usable range is farther from the current position. N13:
    // this can still land closer than minDistanceMs on a very short track — log it so a
    // resulting timeout/ambiguity is attributable rather than silently reintroducing B8.
    const farEnd = currentPosMs < durationMs / 2 ? durationMs * 0.9 : durationMs * 0.1;
    const fallback = Math.floor(farEnd);
    if (Math.abs(fallback - currentPosMs) < minDistanceMs) {
      warn(`pickDistantTarget(): 20 random attempts and the fixed-end fallback (${fallback}ms) both landed within ${minDistanceMs}ms of the current position (${currentPosMs}ms) — track is too short for this run's distance requirement. The next seek's discriminator may be ambiguous; if it times out, this is why.`);
    }
    return fallback;
  }

  // Waits for a player_state_changed event whose position looks like the RESULT of the seek
  // (close to target, corrected for elapsed time since the call using the SDK's OWN timestamp —
  // see B6 below), rather than a coincidental crossing of a continuously-advancing old
  // trajectory. Resolves to:
  //   - null on timeout
  //   - { deviceLost: true } if a null state arrived first (B3)
  //   - { timestampMissing: true } if a state arrived with no numeric .timestamp (R1 — this is
  //     NOT a timeout and must not be read as one; it means the SDK build doesn't support the
  //     B6 correction, not that the seek failed)
  //   - { cancelled: true, reason } if cancel() was called from outside (R6)
  //   - { t, reported, timestamp, accuracyErrorMs, playerState } on a genuine match
  //
  // Returns { promise, cancel } rather than a bare promise (R6): if player.seek() itself
  // rejects, the caller calls cancel() so the listener and timer are torn down immediately
  // instead of leaking — 30 iterations of an unresolved rejection would otherwise accumulate 30
  // live listeners, each still evaluating trajectory arithmetic on every subsequent event.
  //
  // B2 fix: the caller MUST call this BEFORE issuing player.seek() — the Promise executor below
  // runs synchronously, so addListener happens before this function returns, closing the window
  // in which an early player_state_changed could be missed.
  //
  // B6 fix: playerState.position is a snapshot as of playerState.timestamp (ms since epoch, the
  // SDK's own clock), not as of whenever this handler happens to run. Every comparison below
  // corrects using that timestamp against callTimeMs/oldTimestampMs (also epoch ms, via
  // Date.now()) rather than performance.now() at delivery — otherwise state-delivery lag is
  // charged to the measurement instead of being excluded from it.
  function waitForSeekEffect(targetMs, oldPositionMs, oldTimestampMs, callTimeMs, { toleranceMs = 400, timeoutMs = 5000 } = {}) {
    let handler;
    let timer;
    let settled = false;
    let resolveFn;

    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      state.player.removeListener("player_state_changed", handler);
      resolveFn(result);
    }

    const promise = new Promise((resolve) => {
      resolveFn = resolve;
      timer = setTimeout(() => finish(null), timeoutMs);

      handler = (playerState) => {
        if (playerState === null) {
          finish({ deviceLost: true });
          return;
        }
        const reported = playerState.position;
        const ts = playerState.timestamp;
        if (typeof ts !== "number") {
          // R1: an absent .timestamp must not silently become NaN arithmetic that always fails
          // the discriminator below — that would make every seek time out and read as
          // "ok: 0, failed: 30", indistinguishable from the SDK never applying a seek at all.
          finish({ timestampMissing: true });
          return;
        }
        const expectedIfUnseeked = oldPositionMs + (ts - oldTimestampMs); // old trajectory, SDK-clock corrected
        const expectedIfSeeked = targetMs + (ts - callTimeMs); // new trajectory, SDK-clock corrected
        const looksSeeked =
          Math.abs(reported - expectedIfSeeked) <= toleranceMs &&
          Math.abs(reported - expectedIfUnseeked) > toleranceMs * 2;
        if (looksSeeked) {
          finish({
            t: performance.now(), // wall-clock delivery instant, used only for dimension 1 (latency to notice), never for position accuracy
            reported,
            timestamp: ts,
            accuracyErrorMs: Math.abs(reported - expectedIfSeeked),
            playerState,
          });
        }
        // else: keep listening — this event was an ordinary tick or not yet the seek's effect.
      };
      state.player.addListener("player_state_changed", handler);
    });

    return { promise, cancel: (reason) => finish({ cancelled: true, reason }) };
  }

  // Advance ratio between two SDK-timestamped snapshots — used for the effectiveness check
  // (dimension 3), also corrected via playerState.timestamp rather than our own poll timing
  // (B6): the gap between two setTimeout-spaced polls is not the same interval as the gap
  // between the two states' own timestamps. Returns null when dtMs<=0 — i.e. the two snapshots
  // are the same or stale (no new player_state_changed event landed between the polls), which is
  // a POLLING ARTEFACT, not evidence that playback failed to advance (R2). Callers must treat
  // null as "could not determine", never coerce it to false.
  function advanceRatioBetween(fromPositionMs, fromTimestampMs, toState) {
    if (!toState || typeof toState.timestamp !== "number") return null;
    const dtMs = toState.timestamp - fromTimestampMs;
    if (dtMs <= 0) return null;
    return (toState.position - fromPositionMs) / dtMs;
  }

  // One seek measurement covering dimensions 1-3 of the contract (latency, accuracy,
  // effectiveness). Dimension 4 (variance, N>=30) is the caller's job — see
  // runSeekMeasurement() below, which calls this in a loop and aggregates. Does NOT push onto
  // state.seekSamples itself (N5) — callers decide whether/where a sample belongs.
  async function measureOneSeek(targetMs) {
    if (!state.activeDeviceConfirmed) throw new Error("measureOneSeek(): device not confirmed active.");
    const before = await state.player.getCurrentState();
    if (!before || before.paused) throw new Error("measureOneSeek(): not currently playing — seek effectiveness cannot be measured against a paused player.");
    const oldPositionMs = before.position;
    const oldTimestampMs = before.timestamp;

    if (typeof oldTimestampMs !== "number") {
      // R1: same principle as the in-flight guard above — fail loudly and distinctly rather
      // than letting NaN arithmetic downstream masquerade as 30 real timeouts.
      return { targetMs, oldPositionMs, ok: false, reason: REASON_TIMESTAMP_MISSING };
    }

    const callTimeMs = Date.now();
    const callTimePerf = performance.now();
    // B2: listener attached (synchronously, inside the Promise executor) BEFORE seek() is called.
    const effectHandle = waitForSeekEffect(targetMs, oldPositionMs, oldTimestampMs, callTimeMs);
    let seekRejection = null;
    const seekResolvedPerfPromise = state.player.seek(targetMs).then(
      () => performance.now(),
      (e) => {
        // R6: cancel the still-pending effect wait immediately rather than letting Promise.all
        // reject and leaving the listener/timer orphaned on the player for the rest of the run.
        seekRejection = e;
        effectHandle.cancel("player.seek() rejected");
        return null;
      }
    );
    const [effect, promiseResolvedPerf] = await Promise.all([effectHandle.promise, seekResolvedPerfPromise]);

    if (seekRejection) {
      return { targetMs, oldPositionMs, ok: false, reason: `player.seek() rejected: ${String(seekRejection)}` };
    }
    if (effect === null) {
      return { targetMs, oldPositionMs, ok: false, reason: REASON_TIMEOUT };
    }
    if (effect.deviceLost) {
      return { targetMs, oldPositionMs, ok: false, reason: REASON_DEVICE_LOST };
    }
    if (effect.timestampMissing) {
      return { targetMs, oldPositionMs, ok: false, reason: REASON_TIMESTAMP_MISSING };
    }
    if (effect.cancelled) {
      // Only reachable if cancel() fires for a reason other than seekRejection (none currently
      // calls it that way) — kept as a named, distinct outcome rather than falling through.
      return { targetMs, oldPositionMs, ok: false, reason: `measurement cancelled: ${effect.reason}` };
    }

    const latencyMs = effect.t - callTimePerf; // dimension 1: call -> REAL state change, not promise resolution
    const promiseLatencyMs = promiseResolvedPerf - callTimePerf; // logged for comparison, not the contract metric
    const accuracyErrorMs = effect.accuracyErrorMs; // dimension 2, corrected against the SDK's own timestamp (B6)

    // Dimension 3: effectiveness. Sample position again ~1.5s later and confirm it advanced
    // close to 1:1 with wall clock from the seeked position — a seek that reports success and
    // then stalls must read as a failure, not a pass.
    await new Promise((r) => setTimeout(r, 1500));
    const after = await state.player.getCurrentState();
    let effective = null; // S1: tri-state, per advanceRatioBetween()'s own contract — null must never be coerced to false
    let advanceRatio = null;
    if (after && !after.paused) {
      advanceRatio = advanceRatioBetween(effect.reported, effect.timestamp, after);
      if (advanceRatio !== null) {
        effective = advanceRatio > 0.5 && advanceRatio < 1.5; // generous band; report the raw ratio regardless
      }
    }

    return {
      targetMs,
      oldPositionMs,
      ok: true,
      latencyMs,
      promiseLatencyMs,
      reportedAtEffectMs: effect.reported,
      accuracyErrorMs,
      effective,
      advanceRatio,
      visibilityState: document.visibilityState, // N3 — a run where the tab was backgrounded mid-way must not read like one where it wasn't
    };
  }

  function percentile(sortedArr, p) {
    if (sortedArr.length === 0) return null;
    const idx = Math.min(sortedArr.length - 1, Math.floor((p / 100) * sortedArr.length));
    return sortedArr[idx];
  }

  function summarizeSeekSamples(samples) {
    const ok = samples.filter((s) => s.ok);
    const failedSamples = samples.filter((s) => !s.ok);
    const failed = failedSamples.length;
    const latencies = ok.map((s) => s.latencyMs).sort((a, b) => a - b);
    const accuracies = ok.map((s) => s.accuracyErrorMs).sort((a, b) => a - b);
    // S1: effective is tri-state (true/false/null) — null (advanceRatioBetween() could not
    // determine, no new state event landed) must not be coerced into "ineffective", or a run
    // against an SDK with no periodic tick reports ineffective:30 and reads as a precision
    // failure that never happened.
    const ineffective = ok.filter((s) => s.effective === false).length;
    const effectivenessIndeterminate = ok.filter((s) => s.effective === null).length;
    // R1/R2 through-line: never collapse every failure into one undifferentiated count — a
    // timeout, a lost device, and a missing SDK field are different findings and must read
    // differently in the SUMMARY, not just in the raw samples.
    const failureReasons = {};
    for (const s of failedSamples) {
      const key = s.reason || "(no reason recorded)";
      failureReasons[key] = (failureReasons[key] || 0) + 1;
    }
    return {
      n: samples.length,
      ok: ok.length,
      failed,
      failureReasons,
      ineffective,
      effectivenessIndeterminate,
      // N2/N12: p99's index (floor(0.99*n)) is the last index for any n<=100, i.e.
      // mathematically identical to max — reported anyway for shape consistency, flagged here so
      // it isn't mistaken for an independent data point.
      p99EqualsMaxByConstruction: samples.length <= 100,
      latencyMs: {
        min: latencies[0] ?? null,
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        p99: percentile(latencies, 99),
        max: latencies[latencies.length - 1] ?? null,
      },
      accuracyErrorMs: {
        min: accuracies[0] ?? null,
        p50: percentile(accuracies, 50),
        p95: percentile(accuracies, 95),
        p99: percentile(accuracies, 99),
        max: accuracies[accuracies.length - 1] ?? null,
      },
    };
  }

  // B7: measures the SDK's own player_state_changed emission cadence during a few seconds of
  // undisturbed playback (no seeks issued), from state.stateHistory's arrival timestamps. Every
  // latency percentile runSeekMeasurement() reports afterward should be read against this
  // resolution floor, not against an unmeasured "~1s" assumption.
  async function measureBaselineCadence(sampleWindowMs = 4000) {
    const startT = performance.now();
    await new Promise((r) => setTimeout(r, sampleWindowMs));
    const events = state.stateHistory.filter((e) => e.t >= startT && e.state !== null);
    if (events.length < 2) {
      // N11: sparse events here are the GOOD case, not a bad sign — a seek is a discrete state
      // change and will emit one; the SDK has no reason to tick on a fixed clock while nothing is
      // happening. Say what it actually means, not "may itself mean events are too sparse".
      log(`measureBaselineCadence(): only ${events.length} player_state_changed event(s) arrived during ${sampleWindowMs}ms of undisturbed playback — no periodic tick observed, so latency resolution is bounded by event emission (which happens on real changes, e.g. a seek) rather than by a fixed cadence. Not a failure; cadence is simply unmeasured this run.`);
      return null;
    }
    const deltas = [];
    for (let i = 1; i < events.length; i++) deltas.push(events[i].t - events[i - 1].t);
    deltas.sort((a, b) => a - b);
    const cadence = {
      sampleWindowMs,
      eventCount: events.length,
      minMs: deltas[0],
      p50Ms: percentile(deltas, 50),
      maxMs: deltas[deltas.length - 1],
    };
    log("measureBaselineCadence():", cadence, "— read every latency percentile below against this resolution floor.");
    return cadence;
  }

  // Dimension 4: N>=30, tail intact. Picks pseudo-random targets spread across whatever the
  // current track's duration is (from getCurrentState().duration), avoiding the very start/end
  // (SDK behaviour at track boundaries is out of scope for this measurement), and always at
  // least 3s from the live current position (B8).
  async function runSeekMeasurement(n = 30, { gapMs = 800 } = {}) {
    if (n < 30) warn(`runSeekMeasurement(): n=${n} is below the contract's N>=30 — the reviewer will flag this; only use n<30 for a quick smoke check before the real run.`);
    const initial = await state.player.getCurrentState();
    if (!initial) throw new Error("runSeekMeasurement(): getCurrentState() returned null — is anything playing?");
    const durationMs = initial.duration;
    if (!durationMs) throw new Error("runSeekMeasurement(): current track reports no duration.");
    const initialTrackId = trackId(initial);

    log(`runSeekMeasurement(): measuring baseline player_state_changed cadence before starting seeks...`);
    const baselineCadenceMs = await measureBaselineCadence();

    log(`runSeekMeasurement(): starting n=${n} seeks across a ${durationMs}ms track, ${gapMs}ms apart...`);
    state.seekSamples = [];
    for (let i = 0; i < n; i++) {
      const current = await state.player.getCurrentState();
      if (!current) {
        err(`seek ${i + 1}/${n}: getCurrentState() returned null mid-run — device likely lost playback. Stopping early.`);
        break;
      }
      if (trackId(current) !== initialTrackId) {
        // N4: a target computed against the ORIGINAL duration is meaningless once the track has
        // changed — stop rather than silently keep measuring against the wrong track.
        err(`seek ${i + 1}/${n}: current track (id=${trackId(current)}) differs from the track this run started against (id=${initialTrackId}) — the track changed mid-run (ended, skipped, or manually changed). Stopping early; targets after this point would be computed against the wrong duration.`);
        break;
      }
      const targetMs = pickDistantTarget(durationMs, current.position);
      try {
        const sample = await measureOneSeek(targetMs);
        state.seekSamples.push(sample);
        log(`seek ${i + 1}/${n}: target=${targetMs}ms ->`, sample);
      } catch (e) {
        const sample = { targetMs, ok: false, reason: String(e) };
        state.seekSamples.push(sample);
        err(`seek ${i + 1}/${n}: threw:`, e);
      }
      await new Promise((r) => setTimeout(r, gapMs));
    }
    const summary = summarizeSeekSamples(state.seekSamples);
    summary.baselineCadenceMs = baselineCadenceMs;
    log("runSeekMeasurement(): SUMMARY (dimensions 1-4 of the contract):", summary);
    log("runSeekMeasurement(): raw samples retained at __tabspotSpike.sdk.state.seekSamples for inspection — the summary above is derived, not a replacement for the tail.");
    return summary;
  }

  // --- Measurement 5: repeated start cycles with NO further gesture after the first -----------
  //
  // This is the measurement the brief adds and calls load-bearing: if the SDK carries the same
  // start-time visibility+gesture gate that killed ADR-0002, this is where it will show up, and
  // this function's job is to make that failure mode read distinctly from an ordinary error.
  //
  // B1 fix: the restart cycles below now genuinely stop (pause, confirmed) and then genuinely
  // start again (seek to a new position while paused, resume, confirm playback is ADVANCING
  // across two later samples — not merely reporting paused:false once). `started` therefore
  // cannot be satisfied by playback having simply continued, because the cycle forced a real
  // pause first.
  async function runStartCycleTest({ pauseResumeCycles = 10, restartCycles = 5, gapMs = 1000 } = {}) {
    if (!state.activeDeviceConfirmed) throw new Error("runStartCycleTest(): device not confirmed active.");
    const initial = await state.player.getCurrentState();
    if (!initial) throw new Error("runStartCycleTest(): nothing playing — click the start button first (showStartButton()), exactly once, as the one human gesture this whole test relies on.");
    const durationMs = initial.duration;

    state.cycleLog = [];
    log(`runStartCycleTest(): ${pauseResumeCycles} pause/resume cycle(s), then ${restartCycles} genuine stop-then-restart-from-new-position cycle(s), zero further gestures...`);

    for (let i = 0; i < pauseResumeCycles; i++) {
      await state.player.pause();
      await new Promise((r) => setTimeout(r, gapMs));
      const paused = await state.player.getCurrentState();
      const pausedOk = Boolean(paused && paused.paused);
      await state.player.resume();
      await new Promise((r) => setTimeout(r, gapMs));
      const resumed = await state.player.getCurrentState();
      const started = pausedOk && Boolean(resumed && !resumed.paused);
      const entry = {
        kind: "pause-resume",
        i,
        pausedOk,
        resumedStarted: started,
        visibilityState: document.visibilityState,
      };
      state.cycleLog.push(entry);
      log(`pause/resume cycle ${i + 1}/${pauseResumeCycles}:`, entry);
      if (!started) {
        err(
          `runStartCycleTest(): resume ${i + 1} did NOT start playback with no further gesture (pausedOk=${pausedOk}). ` +
            "If this repeats, the SDK likely carries the same visibility+gesture start gate as " +
            "ADR-0002's mechanism — STOP and report this rather than continuing to the restart cycles."
        );
      }
    }

    for (let i = 0; i < restartCycles; i++) {
      // Genuinely stop first.
      await state.player.pause();
      await new Promise((r) => setTimeout(r, gapMs));
      const paused = await state.player.getCurrentState();
      const pausedOk = Boolean(paused && paused.paused);
      if (!pausedOk) {
        err(`runStartCycleTest(): restart ${i + 1} — pause did not report paused=true; cannot test a genuine restart from this state.`);
      }

      // Then genuinely start again, from a new position, with no gesture.
      const referencePos = paused ? paused.position : durationMs / 2;
      const targetMs = pickDistantTarget(durationMs, referencePos);
      await state.player.seek(targetMs);
      await new Promise((r) => setTimeout(r, gapMs));
      // R5: sample HERE, between the seek and the resume, so a seek-while-paused no-op reads
      // distinctly from a resume that fails to start — otherwise both collapse into the same
      // started:false with no way to tell which stage actually failed.
      const afterSeekWhilePaused = await state.player.getCurrentState();
      await state.player.resume();
      await new Promise((r) => setTimeout(r, gapMs));
      const afterResume = await state.player.getCurrentState();

      // R2: confirm playback is genuinely ADVANCING — but comparing two getCurrentState()
      // snapshots is only meaningful if a new player_state_changed actually landed between them.
      // advanceRatioBetween() returns null when dtMs<=0 (same/stale snapshot, no new event) —
      // that is a POLLING ARTEFACT, not evidence of a start-gate failure, since "position moved
      // forward one second" is not itself a state change the SDK is obliged to emit an event for.
      // Retry the follow-up sample once before recording "indeterminate" rather than silently
      // reading a polling gap as "did not start" and telling the Product Owner ADR-0004 is dead.
      let advancing = null; // null = could not be determined
      let afterFollowUp = null;
      if (afterResume && !afterResume.paused && typeof afterResume.timestamp === "number") {
        for (let attempt = 0; attempt < 2 && advancing === null; attempt++) {
          await new Promise((r) => setTimeout(r, gapMs));
          afterFollowUp = await state.player.getCurrentState();
          if (!afterFollowUp || afterFollowUp.paused || typeof afterFollowUp.timestamp !== "number") {
            advancing = false; // genuinely stopped/paused again, or lost its timestamp — a real non-advance
            break;
          }
          const ratio = advanceRatioBetween(afterResume.position, afterResume.timestamp, afterFollowUp);
          if (ratio !== null) {
            advancing = ratio > 0.1 && ratio < 3; // S2: ceiling excludes a delayed/late-arriving seek event misread as "advancing"
          }
          // ratio === null: same/stale snapshot, no new state event yet — loop retries once more
        }
      } else {
        advancing = false; // resume() didn't even report an unpaused state — a genuine non-start
      }

      const indeterminate = advancing === null;
      const started = pausedOk && advancing === true;
      const entry = {
        kind: "restart-from-new-position",
        i,
        targetMs,
        pausedOk,
        positionAfterSeekWhilePausedMs: afterSeekWhilePaused ? afterSeekWhilePaused.position : null, // R5
        afterResumePositionMs: afterResume ? afterResume.position : null,
        afterFollowUpPositionMs: afterFollowUp ? afterFollowUp.position : null,
        advancing,
        indeterminate,
        started,
        visibilityState: document.visibilityState,
      };
      state.cycleLog.push(entry);
      log(`restart-from-new-position cycle ${i + 1}/${restartCycles}:`, entry);
      if (indeterminate) {
        warn(`runStartCycleTest(): restart ${i + 1} — could not determine whether playback advanced (no new player_state_changed event observed across retries). This is NOT counted as a start-gate failure; if it repeats, extend gapMs and re-run.`);
      } else if (!started) {
        err(`runStartCycleTest(): restart ${i + 1} did NOT genuinely stop-and-restart with no further gesture (pausedOk=${pausedOk}, advancing=${advancing}).`);
      }
    }

    // R2: an indeterminate restart (advancing === null) is excluded from `failures` — it is a
    // polling artefact this run could not resolve, not evidence of a start gate. It is still
    // reported by name so it can't be silently dropped from the picture.
    const failures = state.cycleLog.filter((e) =>
      e.kind === "pause-resume" ? !e.resumedStarted : !e.indeterminate && !e.started
    );
    const indeterminateRestarts = state.cycleLog.filter((e) => e.kind === "restart-from-new-position" && e.indeterminate).length;
    const summary = {
      totalCycles: state.cycleLog.length,
      failures: failures.length,
      indeterminateRestarts,
      verdict:
        failures.length === 0
          ? indeterminateRestarts > 0
            ? `ALL determinable cycles genuinely stopped and restarted with no further gesture; ${indeterminateRestarts} restart cycle(s) were INDETERMINATE (no new state event observed), not failures — re-run or extend gapMs before treating this as a clean pass.`
            : "ALL cycles genuinely stopped and restarted with no further gesture — no evidence of a start gate on this mechanism."
          : `${failures.length} cycle(s) failed to stop-and-restart — POSSIBLE start gate, same failure mode as ADR-0002. Report this before running any further measurement.`,
    };
    log("runStartCycleTest(): SUMMARY:", summary, "full log at __tabspotSpike.sdk.state.cycleLog");
    return summary;
  }

  window.__tabspotSpike = window.__tabspotSpike || {};
  window.__tabspotSpike.sdk = {
    state,
    injectSdk,
    setToken,
    hasToken,
    activateDevice,
    confirmActiveDevice,
    showStartButton,
    runSeekMeasurement,
    runStartCycleTest,
    measureOneSeek,
    measureBaselineCadence,
    currentPositionMs,
  };

  injectSdk();
  log(
    "spotify-sdk-probe.js installed. Functions at window.__tabspotSpike.sdk — see spike/README.md " +
      "'Block 1C-revised' for the exact command sequence. Nothing plays or seeks until " +
      "setToken() and activateDevice() have been called, and the injected page button has been " +
      "genuinely clicked (showStartButton())."
  );
})();
