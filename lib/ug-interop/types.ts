/**
 * The typed contract this module presents to the rest of TabSpot. All Ultimate Guitar interaction
 * — DOM access, the Preact vnode walk, the `xtzApi`/`_xtzMainWasmModule` hooks — stays behind this
 * boundary (block 3B). Nothing here reaches into the page; this file only defines the shape.
 */

/**
 * UG's transport, as observed live: `onPlaybackStatusChanged` emits exactly two values, `n=0` (Play)
 * and `n=1` (Pause). UG exposes no stop state, so TabSpot does not model one — see design.md
 * decision 9. A rewind fires neither value; it is represented separately, as a position
 * discontinuity, not a transport transition. The two are decoded from disjoint inputs (a transport
 * signal vs. two position readings) and share no state, so a rewind cannot alter transport state,
 * even accidentally — see `decodeTransportSignal` and `detectRewind`.
 */
export type PlaybackTransportState = 'playing' | 'paused';

/**
 * A decoded sample of UG's playback position. The two measured sources carry different information
 * and must not be conflated (traced live, DEVLOG.md ~line 1013, block 1B):
 *
 * - **Push** (`onPlaybackPositionChanged`) reports elapsed seconds *and* the current bar — arg 0 and
 *   arg 3 of the six-argument event.
 * - **Pull** (`requestPlaybackSecond()` → `onPlaybackSecondResponse`) is a single scalar:
 *   `this.onPlaybackSecondResponse = t => { this.props.setPlayPosition(t, …) }`. Elapsed seconds
 *   only — no bar index exists to report.
 *
 * A consumer that needs the bar and only holds a pull-sourced sample must be able to see that the
 * bar is unavailable, rather than being handed a stale or fabricated one — hence the discriminated
 * union rather than an optional field with an implied default.
 */
export type PlaybackPositionSample =
  | {
      readonly source: 'push';
      readonly elapsedSeconds: number;
      readonly measureIndex: number;
    }
  | { readonly source: 'pull'; readonly elapsedSeconds: number };

/**
 * A position update as the rest of TabSpot sees it: either ordinary forward progress, or a rewind —
 * a backwards discontinuity larger than one poll interval should plausibly produce (design.md
 * decision 7). `sample.elapsedSeconds` is the rewind's destination; there is no separate `toSeconds`
 * field, so a caller cannot construct a rewind whose destination disagrees with its own sample. The
 * destination is not otherwise constrained — it is data carried in the sample, not a known constant.
 */
export type PlaybackPositionUpdate =
  | { readonly kind: 'advance'; readonly sample: PlaybackPositionSample }
  | {
      readonly kind: 'rewind';
      readonly sample: PlaybackPositionSample;
      readonly fromSeconds: number;
    };

export type Unsubscribe = () => void;

/**
 * The public surface block 3B implements against the live page. 3A defines this shape and the pure
 * logic it implies (decoding, discontinuity detection, poll lifecycle); 3B supplies the UG-facing
 * bodies. No caller may assume a `UgInterop` does anything until explicitly constructed and started —
 * an unlinked tab must stay dormant (`specs/tab-track-linking/spec.md`).
 */
export interface UgInterop {
  /** Subscribes to transport changes. Fires only on UG's own Play/Pause signal, never on a rewind. */
  onTransportStateChange(
    listener: (state: PlaybackTransportState) => void,
  ): Unsubscribe;
  /** Subscribes to position updates, including rewind discontinuities detected by the poll loop. */
  onPositionUpdate(
    listener: (update: PlaybackPositionUpdate) => void,
  ): Unsubscribe;
  /** Mutes/unmutes UG's synth engine (`setGeneralVolume`) without otherwise touching the page. */
  setSynthMuted(muted: boolean): void;
  /** Seeks UG's transport to the given elapsed second (`xtzApi.setPlayPositionByTime`). */
  seekTo(seconds: number): void;
  /** Stops the poll loop and releases all listeners. Safe to call more than once. */
  dispose(): void;
}
