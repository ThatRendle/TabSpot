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
      // Removes the LAST matching entry, not the first: this cancels the specific `expectOwnWrite`
      // call that immediately preceded the write which just threw, leaving any earlier, still-live
      // expectation for the same value (a legitimate outstanding echo from a prior write) untouched.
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

declare global {
  interface Window {
    __tabspotPartRoster?: PartRosterBridge;
  }
}
