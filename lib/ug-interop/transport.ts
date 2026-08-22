import type { PlaybackTransportState } from './types.ts';

/**
 * `onPlaybackStatusChanged` was observed live emitting only `0` (Play) and `1` (Pause) — see
 * design.md decision 9. UG has no stop state, so this module models exactly two states and rejects
 * anything else rather than guessing at a meaning group 1 never measured.
 */
export type DecodeTransportResult =
  | { readonly ok: true; readonly state: PlaybackTransportState }
  | { readonly ok: false; readonly reason: string };

export function decodeTransportSignal(signal: unknown): DecodeTransportResult {
  if (signal === 0) {
    return { ok: true, state: 'playing' };
  }
  if (signal === 1) {
    return { ok: true, state: 'paused' };
  }
  return {
    ok: false,
    reason: `unrecognised transport signal ${String(signal)}; UG measured only 0 and 1`,
  };
}
