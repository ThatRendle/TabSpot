import type { Logger } from './logger.ts';
import type { Unsubscribe } from './types.ts';

/**
 * The per-part volume model block 3.4 mutes against — established live (block 3E, DEVLOG.md "LIVE RUN
 * 3E"; design.md decisions 12/13). Two UG sources feed one roster, and neither alone is sufficient:
 *
 * - **`onScoreLoaded`'s second argument** is a JSON string carrying every part's `num`/`partName`/
 *   `volume` at load time — the **baseline**. It fires once, and goes stale the moment a fader moves.
 * - **`onPartAudioStateChanged(partIndex, volume, ?, ?)`** reports a single part's volume changing,
 *   **only for the part that changed**, duplicated 3–5× per value (measured). It has no starting point
 *   of its own — a part it never mentions is simply whatever the baseline said.
 *
 * `PartRosterTracker` merges the two into one live map. It never mutes, calls, or writes to UG —
 * `specs/tab-track-linking/spec.md`'s "Capturing state that is broadcast only once" requires read-only.
 *
 * This module owns the roster's three discriminators, load-bearing for correct muting: **is a roster
 * present** (nothing to restore to until `onScoreLoaded` has been seen), **is a part known** (an update
 * for an index the baseline never named), **is a volume in range** (measured 0–1; UG's own scale).
 *
 * **Attribution (round 2, block 3F — architect ruling A2).** `getRoster()` is the restore *baseline*,
 * and TabSpot's own `setPartVolume` writes echo back through `onPartAudioStateChanged` exactly like a
 * genuine UG-originated change does — muting a live-measured, not merely assumed, engine behaviour.
 * Letting those echoes reach the baseline is what flattened the mix to silence (DEVLOG B1): a deferred
 * echo landing after a second `mute()` had already re-read the (now-zeroed) baseline. `expectOwnWrite`
 * registers a value this module is about to write itself; `applyUpdate` consumes a matching entry from
 * that per-part queue and updates the *live* view only — the baseline is written **exclusively** by
 * updates that do not match an outstanding expectation, i.e. by UG itself. Matching is by **value**, not
 * time: a queue entry lives until an incoming update consumes it, however long that takes, so a
 * deferred echo is attributed correctly no matter how many further writes preceded it — the timing
 * property the round-1 code silently depended on stops mattering.
 *
 * **Known failure mode, two paths (round 3, R23 — the second was undocumented).** UG's
 * `onPartAudioStateChanged` carries no writer identity (args 2–3 are unidentified and measured as `0`
 * throughout — do not model them), so nothing shorter of a live UG change is available to disambiguate
 * either path below. Unmeasured, and not defended against in either case.
 *
 * - **Queue collision.** If a genuine UG-originated change coincides, part and value, with a value
 *   this module itself just wrote and is still awaiting the echo for, the two are indistinguishable —
 *   the change is misattributed as an echo and the baseline keeps its prior value instead of adopting
 *   the coincidental new one.
 * - **Dedup collision.** While muted, `live` reads `0` for every muted part (this controller's own
 *   zeroing writes). A genuine UG-originated change to exactly `0` for a muted part needs no
 *   outstanding expectation at all to be swallowed: `applyUpdate`'s `live.get(partIndex) === volume`
 *   dedup returns `changed: false` before attribution is even consulted, so the edit never reaches the
 *   baseline. Consequence recorded in `design.md` decision 12: a part the user silences by hand to
 *   exactly `0` while muted is restored to its pre-mute volume at un-mute, not left silent. No
 *   discriminator exists to add here — `live` being `0` for a muted part is genuinely indistinguishable
 *   from a duplicate echo of this module's own mute write.
 */

/** One entry from `onScoreLoaded`'s roster JSON. Only the fields 3.4 actually uses are modelled. */
export interface PartRosterEntry {
  readonly num: number;
  readonly partName: string;
  readonly volume: number;
}

export type ParseRosterJsonResult =
  | { readonly ok: true; readonly parts: readonly PartRosterEntry[] }
  | { readonly ok: false; readonly reason: string };

const PART_INDEX_UPPER_BOUND = 256;

/** Exported so consumers of an untrusted `PartRosterBridge` (`create-ug-interop.ts`, B2) can validate a roster's entries themselves — a bridge crossing `window` is untrusted whatever wrote it, and TypeScript's `ReadonlyMap<number, number>` typing does not survive that boundary at runtime. */
export function isSmallNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < PART_INDEX_UPPER_BOUND
  );
}

export function isUnitVolume(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

/**
 * Parses `onScoreLoaded`'s roster JSON defensively, per the standing rule: fail loudly with a named
 * diagnostic, never silently, and never log the JSON itself (block 3F brief — "it is large; do not log
 * it wholesale"). A malformed entry fails the **whole** parse rather than being dropped: a baseline
 * this thin is what `setSynthMuted` restores every part from, and a roster silently missing one part is
 * worse than no roster at all — the caller can only refuse to mute in the latter case (`part-mute.ts`),
 * never in the former.
 */
export function parseRosterJson(json: string): ParseRosterJsonResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: `onScoreLoaded roster JSON failed to parse: ${message}`,
    };
  }

  if (typeof parsed !== 'object' || parsed === null) {
    return {
      ok: false,
      reason: `onScoreLoaded roster JSON is not an object (got ${typeof parsed})`,
    };
  }

  const rawParts = (parsed as Record<string, unknown>).parts;
  if (!Array.isArray(rawParts)) {
    return {
      ok: false,
      reason: `onScoreLoaded roster JSON has no "parts" array (got ${typeof rawParts})`,
    };
  }
  if (rawParts.length === 0) {
    return {
      ok: false,
      reason: 'onScoreLoaded roster JSON has an empty "parts" array',
    };
  }

  const parts: PartRosterEntry[] = [];
  for (const [index, raw] of rawParts.entries()) {
    if (typeof raw !== 'object' || raw === null) {
      return {
        ok: false,
        reason: `onScoreLoaded roster JSON parts[${index}] is not an object (got ${typeof raw})`,
      };
    }
    const entry = raw as Record<string, unknown>;
    if (!isSmallNonNegativeInteger(entry.num)) {
      return {
        ok: false,
        reason: `onScoreLoaded roster JSON parts[${index}].num is not a small non-negative integer (got ${JSON.stringify(entry.num)})`,
      };
    }
    if (typeof entry.partName !== 'string') {
      return {
        ok: false,
        reason: `onScoreLoaded roster JSON parts[${index}].partName is not a string (got ${typeof entry.partName})`,
      };
    }
    if (!isUnitVolume(entry.volume)) {
      return {
        ok: false,
        reason: `onScoreLoaded roster JSON parts[${index}].volume is not a finite 0-1 float (got ${JSON.stringify(entry.volume)})`,
      };
    }
    parts.push({
      num: entry.num,
      partName: entry.partName,
      volume: entry.volume,
    });
  }

  return { ok: true, parts };
}

export type ApplyRosterUpdateResult =
  | { readonly ok: true; readonly changed: boolean }
  | { readonly ok: false; readonly reason: string };

/** Bounds each part's pending-own-write queue — a defensive floor against unbounded growth if an expected echo never arrives (e.g. a UG bug), not a value normal operation ever approaches. */
const MAX_PENDING_OWN_WRITES_PER_PART = 16;

/**
 * The read-only handle `part-roster-capture.ts` publishes on `window.__tabspotPartRoster`
 * (`entrypoints/part-roster.content.ts`) so `create-ug-interop.ts`'s later, separate `attach()` can
 * consume the roster a `document_start` listener captured — decision 13's "different lifecycle from
 * `attach()`", bridged through the one thing both scripts share: the page's own `window`.
 *
 * `expectOwnWrite`/`onExternalChange` are the attribution mechanism this module's doc describes —
 * `part-mute.ts` calls `expectOwnWrite` before every `setPartVolume` it issues, and subscribes to
 * `onExternalChange` to know when it must re-mute a part a UG-originated change made audible again
 * (Product Owner ruling 2, round 2).
 *
 * `withdrawOwnWrite` (round 3, R24) undoes a registration whose write never actually happened — a
 * `setPartVolume` call that threw after `expectOwnWrite` had already queued its entry. Without it, the
 * queued entry outlives the fact it stands for: a later genuine UG change to that same value is
 * misattributed as this module's own (long-failed) echo and never reaches the baseline.
 */
export interface PartRosterBridge {
  /** The current restore baseline — written by UG-originated changes only, never by this module's own echoes. */
  getRoster(): ReadonlyMap<number, number> | undefined;
  /** Registers a value this module is about to write itself, so the matching echo updates the live view without touching the baseline. */
  expectOwnWrite(partIndex: number, volume: number): void;
  /** Cancels the most recently registered matching `expectOwnWrite` — call this from the `catch` when the write it preceded threw, never by reordering the pair around the write. */
  withdrawOwnWrite(partIndex: number, volume: number): void;
  /** Fires synchronously, from `applyUpdate`, for every change attributed to UG itself — never for this module's own echoes. */
  onExternalChange(
    listener: (partIndex: number, volume: number) => void,
  ): Unsubscribe;
}

/**
 * The live merge of `onScoreLoaded`'s baseline and `onPartAudioStateChanged`'s per-part updates —
 * decision 12's "neither alone is sufficient", made concrete. Holds nothing until a baseline has been
 * applied; `getRoster()` reflects `undefined` exactly then, so a caller can tell "no roster observed"
 * from "roster observed, all parts at a normal volume" without inventing a sentinel value.
 */
export interface PartRosterTracker extends PartRosterBridge {
  /** Replaces the tracked roster with `onScoreLoaded`'s parsed parts. Safe to call more than once. */
  applyBaseline(parts: readonly PartRosterEntry[]): void;
  /**
   * Applies one `onPartAudioStateChanged(partIndex, volume, …)` observation. Rejects an index the
   * baseline never named and a volume outside 0–1 — the two discriminators a stray or malformed
   * emission would otherwise corrupt the roster through. **Deduped**: repeating an already-current
   * value for a part returns `{ ok: true, changed: false }` rather than treating each of the measured
   * 3–5 duplicate emissions as a fresh change — regardless of whether that value is attributed to
   * TabSpot's own write or to UG.
   */
  applyUpdate(partIndex: number, volume: number): ApplyRosterUpdateResult;
}

export function createPartRosterTracker(): PartRosterTracker {
  /** The restore target — written by UG-originated updates and `applyBaseline` only. */
  let baseline: Map<number, number> | undefined;
  /** The engine's last-known reported value per part, own writes included — this is what collapses duplicate echoes (module doc). */
  let live: Map<number, number> | undefined;
  const pendingOwnWrites = new Map<number, number[]>();
  const externalChangeListeners = new Set<
    (partIndex: number, volume: number) => void
  >();

  return {
    applyBaseline(parts) {
      baseline = new Map(parts.map((part) => [part.num, part.volume]));
      live = new Map(baseline);
      pendingOwnWrites.clear();
    },
    expectOwnWrite(partIndex, volume) {
      const queue = pendingOwnWrites.get(partIndex) ?? [];
      queue.push(volume);
      if (queue.length > MAX_PENDING_OWN_WRITES_PER_PART) {
        queue.shift();
      }
      pendingOwnWrites.set(partIndex, queue);
    },
    withdrawOwnWrite(partIndex, volume) {
      // lastIndexOf, not indexOf: intent is to cancel the specific expectOwnWrite call that
      // immediately preceded the write which just threw. Inert in practice (round 4, N12,
      // mutation-confirmed) — the queue holds bare numbers, so removing the first match and
      // removing the last leave identical queues. Kept for the intent, not because it changes
      // behaviour.
      const queue = pendingOwnWrites.get(partIndex);
      if (queue === undefined) {
        return;
      }
      const index = queue.lastIndexOf(volume);
      if (index !== -1) {
        queue.splice(index, 1);
      }
    },
    onExternalChange(listener) {
      externalChangeListeners.add(listener);
      return () => externalChangeListeners.delete(listener);
    },
    applyUpdate(partIndex, volume) {
      if (baseline === undefined || live === undefined) {
        return {
          ok: false,
          reason:
            'no roster to update against — onScoreLoaded has not been observed for this page load',
        };
      }
      if (!baseline.has(partIndex)) {
        return {
          ok: false,
          reason: `part ${partIndex} is not in the observed roster (known: ${[...baseline.keys()].join(', ')})`,
        };
      }
      if (!isUnitVolume(volume)) {
        return {
          ok: false,
          reason: `volume ${JSON.stringify(volume)} for part ${partIndex} is not a finite 0-1 float`,
        };
      }

      // Consumed whenever a matching expectation is queued, whether or not it also changes `live` —
      // an expectation that matches the value already live must still be cleared, or it lingers to
      // misattribute an unrelated future echo of that same value (round 2, B1's cross-episode case).
      const queue = pendingOwnWrites.get(partIndex);
      const queueIndex = queue?.indexOf(volume) ?? -1;
      const isOwnWrite = queueIndex !== -1;
      if (isOwnWrite) {
        queue?.splice(queueIndex, 1);
      }

      if (live.get(partIndex) === volume) {
        return { ok: true, changed: false };
      }
      live.set(partIndex, volume);
      if (isOwnWrite) {
        return { ok: true, changed: true };
      }
      baseline.set(partIndex, volume);
      for (const listener of externalChangeListeners) {
        listener(partIndex, volume);
      }
      return { ok: true, changed: true };
    },
    getRoster() {
      return baseline === undefined ? undefined : new Map(baseline);
    },
  };
}

/**
 * B2 (block 3F round 2): `window.__tabspotPartRoster` crosses the page's own `window`, so it is
 * untrusted input whatever wrote it — `declare global`'s typing is compile-time only and does not
 * survive that boundary. Validated at the consumer (`create-ug-interop.ts`'s `resolvePartRosterSource`)
 * before anything calls a method on it; an object shape that fails this check is treated exactly like
 * a bridge that is entirely absent.
 */
export function isPartRosterBridge(value: unknown): value is PartRosterBridge {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<PartRosterBridge>;
  return (
    typeof candidate.getRoster === 'function' &&
    typeof candidate.expectOwnWrite === 'function' &&
    typeof candidate.withdrawOwnWrite === 'function' &&
    typeof candidate.onExternalChange === 'function'
  );
}

/**
 * **The full crossing enumeration for `window.__tabspotPartRoster` (block 3F, round 6 — R30/R31/R32).**
 * Every value that originates outside TabSpot is guarded or converted at the moment it crosses in,
 * whether it arrives as a property read, a call result, a returned function, or an argument the page
 * hands back into a callback TabSpot supplied:
 *
 *   A. the `window.__tabspotPartRoster` property read              — guarded (round 5, R28)
 *   B. member reads during `isPartRosterBridge`'s shape check       — guarded (round 5, R28)
 *   C. getRoster / expectOwnWrite / withdrawOwnWrite /
 *      onExternalChange calls                                      — guarded (round 4, R26)
 *   D. the `Unsubscribe` `onExternalChange` returns                 — guarded (round 5, R27)
 *   E. the roster object `getRoster` returns                       — **converted** (round 6, R30)
 *   F. the part/volume arguments `onExternalChange` passes to
 *      its listener                                                — **converted** (round 6, N19)
 *   G. `expectOwnWrite`/`withdrawOwnWrite` return values             — n/a, `void`, never read
 *   H. `xtzApi` member reads in `getXtzApiControls`                  — clean (`create-ug-interop.ts`;
 *      a throwing member getter is absorbed by `findXtzApi`'s scan, not attach-fatal)
 *   I. `controls.setPartVolume` calls                                — guarded (R24, `part-mute.ts`)
 *
 * E and F were the whole open list; there is no J. **Why E and F are conversions, not guards, and the
 * rest above are guards:** a guard catches a throw from the *call* and hands the untouched,
 * page-produced *result* downstream, still live — the crossing recurs the instant downstream code reads
 * one more member off that result (R30 was the fifth crossing found this way in two rounds). A
 * **conversion** consumes the foreign value exactly once, at the boundary, and produces a plain value
 * TabSpot owns outright — there is nothing left on the far side for a later reader to cross again.
 * `convertRoster` below is row E's conversion; row F's is inline in `guardPartRosterBridge`'s
 * `onExternalChange` wrapper.
 *
 * **Recorded limit (round 7, N24) — a page-supplied infinite iterator on row E hangs, not fails.** If
 * `getRoster()` returns an object whose iterator never terminates, `convertRoster`'s `for…of` spins
 * forever rather than degrading — no guard, timeout, or cap catches it. Accepted, not fixed: this
 * predates the converter — `part-mute.ts` iterated the foreign roster directly before round 6 with the
 * identical exposure, so row E's conversion did not introduce the hazard, only relocated it — and
 * non-termination is not something the catch-and-convert boundary ever claimed to close (it degrades
 * malformed *values*; an iterator that never yields a value to judge is a different failure entirely).
 * A page that wants to hang itself already has cheaper ways to do it.
 */

/**
 * Row E (R30, round 6). Converts `getRoster()`'s return — `unknown` the instant it crosses `window`
 * (B2), whatever `guardPartRosterBridge`'s call-guard let through — into a `Map<number, number>`
 * TabSpot owns outright, or `undefined`. The emptiness/shape check, the iteration, and the per-pair
 * validation (`isSmallNonNegativeInteger`/`isUnitVolume` — the roster's own discriminators, same as
 * `parseRosterJson`'s) all run inside **one `try`**: a non-iterable value, a throwing `Symbol.iterator`,
 * an iterator yielding garbage, or a `Map` with a hostile `size` getter (never read here — iteration
 * alone builds the result) all degrade to `undefined` with a diagnostic naming what was wrong, never a
 * throw reaching `setSynthMuted`'s caller. Downstream (`part-mute.ts`) then holds a `Map` it — via this
 * function — built itself; there is no reference to the page's object left to guard.
 */
export function convertRoster(
  value: unknown,
  logger: Logger,
): Map<number, number> | undefined {
  try {
    if (value === undefined) {
      return undefined;
    }
    const iteratorFn =
      value === null
        ? undefined
        : (value as { [Symbol.iterator]?: unknown })[Symbol.iterator];
    if (typeof iteratorFn !== 'function') {
      logger.warn(
        `getRoster() returned a value that is not iterable (got ${value === null ? 'null' : typeof value}); treating the roster as absent`,
      );
      return undefined;
    }
    const converted = new Map<number, number>();
    for (const entry of value as Iterable<unknown>) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        !isSmallNonNegativeInteger(entry[0]) ||
        !isUnitVolume(entry[1])
      ) {
        logger.warn(
          `getRoster() yielded an entry that is not a [part, volume] pair with a valid part index and a 0-1 volume (got ${JSON.stringify(entry)}); treating the roster as absent`,
        );
        return undefined;
      }
      converted.set(entry[0], entry[1]);
    }
    return converted;
  } catch (error) {
    logger.warn(
      'getRoster() returned a value that could not be converted to a roster; treating the roster as absent',
      error,
    );
    return undefined;
  }
}

/**
 * R26 (block 3F round 4): `isPartRosterBridge` validates the bridge's *shape*; it says nothing about
 * whether calling one of its members actually behaves. A bridge crossing `window` is untrusted
 * whatever wrote it (B2), and a hostile or merely buggy implementation can pass the shape check and
 * still throw on use — round 3's fix put such a call inside a `catch` and a throwing
 * `withdrawOwnWrite` aborted `mute()` mid-mix, silently.
 *
 * **R27/R28 (round 5): the unit of the boundary is every crossing, not every member.** Round 4 guarded
 * calls *into* the bridge but trusted what came *back* from `onExternalChange` — the `Unsubscribe` it
 * returns is the untrusted bridge's own code, and a throwing or non-function one made `dispose()`
 * throw and skip the unhook loop (`create-ug-interop.ts`). `guardUnsubscribe`, below, wraps that
 * returned value the same way a member call is wrapped: whatever it turns out to be, calling the
 * guarded version can never throw and never fail to be a function. The window property read and the
 * shape-validation member reads that happen *before* a bridge object even reaches this function are
 * guarded separately, at `create-ug-interop.ts`'s `resolveRawPartRosterSource` — the earliest points
 * those two crossings occur — using the same catch-log-safe-default shape as `guard` below.
 *
 * Hardened here, at the boundary `resolvePartRosterSource` (`create-ug-interop.ts`) resolves it at:
 * every member is wrapped so a throw is caught, reported through `logger.warn` with a diagnostic
 * naming which member threw, and the call returns the same safe default an absent bridge would have
 * produced (no roster; the write neither registered nor withdrawn; a no-op unsubscribe). Every caller
 * downstream of `resolvePartRosterSource` — `checkMuteCallbackAvailability`, `part-mute.ts` — then
 * calls the bridge plainly; there is nothing left to defend against, so no bridge-specific
 * `try`/`catch` belongs at those call sites.
 *
 * **N16 (round 5): rate-limited per member, once per episode.** A member that keeps throwing on every
 * call (e.g. `getRoster`, polled every presence tick) would otherwise warn forever — matching
 * `create-ug-interop.ts`'s own `muteCallbackNotified` pattern twelve lines from where it is used. Each
 * member's `notified` flag resets the moment that member returns normally, so a bridge that recovers
 * gets a fresh warning if it later starts throwing again.
 */
export function guardPartRosterBridge(
  bridge: PartRosterBridge,
  logger: Logger,
): PartRosterBridge {
  function guard<Args extends unknown[], Result>(
    member: string,
    fn: (...args: Args) => Result,
    safeDefault: Result,
  ): (...args: Args) => Result {
    let notified = false;
    return (...args: Args) => {
      try {
        const result = fn(...args);
        notified = false;
        return result;
      } catch (error) {
        if (!notified) {
          notified = true;
          logger.warn(
            `window.__tabspotPartRoster.${member} threw; treating this call as though the bridge had returned its safe default instead (further ${member} throws this episode are not logged)`,
            error,
          );
        }
        return safeDefault;
      }
    };
  }

  return {
    getRoster: guard('getRoster', () => bridge.getRoster(), undefined),
    expectOwnWrite: guard(
      'expectOwnWrite',
      (part: number, volume: number) => bridge.expectOwnWrite(part, volume),
      undefined,
    ),
    withdrawOwnWrite: guard(
      'withdrawOwnWrite',
      (part: number, volume: number) => bridge.withdrawOwnWrite(part, volume),
      undefined,
    ),
    onExternalChange: guard(
      'onExternalChange',
      (listener: (partIndex: number, volume: number) => void) =>
        guardUnsubscribe(
          bridge.onExternalChange((partIndex, volume) => {
            // Row F (N19, round 6): the page supplies these, so they are converted here, once, at
            // the boundary — never left for `part-mute.ts`'s listener to re-check at use.
            if (
              !isSmallNonNegativeInteger(partIndex) ||
              !isUnitVolume(volume)
            ) {
              // N21 (round 7): JSON.stringify itself can throw (BigInt, a throwing toJSON) on
              // page-supplied values — the diagnostic-building code is a crossing too, and must
              // degrade the same way the value check above does, not throw into the page's own
              // call stack.
              try {
                logger.warn(
                  `window.__tabspotPartRoster.onExternalChange fired with an invalid (part, volume) pair (got (${JSON.stringify(partIndex)}, ${JSON.stringify(volume)})); ignoring it rather than passing it on`,
                );
              } catch (error) {
                logger.warn(
                  'window.__tabspotPartRoster.onExternalChange fired with an invalid (part, volume) pair that could not be described; ignoring it rather than passing it on',
                  error,
                );
              }
              return;
            }
            listener(partIndex, volume);
          }),
          logger,
        ),
      () => {},
    ),
  };
}

/**
 * R27 (round 5): the untrusted bridge's own code does not end at the call that returns an
 * `Unsubscribe` — the returned function is itself a crossing, called bare from `part-mute.ts`'s
 * `dispose()`. Wraps it so calling the result can never throw and a non-function return (a bridge that
 * hands back `42` instead of a function) degrades to the same no-op a `guard`-wrapped call would
 * default to, rather than throwing `TypeError: … is not a function` at the caller.
 */
function guardUnsubscribe(value: unknown, logger: Logger): Unsubscribe {
  let notified = false;
  return () => {
    if (typeof value !== 'function') {
      if (!notified) {
        notified = true;
        logger.warn(
          `window.__tabspotPartRoster.onExternalChange returned a non-function Unsubscribe (got ${typeof value}); treating this call as a no-op`,
        );
      }
      return;
    }
    try {
      (value as Unsubscribe)();
    } catch (error) {
      if (!notified) {
        notified = true;
        logger.warn(
          "window.__tabspotPartRoster.onExternalChange's returned Unsubscribe threw; treating this call as a no-op",
          error,
        );
      }
    }
  };
}

declare global {
  interface Window {
    __tabspotPartRoster?: PartRosterBridge;
  }
}
