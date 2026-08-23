import { findXtzApi } from './find-xtz-api.ts';
import type { Logger } from './logger.ts';
import { getWasmModule, type WasmModule } from './xtz-hooks.ts';

/**
 * Block 3E — answers whether UG emits an initial per-part volume roster on load, which 3.4's un-mute
 * needs and decision 12 left open. `xtzApi` does not exist at `document_start`; this module polls until
 * `_xtzMainWasmModule` appears, hooks it, and records everything that fires — the disambiguator (see
 * `computeVerdict`) is what turns a silent result into a *named* answer instead of an ambiguous one.
 *
 * Round 2 (reviewer R1–R8 + M2/M3/N1, architect rulings 1–3): the four-case verdict from round 1 could
 * report a definitive answer in situations that had not earned one, in both directions — including a
 * false *positive* (R5) that would have let 3.4 restore from a mix that was never observed on load. See
 * `computeVerdict`'s doc comment for the closed, seven-case replacement and how each case is reached.
 *
 * Round 4 (reviewer R15 + the architect's poll question, same root): hooking used to be a one-shot
 * event — enumerate once at module discovery, hook whatever's there, stop. A member Emscripten attaches
 * to the module *after* that single enumeration was invisible in every field this recorder produces,
 * and could still drive the run-ending `no-emissions-negative` verdict while its own roster fired
 * unheard. **Hooking is now a period, not an event**: `startLoadRecorder` re-enumerates and hooks newly
 * appeared `on*` members on every poll, from module discovery until the load window closes or the poll
 * budget is exhausted — not just once at discovery. Each callback's own `hookedAtMs` is recorded.
 *
 * Round 5 (reviewer R16/R17/R18, architect ruling): three fixes.
 * - **R16** — a module found but with zero hookable `on*` members used to report `module-never-found`
 *   ("has not appeared"), a false statement contradicted by its own `moduleFoundAtMs`. The top guard is
 *   now two separate checks: no module at all is `module-never-found`; a module with nothing ever
 *   hooked is `race-lost`, worded accurately.
 * - **R18** — round 4's "late-hooked" check compared each callback's `hookedAtMs` against
 *   `windowStartMs` (when *we* installed), not against the load's own start. That made an ordinary
 *   Emscripten trickle — a channel attached a poll or two after `onScoreLoadingStarted` fired — read as
 *   an integrity failure, closing off `no-emissions-negative` in the common case. Coverage is now
 *   measured **per channel, from `onScoreLoadingStarted`'s own timestamp** (ruling 2's coverage
 *   baseline, applied one level down): a channel hooked at or before the load started is fully
 *   covered. `hook-integrity-lost` goes back to meaning what it says — `hookFailures` and
 *   `compromisedNames` only. A late-hooked channel no longer blocks the negative; it's reported
 *   *inside* the negative as a named gap (channel, ms), so the reader — not the recorder — judges
 *   whether it mattered.
 * - **N10/N11** — the recorder was perturbing its own timing measurement: an unbounded `hookResults`
 *   entry per poll, and a full module re-enumeration on every one of ~2000 polls during the load being
 *   measured. Empty poll results are no longer retained, and polling widens once the module is found
 *   (`POST_DISCOVERY_POLL_INTERVAL_MS`) — fast enough to still catch a late-attaching member within a
 *   poll or two, without sweeping the module thousands of times over a two-second window.
 *
 * Pure orchestration lives here so it can be driven under `vm.createContext` with a synthetic
 * `document`/clock — no `chrome.*`, no real timers, no import of `entrypoints/load-recorder.content.ts`
 * (which only wires this to the live page and a DEV guard).
 */

export interface RecordedCall {
  readonly name: string;
  readonly args: readonly unknown[];
  /** Milliseconds since the recorder's `scriptStartAtMs`, not since the hook installed. */
  readonly t: number;
}

/**
 * A poll/schedule seam, matching `Logger`'s reason for existing: real code uses `performance.now()` and
 * `setTimeout`; the self-test drives a fake clock so a race can be forced deterministically instead of
 * hoped for.
 */
export interface LoadRecorderClock {
  now(): number;
  schedule(fn: () => void, delayMs: number): void;
}

export const REAL_CLOCK: LoadRecorderClock = {
  now: () => performance.now(),
  schedule: (fn, delayMs) => {
    setTimeout(fn, delayMs);
  },
};

/** Fires as fast as the host will allow; `MAX_POLLS` is the only thing that stops a broken page. */
export const POLL_INTERVAL_MS = 1;
/**
 * Round 6, N14: this bound is spent mostly at `POST_DISCOVERY_POLL_INTERVAL_MS` once the module is
 * found (N11), so the real runaway ceiling — if `onScoreLoaded` never fires — is ~500s of foreground
 * wall-clock (hours in a throttled tab), not the pre-discovery `POLL_INTERVAL_MS` figure this comment
 * quoted before the widening (reviewer R8's original ~80s, now stale by ~6×).
 */
export const MAX_POLLS = 20_000;
/**
 * Round 5, N11: the module is re-enumerated every poll, so polling this fast is only worth it while
 * racing to discover the module and catch the load's own start. Once the module has been found, a
 * member appearing a poll or two late is still caught well within the load window, so polling widens
 * to stop the instrument sweeping ~2000 times over the two-second window it's trying to measure.
 */
export const POST_DISCOVERY_POLL_INTERVAL_MS = 25;

/** R5's ruling: how long after `onScoreLoaded` an emission still counts as load-time, not later activity. */
export const LOAD_WINDOW_GRACE_MS = 2000;

/**
 * Naming a bound this generous is deliberate: it only exists to keep, say, a timestamp-shaped argument
 * from being mistaken for a part index. Any plausible UG part count is far below it.
 */
const PART_INDEX_UPPER_BOUND = 256;

export interface HookFailure {
  readonly name: string;
  readonly message: string;
}

export interface HookAllResult {
  readonly hookedNames: readonly string[];
  /** Names whose own `on*` member existed but couldn't be hooked (R7) — e.g. a non-writable property. */
  readonly hookFailures: readonly HookFailure[];
  /**
   * Names currently no longer holding *our* wrapper (R6) — UG (or Emscripten) reassigned the property
   * after we hooked it, so calls through it since are invisible to this recorder. Checked by identity,
   * not by re-reading behaviour, so it can never itself be fooled by a lookalike replacement.
   */
  readonly checkIntegrity: () => readonly string[];
  readonly unsubscribeAll: () => void;
}

/**
 * Hooks every own, function-valued `on*` member of `module` — enumerate, don't assume: group 1's member
 * list was already proved incomplete, so the roster this block is hunting may arrive through a callback
 * nobody has named yet. Matches `hookWasmCallback`'s discipline (`xtz-hooks.ts`) exactly: forwards to
 * the original after `onCall`, isolates a throwing `onCall` so UG's own callback still runs, and
 * restores by identity. A member that is absent, or present but not a function, is **skipped, never
 * hooked** — so `module` never gains a property it did not already define, and `unsubscribeAll` can
 * never overwrite a real value with `undefined` (the exact blocker 3.5 and the 3C probe each shipped
 * and had to fix).
 *
 * `Object.getOwnPropertyNames` (M3), not `Object.keys` — a non-enumerable own callback (e.g. one
 * registered via `defineProperty`) would otherwise be silently invisible, and its silence would then
 * feed a false negative. Each candidate's descriptor is read first (M2): a getter/setter-defined `on*`
 * member is skipped entirely rather than read through `module[name]`, because reading it would invoke
 * UG's own getter — a mutation this recorder must never cause. Only a plain data property is hooked,
 * and the assignment that installs the wrapper is itself guarded (R7): a non-writable data property
 * throws in strict-mode ESM, and one bad member must not abort every other hook, still less
 * `startLoadRecorder` as a whole.
 *
 * `alreadyAttempted` (round 4) is a single enumeration pass's skip list, not a re-entrant hook: names
 * in it — already hooked, or already failed to hook — are left untouched. `startLoadRecorder` calls
 * this on every poll with the cumulative set of names it has already tried, so a member that appears on
 * the module only after an earlier pass is hooked the first poll after it appears, instead of only at
 * the single moment of first discovery.
 */
export function hookAllOnCallbacks(
  module: WasmModule,
  onCall: (name: string, args: readonly unknown[]) => void,
  logger: Logger,
  alreadyAttempted: ReadonlySet<string> = new Set(),
): HookAllResult {
  const hookedNames: string[] = [];
  const hookFailures: HookFailure[] = [];
  const restores: Array<() => void> = [];
  const wrappedByName = new Map<string, (...args: unknown[]) => unknown>();

  for (const name of Object.getOwnPropertyNames(module)) {
    if (!name.startsWith('on') || alreadyAttempted.has(name)) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(module, name);
    if (descriptor === undefined || !('value' in descriptor)) {
      // Accessor-defined (getter/setter) — reading it would invoke UG's own code. Never touched.
      continue;
    }
    const original = descriptor.value;
    if (typeof original !== 'function') {
      continue;
    }
    const originalFn = original as (...args: unknown[]) => unknown;

    const wrapped = (...args: unknown[]): unknown => {
      try {
        onCall(name, args);
      } catch (error) {
        logger.warn(`load-recorder: hooked ${name} listener threw`, error);
      }
      return originalFn.apply(module, args);
    };

    try {
      module[name] = wrapped;
    } catch (error) {
      hookFailures.push({
        name,
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    hookedNames.push(name);
    wrappedByName.set(name, wrapped);
    restores.push(() => {
      if (module[name] === wrapped) {
        module[name] = originalFn;
      }
    });
  }

  return {
    hookedNames,
    hookFailures,
    checkIntegrity: () =>
      hookedNames.filter((name) => module[name] !== wrappedByName.get(name)),
    unsubscribeAll: () => {
      for (const restore of restores) {
        restore();
      }
    },
  };
}

export interface RecorderMeta {
  readonly pollsAttempted: number;
  readonly maxPolls: number;
  /** Elapsed ms since `scriptStartAtMs`, or `undefined` if the module never appeared. */
  readonly moduleFoundAtMs: number | undefined;
  /**
   * Elapsed ms of the *earliest* successful hook — `min(hookedAtMs[name])` over every hooked name, or
   * `undefined` if nothing has ever been hooked. Continuous hooking (round 4) means this is no longer
   * "the" install time for every callback, only the first one; see `hookedAtMs` for the rest.
   */
  readonly hookInstalledAtMs: number | undefined;
  readonly hookedNames: readonly string[];
  /**
   * Per-callback elapsed ms at which *that* callback was hooked (round 4). A member that appears on the
   * module only after an earlier poll is hooked on the first poll after it appears, not at
   * `hookInstalledAtMs` — emissions before its own `hookedAtMs` were, by definition, missed. Keyed by
   * every name in `hookedNames`.
   */
  readonly hookedAtMs: Readonly<Record<string, number>>;
  readonly hookFailures: readonly HookFailure[];
  /** Names whose wrapper was found replaced (R6) as of this snapshot. */
  readonly compromisedNames: readonly string[];
  /** Set only when polling gave up without ever finding a valid module — the module-never-found reason. */
  readonly giveUpReason: string | undefined;
}

/**
 * The closed, seven-case verdict set (architect ruling 1, round 2). Every one states what it licenses;
 * none is reached by falling through a default — see `computeVerdict`.
 */
export type LoadVerdictCase =
  | 'roster-observed'
  | 'partial-part-state'
  | 'post-load-activity-only'
  | 'no-emissions-negative'
  | 'race-lost'
  | 'module-never-found'
  | 'hook-integrity-lost';

export interface LoadVerdict {
  readonly case: LoadVerdictCase;
  readonly reason: string;
}

/** One call classified as carrying a plausible (part index, 0..1 volume) argument pair. */
export interface PartShapedEmission {
  readonly name: string;
  readonly t: number;
  readonly index: number;
  readonly value: number;
  readonly inWindow: boolean;
}

/** One call whose shape hints at part data but doesn't cleanly fit (a roster array, a mismatched pair). */
export interface AmbiguousEmission {
  readonly name: string;
  readonly t: number;
  readonly args: readonly unknown[];
  readonly inWindow: boolean;
}

function isSmallNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < PART_INDEX_UPPER_BOUND
  );
}

function isUnitFloat(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function isObjectish(value: unknown): boolean {
  return typeof value === 'object' && value !== null;
}

/**
 * Ruling 3: classify by argument shape, not callback name — the `/part/i` name filter (R2) missed
 * `onPlayInstrumentsChanged` entirely in the reviewer's C2. A part-shaped call has a small non-negative
 * integer first argument and a finite 0..1 float second argument. Anything that looks *close* — a
 * roster array/object as the first argument, or an index-shaped first argument paired with a
 * non-unit-float second — is `'ambiguous'`, never silently discarded nor silently counted (N1):
 * ambiguous evidence still blocks a definitive negative, it just can't license a positive either.
 */
function classifyShape(
  args: readonly unknown[],
): 'part-shaped' | 'ambiguous' | 'other' {
  const [first, second] = args;
  if (isSmallNonNegativeInteger(first) && isUnitFloat(second)) {
    return 'part-shaped';
  }
  if (Array.isArray(first) || isObjectish(first)) {
    return 'ambiguous';
  }
  if (isSmallNonNegativeInteger(first) && second !== undefined) {
    return 'ambiguous';
  }
  return 'other';
}

interface ShapeClassification {
  readonly partShaped: readonly PartShapedEmission[];
  readonly ambiguous: readonly AmbiguousEmission[];
}

function classifyLog(
  log: readonly RecordedCall[],
  windowStartMs: number | undefined,
  windowEndMs: number | undefined,
): ShapeClassification {
  const partShaped: PartShapedEmission[] = [];
  const ambiguous: AmbiguousEmission[] = [];

  for (const call of log) {
    const inWindow =
      (windowStartMs === undefined || call.t >= windowStartMs) &&
      (windowEndMs === undefined || call.t <= windowEndMs);
    const shape = classifyShape(call.args);
    if (shape === 'part-shaped') {
      const [index, value] = call.args;
      partShaped.push({
        name: call.name,
        t: call.t,
        index: index as number,
        value: value as number,
        inWindow,
      });
    } else if (shape === 'ambiguous') {
      ambiguous.push({ name: call.name, t: call.t, args: call.args, inWindow });
    }
  }

  return { partShaped, ambiguous };
}

function distinctIndices(emissions: readonly PartShapedEmission[]): number[] {
  return [...new Set(emissions.map((e) => e.index))];
}

/** Best (most-distinct-indices) name among in-window part-shaped emissions, or `undefined` if none. */
function bestInWindowName(
  emissions: readonly PartShapedEmission[],
): { readonly name: string; readonly indices: readonly number[] } | undefined {
  const byName = new Map<string, PartShapedEmission[]>();
  for (const e of emissions) {
    if (!e.inWindow) continue;
    const list = byName.get(e.name) ?? [];
    list.push(e);
    byName.set(e.name, list);
  }
  let best: { name: string; indices: number[] } | undefined;
  for (const [name, calls] of byName) {
    const indices = distinctIndices(calls);
    if (best === undefined || indices.length > best.indices.length) {
      best = { name, indices };
    }
  }
  return best;
}

/**
 * The disambiguator (block 3E brief, sharpened by round 2). Every path states which of the seven cases
 * obtains, and why — silence, or a positive, is never reported on its own.
 *
 * **Priority, and the reasoning behind it:**
 *
 * 1. `module-never-found` — the module itself never appeared; nothing else is knowable without one.
 *    Distinct from a module that appeared but never had anything hooked on it (round 5, R16) — that is
 *    a coverage failure, not an absent module, and is `race-lost` instead (see 3).
 * 2. `hook-integrity-lost` — checked before trusting *anything* else in the log. If UG (or Emscripten)
 *    replaced our wrapper on any hooked name after install (R6), every other conclusion this function
 *    could draw — positive or negative — rests on a log that may be missing calls that went through the
 *    replacement instead of us. Inconclusive, unconditionally, regardless of what else was observed.
 * 3. **Coverage of the load's start** is proven only by `onScoreLoadingStarted` actually firing in the
 *    log (ruling 2) — `onScoreLoaded` is the *last* event in the sequence, so catching it proves nothing
 *    about what fired before the hook. If the start was never proven, the verdict is `race-lost`, with
 *    a reason that names *why* — the marker doesn't exist on this module, nothing was hooked at all
 *    (`meta.hookedNames` is empty: "zero hooked callbacks can never be a negative result about
 *    anything"), or it was hooked but hasn't fired. Each of these three has its own next action (R14,
 *    round 4) — a module-shape problem, a discovery-vs-Emscripten race that continuous polling already
 *    covers, and "wait longer" respectively — never one prescription bolted onto all three.
 * 4. With the start proven, the **load window** is `[hookInstalledAtMs, onScoreLoaded.t + 2000ms]`
 *    (R5's ruling) if `onScoreLoaded` has fired, otherwise still open (`windowEndMs` undefined — the
 *    load may not be finished). Part-shaped and ambiguous evidence (ruling 3) are each classified
 *    in-window or out-of-window against that bound.
 * 5. **`roster-observed`** requires ≥2 distinct part indices in-window *and* a closed window (both
 *    markers seen) — an open window can't yet prove it's the *full* roster. Its licence text names the
 *    callback and asks a human to confirm it is per-part (R12): the shape classifier proves a candidate
 *    roster exists, never that the callback carrying it is semantically per-part — `roster-observed`
 *    from a real callback this module hooks (`onGeneralAudioStateChanged([0,0,0])` then `([1,0,0])`) is
 *    exactly the corner that ruling forecloses. **`partial-part-state`** covers everything short of
 *    that but still evidential in-window: exactly one distinct index (R1's case), ambiguous shapes
 *    (N1's case), or a closed-enough case where the window just hasn't closed yet — same licence
 *    caveat. **`post-load-activity-only`** is evidence that exists only *outside* a closed window —
 *    R5's fader-touch case — and never contributes to a positive. **`no-emissions-negative`** requires
 *    both markers seen, *nothing* part-shaped or ambiguous anywhere in-window, **and** no
 *    `meta.hookFailures` (R11) — a channel that exists but couldn't be hooked at all is a coverage gap
 *    this recorder cannot see past, so it still forces `hook-integrity-lost` unconditionally.
 * 6. **Round 5, R18 — a channel hooked *after* the load started is not a coverage gap that blocks the
 *    negative; it's a gap the negative reports.** Coverage is measured **per channel, from
 *    `onScoreLoadingStarted`'s own timestamp** (ruling 2's baseline, one level down from the module):
 *    a channel whose `hookedAtMs` is at or before that instant missed nothing the question is about,
 *    full stop, no matter how late it is relative to `windowStartMs` (when *this recorder* installed —
 *    an instant with no relationship to the load, and comparing against it was round 4's defect). A
 *    channel hooked strictly after the load started *may* have missed an early emission on that
 *    specific channel — this function cannot know whether it did — so `no-emissions-negative`'s reason
 *    names every such channel and its gap in milliseconds (a mandatory table) and states the gaps
 *    plainly without adjudicating them (ruling 3, applying R12's rule that a verdict never asserts
 *    semantics it cannot know): a 1-poll gap and a 500ms gap on an unnamed callback are different
 *    situations, and only a human reading the table can judge which.
 */
export function computeVerdict(
  log: readonly RecordedCall[],
  meta: RecorderMeta,
): LoadVerdict {
  if (meta.moduleFoundAtMs === undefined) {
    const budgetNote =
      meta.pollsAttempted < meta.maxPolls
        ? `${meta.pollsAttempted} of ${meta.maxPolls} polls attempted so far — still polling`
        : `budget exhausted after ${meta.pollsAttempted} of ${meta.maxPolls} polls`;
    return {
      case: 'module-never-found',
      reason:
        `_xtzMainWasmModule has not appeared (${budgetNote})` +
        (meta.giveUpReason === undefined
          ? ''
          : ` — last scan: ${meta.giveUpReason}`) +
        ". UG's bundle may not have run yet, this page may not be a tab page, or UG has changed how xtzApi is exposed.",
    };
  }

  // Evidence over the *whole* log, unfiltered by any window — used only to append a pointer into
  // `dump().partShapedEvidence` onto inconclusive verdicts (M12), never to license a positive: an
  // inconclusive verdict must not let the reader walk away without the evidence that would change
  // their next move, even though the verdict itself can't settle what the evidence means.
  const fullPartShaped = classifyLog(log, undefined, undefined).partShaped;
  const evidencePointer = (): string => {
    if (fullPartShaped.length === 0) {
      return '';
    }
    const names = [...new Set(fullPartShaped.map((e) => e.name))].join(', ');
    return (
      ` ${fullPartShaped.length} part-shaped emission(s) from ${names} are in ` +
      'dump().partShapedEvidence; read them before concluding.'
    );
  };

  // Round 5, R16: the module *was* found — `meta.moduleFoundAtMs` is a fact this branch itself knows —
  // so this can never claim it "has not appeared". A module with nothing ever hooked on it is a coverage
  // failure, worded as such, not the absent-module case above.
  if (meta.hookInstalledAtMs === undefined) {
    return {
      case: 'race-lost',
      reason:
        "Coverage of the load's start is not proven: no callbacks were hooked at all despite " +
        `continuous polling through the load window (${meta.pollsAttempted} poll(s)) — the module was ` +
        'found, but it has no hookable own on* member at all on this shape (or every candidate failed ' +
        `to hook). Inconclusive.${evidencePointer()}`,
    };
  }

  if (meta.compromisedNames.length > 0) {
    return {
      case: 'hook-integrity-lost',
      reason:
        `${meta.compromisedNames.join(', ')} no longer hold(s) our wrapper — UG or Emscripten reassigned ` +
        'the property after we hooked it, so any calls made through it since are invisible to this ' +
        `recorder. The rest of the log cannot be trusted as complete. Inconclusive.${evidencePointer()}`,
    };
  }

  const windowStartMs = meta.hookInstalledAtMs;
  const startedCall = log.find((c) => c.name === 'onScoreLoadingStarted');
  const loadedCall = log.find((c) => c.name === 'onScoreLoaded');
  const hookedStarted = meta.hookedNames.includes('onScoreLoadingStarted');
  const hookedLoaded = meta.hookedNames.includes('onScoreLoaded');

  if (startedCall === undefined) {
    // R14 (round 4): these three causes need three different next actions — a blanket "needs an
    // earlier hook" bolted onto all of them is wrong for at least two, and with continuous hooking
    // "earlier" barely means anything any more (this recorder already re-hooks on every poll).
    if (meta.hookedNames.length === 0) {
      return {
        case: 'race-lost',
        reason:
          "Coverage of the load's start is not proven: no callbacks were hooked at all despite " +
          `continuous polling through the load window (${meta.pollsAttempted} poll(s)) — module ` +
          'discovery may have found the module only after Emscripten had already finished assigning ' +
          '(and possibly invoking) its callbacks. Inconclusive: this recorder already re-enumerates and ' +
          'hooks on every poll, so reloading and retrying the same way is unlikely to change the ' +
          `outcome — a different hooking mechanism may be needed.${evidencePointer()}`,
      };
    }
    if (!hookedStarted) {
      return {
        case: 'race-lost',
        reason:
          "Coverage of the load's start is not proven: _xtzMainWasmModule has no own " +
          "onScoreLoadingStarted member at all — this instrument cannot prove it observed the load's " +
          'start on this module shape. Inconclusive: this is a module-shape problem, not a timing one — ' +
          'no amount of hooking earlier or later helps if the member was never there to ' +
          `hook.${evidencePointer()}`,
      };
    }
    return {
      case: 'race-lost',
      reason:
        "Coverage of the load's start is not proven: onScoreLoadingStarted was hooked at " +
        `t=${(meta.hookedAtMs.onScoreLoadingStarted ?? windowStartMs).toFixed(1)}ms but never fired in ` +
        `the log (after ${meta.pollsAttempted} poll(s)). Inconclusive: either the load has not reached ` +
        "this point yet — a larger poll budget may help — or this page's load sequence never calls it, " +
        `which no amount of waiting will change.${evidencePointer()}`,
    };
  }

  const windowEndMs =
    loadedCall === undefined ? undefined : loadedCall.t + LOAD_WINDOW_GRACE_MS;
  const { partShaped, ambiguous } = classifyLog(
    log,
    windowStartMs,
    windowEndMs,
  );
  const inWindowPart = partShaped.filter((e) => e.inWindow);
  const outOfWindowPart = partShaped.filter((e) => !e.inWindow);
  const inWindowAmbiguous = ambiguous.filter((e) => e.inWindow);
  const best = bestInWindowName(inWindowPart);
  const windowNote = `windowStartMs=${windowStartMs.toFixed(1)}, windowEndMs=${
    windowEndMs === undefined
      ? 'open (onScoreLoaded not yet seen)'
      : windowEndMs.toFixed(1)
  }`;

  if (best !== undefined && best.indices.length >= 2) {
    if (windowEndMs !== undefined) {
      return {
        case: 'roster-observed',
        reason:
          `${best.name} fired for ${best.indices.length} distinct part indices ` +
          `(${best.indices.join(', ')}) inside the load window (${windowNote}) — coverage of both the ` +
          `start and end of the load is proven. This recorder classifies by argument shape alone and ` +
          `cannot know whether ${best.name} is actually per-part: a candidate roster was observed on ` +
          `${best.name}; confirm that callback is per-part (against dump().partShapedEvidence) before ` +
          '3.4 builds on it.',
      };
    }
    return {
      case: 'partial-part-state',
      reason:
        `${best.name} shows ${best.indices.length} distinct part indices since the load started ` +
        `(${windowNote}), but onScoreLoaded has not fired yet, so the window can't be closed — not ` +
        `provably the full roster, and this recorder cannot know whether ${best.name} is even a ` +
        'per-part callback in the first place. Confirm both before building on it.',
    };
  }

  if (inWindowPart.length > 0 || inWindowAmbiguous.length > 0) {
    const firstInWindowPart = inWindowPart[0];
    const evidenceNote =
      firstInWindowPart !== undefined
        ? `${best?.name ?? firstInWindowPart.name} carried part-shaped args for index ` +
          `${distinctIndices(inWindowPart).join(', ')} in-window`
        : `${inWindowAmbiguous
            .map(
              (e) =>
                `${e.name}(${e.args.map((a) => JSON.stringify(a)).join(', ')})@${e.t.toFixed(1)}ms`,
            )
            .slice(0, 5)
            .join(
              '; ',
            )} carried roster-shaped args (array/object, or an unmatched index+value pair) in-window`;
    const outOfWindowNote =
      outOfWindowPart.length > 0
        ? ` ${outOfWindowPart.length} further part-shaped emission(s) fell outside the window — see ` +
          'dump().partShapedEvidence.'
        : '';
    return {
      case: 'partial-part-state',
      reason:
        `${evidenceNote} (${windowNote}), but not enough distinct part indices to prove a full roster. ` +
        `Look here — neither a settled stop nor a settled go.${outOfWindowNote}`,
    };
  }

  if (outOfWindowPart.length > 0) {
    const names = [...new Set(outOfWindowPart.map((e) => e.name))].join(', ');
    const examples = outOfWindowPart
      .slice(0, 5)
      .map((e) => `${e.name}(${e.index}, ${e.value})@${e.t.toFixed(1)}ms`)
      .join(', ');
    return {
      case: 'post-load-activity-only',
      reason:
        `Part-shaped emissions from ${names} occurred only outside the load window (${windowNote}): ` +
        `${examples}. This says nothing about load-time behaviour — it is not evidence UG emits an ` +
        "initial roster, and not evidence it doesn't.",
    };
  }

  if (windowEndMs === undefined) {
    return {
      case: 'race-lost',
      reason:
        `onScoreLoadingStarted fired (${windowNote}) so the start is covered, but onScoreLoaded has not ` +
        (hookedLoaded
          ? 'fired yet — the load may still be in progress, so silence so far is not yet a definitive negative.'
          : 'has no own member on this module at all — the load window can never be closed by this ' +
            'marker, so silence can never become a definitive negative here.') +
        evidencePointer(),
    };
  }

  if (meta.hookFailures.length > 0) {
    const names = meta.hookFailures.map((f) => f.name).join(', ');
    return {
      case: 'hook-integrity-lost',
      reason:
        `${names} exist(s) on the module but could not be hooked (${meta.hookFailures
          .map((f) => `${f.name}: ${f.message}`)
          .join(
            '; ',
          )}) — a channel we were never listening to. Its silence is not evidence of ` +
        `anything: both onScoreLoadingStarted and onScoreLoaded fired (${windowNote}) and every hooked ` +
        'callback stayed silent, but a definitive negative requires having listened on every channel, ' +
        `not just the ones that hooked cleanly. Inconclusive.${evidencePointer()}`,
    };
  }

  // Round 5, R18: coverage is measured per channel, from the load's own start — `startedCall.t`, not
  // `windowStartMs` (when *this recorder* installed, an instant unrelated to the load; comparing
  // against it was round 4's defect and made an ordinary Emscripten trickle read as an integrity
  // failure). A channel hooked at or before the load started missed nothing the question is about. A
  // channel hooked strictly after it may have missed an early emission on that one channel — this
  // recorder cannot know whether it did, so the negative below carries the gap instead of being blocked
  // by it (ruling 3): named, in milliseconds, not adjudicated.
  const loadStartMs = startedCall.t;
  const lateHookedNames = meta.hookedNames.filter(
    (name) => (meta.hookedAtMs[name] ?? windowStartMs) > loadStartMs,
  );
  const gapTable =
    lateHookedNames.length === 0
      ? ''
      : ` Gap(s) — channel(s) hooked after the load started at t=${loadStartMs.toFixed(1)}ms, so an ` +
        'early emission on that channel cannot be ruled out: ' +
        lateHookedNames
          .map((name) => {
            const hookedAt = meta.hookedAtMs[name] ?? windowStartMs;
            return `${name} (hooked at t=${hookedAt.toFixed(1)}ms, +${(hookedAt - loadStartMs).toFixed(1)}ms)`;
          })
          .join(', ') +
        '.';

  // Round 6, R19: the old licence sentence was unconditional and printed "stop pursuing this route"
  // even when the gap table right after it says an emission on some channel cannot be ruled out — the
  // verdict adjudicating a gap it was ruled (R18/ruling 3) not to adjudicate. When every channel was
  // covered for the whole load the negative is definitive and says so; when a gap exists, the verdict
  // states it and stops there — the reader judges the table above, not this sentence.
  const licence =
    lateHookedNames.length === 0
      ? 'A definitive negative on every channel covered for the whole load; stop pursuing this route.'
      : 'A negative on every channel covered for the whole load — judge the gap(s) below before stopping.';

  return {
    case: 'no-emissions-negative',
    reason:
      `Both onScoreLoadingStarted and onScoreLoaded fired (${windowNote}), so the full initial load ` +
      'sequence was observed — and no callback carried a part-shaped (small integer index, 0..1 float ' +
      `value) or roster-shaped argument anywhere in the window. ${licence}${gapTable}`,
  };
}

export interface LoadRecorderReport extends RecorderMeta {
  /** Per hooked callback, ms from hook install to its first observed call — `undefined` if it never fired. */
  readonly firstEmissionMsSinceHook: Readonly<
    Record<string, number | undefined | null>
  >;
  readonly windowStartMs: number | undefined;
  readonly windowEndMs: number | undefined;
  readonly partShapedEvidence: readonly PartShapedEmission[];
  readonly ambiguousEvidence: readonly AmbiguousEmission[];
  readonly log: readonly RecordedCall[];
  readonly verdict: LoadVerdict;
}

export interface LoadRecorder {
  readonly dump: () => LoadRecorderReport;
  readonly verdict: () => LoadVerdict;
}

export interface StartLoadRecorderOptions {
  readonly document: Document;
  readonly clock: LoadRecorderClock;
  readonly logger: Logger;
  readonly pollIntervalMs?: number;
  /** N11: the poll interval used once the module has been found. Defaults to `POST_DISCOVERY_POLL_INTERVAL_MS`. */
  readonly postDiscoveryPollIntervalMs?: number;
  readonly maxPolls?: number;
}

/**
 * Polls `options.document` with `findXtzApi` from the moment this is called (`document_start`, in
 * production) until `_xtzMainWasmModule` appears, then keeps polling — re-enumerating and hooking any
 * newly appeared `on*` member on every pass — until the load window closes (`onScoreLoaded` + the grace
 * period) or the poll budget runs out. **Hooking is a period, not an event** (round 4, R15 and the
 * architect's poll question): a member Emscripten attaches to the module between one poll and the next
 * would be invisible forever under a hook-once design, and its own silence could still drive the
 * run-ending `no-emissions-negative` verdict. `poll()` never stops merely *because* it hooked something,
 * or because it hooked nothing — only the window closing or the budget running out ends it.
 *
 * **The race is the measurement** — this function does not try to win it beyond polling as fast as
 * `clock.schedule` allows and for as long as the window stays open; whether it wins, and for which
 * callback, is exactly what `verdict()`/`dump()` report, per callback's own `hookedAtMs`.
 */
export function startLoadRecorder(
  options: StartLoadRecorderOptions,
): LoadRecorder {
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const postDiscoveryPollIntervalMs =
    options.postDiscoveryPollIntervalMs ?? POST_DISCOVERY_POLL_INTERVAL_MS;
  const maxPolls = options.maxPolls ?? MAX_POLLS;
  const scriptStartAtMs = options.clock.now();

  const log: RecordedCall[] = [];
  let pollsAttempted = 0;
  let moduleFoundAtMs: number | undefined;
  let moduleRef: WasmModule | undefined;
  let hookInstalledAtMs: number | undefined;
  const hookedNames: string[] = [];
  const hookedAtMs: Record<string, number> = {};
  const hookFailures: HookFailure[] = [];
  const attemptedNames = new Set<string>();
  const hookResults: HookAllResult[] = [];
  let giveUpReason: string | undefined;

  function elapsed(): number {
    return options.clock.now() - scriptStartAtMs;
  }

  /** `onScoreLoaded` + the grace period, or `undefined` while the load may still be in progress. */
  function currentWindowEndMs(): number | undefined {
    const loadedCall = log.find((c) => c.name === 'onScoreLoaded');
    return loadedCall === undefined
      ? undefined
      : loadedCall.t + LOAD_WINDOW_GRACE_MS;
  }

  function maybeScheduleNextPoll(): void {
    if (pollsAttempted >= maxPolls) {
      return;
    }
    const windowEndMs = currentWindowEndMs();
    if (windowEndMs !== undefined && elapsed() > windowEndMs) {
      return;
    }
    // N11: fast while racing to find the module and catch the load's own start; wider afterwards, so
    // the instrument doesn't sweep the module thousands of times over the window it's trying to measure.
    const nextIntervalMs =
      moduleRef === undefined ? pollIntervalMs : postDiscoveryPollIntervalMs;
    options.clock.schedule(poll, nextIntervalMs);
  }

  function hookNewlyAppearedMembers(module: WasmModule): void {
    const hookResult = hookAllOnCallbacks(
      module,
      (name, args) => {
        log.push({ name, args, t: elapsed() });
      },
      options.logger,
      attemptedNames,
    );
    const hookedAtThisPoll = elapsed();
    for (const name of hookResult.hookedNames) {
      hookedNames.push(name);
      hookedAtMs[name] = hookedAtThisPoll;
      attemptedNames.add(name);
    }
    for (const failure of hookResult.hookFailures) {
      hookFailures.push(failure);
      attemptedNames.add(failure.name);
    }
    if (hookInstalledAtMs === undefined && hookResult.hookedNames.length > 0) {
      hookInstalledAtMs = hookedAtThisPoll;
    }
    // N10: an empty result (nothing hooked, nothing failed) has nothing for `checkIntegrity` to ever
    // report and would otherwise accumulate one throwaway entry per poll for the life of the recorder.
    if (
      hookResult.hookedNames.length > 0 ||
      hookResult.hookFailures.length > 0
    ) {
      hookResults.push(hookResult);
    }
  }

  function poll(): void {
    pollsAttempted += 1;

    if (moduleRef === undefined) {
      const found = findXtzApi(options.document);
      if (!found.ok) {
        giveUpReason = found.reason;
        maybeScheduleNextPoll();
        return;
      }

      const wasmResult = getWasmModule(found.xtzApi);
      if (!wasmResult.ok) {
        giveUpReason = wasmResult.reason;
        maybeScheduleNextPoll();
        return;
      }

      giveUpReason = undefined;
      moduleFoundAtMs = elapsed();
      moduleRef = wasmResult.module;
    }

    hookNewlyAppearedMembers(moduleRef);
    maybeScheduleNextPoll();
  }

  poll();

  function meta(): RecorderMeta {
    return {
      pollsAttempted,
      maxPolls,
      moduleFoundAtMs,
      hookInstalledAtMs,
      hookedNames: [...hookedNames],
      hookedAtMs: { ...hookedAtMs },
      hookFailures: [...hookFailures],
      compromisedNames: hookResults.flatMap((r) => r.checkIntegrity()),
      giveUpReason: hookInstalledAtMs === undefined ? giveUpReason : undefined,
    };
  }

  function report(): LoadRecorderReport {
    const currentMeta = meta();
    const firstEmissionMsSinceHook: Record<string, number | undefined | null> =
      {};
    for (const name of currentMeta.hookedNames) {
      const first = log.find((call) => call.name === name);
      const hookedAt = currentMeta.hookedAtMs[name];
      firstEmissionMsSinceHook[name] =
        first === undefined || hookedAt === undefined
          ? null // `undefined` vanishes under JSON.stringify (reviewer N2); `null` survives a paste.
          : first.t - hookedAt;
    }
    const windowEndMs = currentWindowEndMs();
    const { partShaped, ambiguous } = classifyLog(
      log,
      currentMeta.hookInstalledAtMs,
      windowEndMs,
    );
    return {
      ...currentMeta,
      firstEmissionMsSinceHook,
      windowStartMs: currentMeta.hookInstalledAtMs,
      windowEndMs,
      partShapedEvidence: partShaped,
      ambiguousEvidence: ambiguous,
      log: [...log],
      verdict: computeVerdict(log, currentMeta),
    };
  }

  return {
    dump: report,
    verdict: () => computeVerdict(log, meta()),
  };
}
