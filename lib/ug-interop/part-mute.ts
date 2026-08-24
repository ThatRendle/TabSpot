import type { Logger } from './logger.ts';
import type { Unsubscribe } from './types.ts';

/**
 * Mutes/restores UG's synth in the MIDI default by zeroing every part's volume individually —
 * `setPartVolume(part, 0)`, confirmed by ear on a live page with playback running (block 3C; the
 * position clock survives it). Replaces `synth-mute.ts`'s `setGeneralVolume` mechanism, which
 * `design.md` decision 12 refutes: there is no single engine-wide volume knob that is also readable.
 *
 * **The roster (`part-roster.ts`) is the restore target, not a value this controller observes itself.**
 * `setPartVolume` accepts out-of-range indices silently and has no getter, so the part count and every
 * part's volume can only come from `onScoreLoaded`/`onPartAudioStateChanged` — captured by a
 * `document_start` listener that runs before this controller ever exists (decision 13). This module
 * only consumes that roster through `PartMuteSource`; it never hooks a UG callback itself.
 *
 * **Refuses to mute when no roster has ever been observed** — keeping `synth-mute.ts`'s "no volume has
 * ever been observed" guard's shape: failing *before* changing UG's state, not after, is the only way
 * to avoid the state decision 12 exists to prevent — every part muted with nothing to restore to.
 *
 * **Attribution, not a snapshot (round 2 — architect ruling A2).** `mute()` and `restore()` call
 * `source.expectOwnWrite(part, volume)` immediately before every `setPartVolume` they issue, so the
 * roster's own tracker (`part-roster.ts`) can tell TabSpot's echoes apart from UG's own changes and
 * keep the baseline (`getRoster()`) clean of both. `restore()` therefore reads `getRoster()` fresh
 * rather than an internally-held snapshot — the baseline cannot go stale from an echo, deferred or
 * not, so there is nothing left for a snapshot to protect against. The round-1 snapshot closed the
 * *within-episode* case only; this closes it structurally, for any episode count.
 *
 * **Backstop, not the fix (round 1's B1, kept as a floor).** `mute()`/`restore()` still refuse to act
 * on a roster that is empty or entirely zero — that last case is exactly what this controller's own
 * zeroing writes produce, so a "restore" target that is all-zero is either a genuinely silent mix or a
 * sign the baseline was corrupted; refusing and saying so is safer than guessing which. Shape validation
 * (an out-of-range part index, an out-of-0-1 volume — B2: the roster crosses `window` and is untrusted
 * whatever wrote it) is no longer this module's job: `getRoster()`'s return is *converted*, not merely
 * guarded, at the boundary (`part-roster.ts`'s `convertRoster`, R30 round 6) — every entry this module
 * sees has already passed that check, or the whole roster is `undefined`. See that function's doc for
 * why a conversion, not a guard, was the fix.
 *
 * **Fader-moved-while-muted (round 2 — Product Owner ruling).** A UG-originated change while muted
 * updates the baseline (the tracker's job, not this module's) and must immediately be re-muted, so
 * silence holds and the edit survives to un-mute — `specs/synchronized-playback/spec.md`'s "UG Pro's
 * synth produces no sound" must not be violated by a fader move nobody asked TabSpot to notice. This
 * controller subscribes to `source.onExternalChange` for exactly that: while muted, re-zeroes the
 * changed part, registering the re-mute's own expectation *before* issuing it — the ordering the
 * ruling requires, so the re-mute's echo cannot itself be mistaken for a further external change.
 *
 * **A thrown write withdraws its own expectation (round 3, R24).** `expectOwnWrite` runs before every
 * `setPartVolume` call, correctly per the ordering above — but if that call then throws, the write
 * never happened and the queued expectation has nothing to be matched against. Left queued, it would
 * misattribute a later genuine change to that same value as this controller's own (long-failed) echo.
 * Every `catch` below calls `source.withdrawOwnWrite` with the same part/volume its `expectOwnWrite`
 * used, never by reordering the pair around the write itself — reordering would undo the ordering
 * ruling 2 depends on.
 *
 * **`setPartVolume` is the only member this module guards (round 4, R26).** It is UG's own live write
 * and has been measured to throw on a real page (R24). `getRoster`/`expectOwnWrite`/`withdrawOwnWrite`/
 * `onExternalChange` are the untrusted-`window` roster bridge (`part-roster.ts`'s B2), but by the time
 * this controller sees them they have already been wrapped once, at the boundary, by
 * `guardPartRosterBridge` (`create-ug-interop.ts`'s `resolvePartRosterSource`) — every member is
 * guaranteed not to throw, and a throw is reported there, not here. This module therefore keeps no
 * bridge-specific `try`/`catch`: it calls the roster bridge plainly and reserves `try`/`catch`
 * entirely for `setPartVolume`.
 *
 * **`getRoster()`'s return and `onExternalChange`'s `(part, volume)` are converted, not merely guarded
 * (round 6, R30/N19).** A guard only certifies that the *call* did not throw; the object or arguments it
 * hands back are still the untrusted page's own. Both crossings are terminated at the wire, in
 * `create-ug-interop.ts` and `part-roster.ts`'s `guardPartRosterBridge` respectively — see
 * `part-roster.ts`'s crossing enumeration — so by the time either value reaches this module it is a
 * plain value TabSpot built itself, already shape-checked.
 */
export interface PartMuteSource {
  /** UG's own write. Measured to throw on a live page (R24) — the only member this module guards. */
  setPartVolume(part: number, volume: number): void;
  /**
   * The roster tracker's current restore baseline, or `undefined` if none has been captured yet. A
   * `Map` this module's caller (`create-ug-interop.ts`) converted from the untrusted bridge's return —
   * never the page's own object. Guaranteed not to throw.
   */
  getRoster(): ReadonlyMap<number, number> | undefined;
  /** Registers a value this controller is about to write, ahead of the `setPartVolume` call it precedes. Guaranteed not to throw. */
  expectOwnWrite(part: number, volume: number): void;
  /** Cancels an `expectOwnWrite` registration whose `setPartVolume` call threw — call only from that call's `catch`. Guaranteed not to throw. */
  withdrawOwnWrite(part: number, volume: number): void;
  /**
   * Subscribes to UG-originated volume changes (never this controller's own echoes). `part`/`volume`
   * arrive already converted (row F, N19) — this module does not re-validate them. Guaranteed not to
   * throw.
   */
  onExternalChange(
    listener: (part: number, volume: number) => void,
  ): Unsubscribe;
}

export interface PartMuteController {
  mute(): void;
  restore(): void;
  readonly isMuted: boolean;
  dispose(): void;
}

const MUTED_VOLUME = 0;

function isAllZero(roster: ReadonlyMap<number, number>): boolean {
  for (const volume of roster.values()) {
    if (volume !== 0) {
      return false;
    }
  }
  return true;
}

export function createPartMuteController(
  source: PartMuteSource,
  logger: Logger,
): PartMuteController {
  let isMuted = false;

  /**
   * Backstop shared by mute() and restore(): refuses to act on a roster this untrusted source cannot
   * be trusted to have produced honestly. Never the primary defence — see the module doc's
   * "Attribution, not a snapshot". `source.getRoster()` is already a TabSpot-owned, per-entry-validated
   * `Map` by the time it reaches here (round 6, R30) — this function's remaining job is domain-level
   * refusal (empty / all-zero), not shape validation.
   */
  function validRosterOrRefuse(
    action: 'mute' | 'restore',
  ): ReadonlyMap<number, number> | undefined {
    const roster = source.getRoster();
    if (roster === undefined || roster.size === 0) {
      logger.warn(
        `refusing to ${action}: no part roster has ever been captured (onScoreLoaded not observed for this page load), so ${action === 'mute' ? 'restore() would have nothing to restore to' : 'there is nothing to restore'}`,
      );
      return undefined;
    }
    if (action === 'mute' && isAllZero(roster)) {
      logger.warn(
        "refusing to mute: every part in the roster is already at volume 0, which is exactly what this controller's own muting writes; treating it as a corrupted restore target rather than a silent mix",
      );
      return undefined;
    }
    return roster;
  }

  const unsubscribeExternalChange = source.onExternalChange((part, volume) => {
    if (!isMuted) {
      return;
    }
    source.expectOwnWrite(part, MUTED_VOLUME);
    try {
      source.setPartVolume(part, MUTED_VOLUME);
    } catch (error) {
      source.withdrawOwnWrite(part, MUTED_VOLUME);
      logger.warn(
        `re-mute of part ${part} (moved to ${volume} while muted) threw; that part may now be audible`,
        error,
      );
    }
  });

  return {
    mute() {
      if (isMuted) {
        return;
      }
      const roster = validRosterOrRefuse('mute');
      if (roster === undefined) {
        return;
      }
      for (const part of roster.keys()) {
        source.expectOwnWrite(part, MUTED_VOLUME);
        try {
          source.setPartVolume(part, MUTED_VOLUME);
        } catch (error) {
          source.withdrawOwnWrite(part, MUTED_VOLUME);
          logger.warn(
            `setPartVolume(${part}, 0) threw; that part may be left at its previous volume`,
            error,
          );
        }
      }
      isMuted = true;
    },
    restore() {
      if (!isMuted) {
        return;
      }
      const roster = validRosterOrRefuse('restore');
      if (roster === undefined) {
        // Leaves isMuted true: staying silently muted with a diagnostic already logged is safer than
        // un-muting to volumes this module cannot trust (module doc, backstop).
        return;
      }
      for (const [part, volume] of roster) {
        source.expectOwnWrite(part, volume);
        try {
          source.setPartVolume(part, volume);
        } catch (error) {
          source.withdrawOwnWrite(part, volume);
          logger.warn(
            `setPartVolume(${part}, ${volume}) threw during restore; that part may be left muted`,
            error,
          );
        }
      }
      isMuted = false;
    },
    get isMuted() {
      return isMuted;
    },
    dispose() {
      unsubscribeExternalChange();
    },
  };
}
