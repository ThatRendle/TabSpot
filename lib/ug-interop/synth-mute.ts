import type { Logger } from './logger.ts';

/**
 * Mutes/restores UG's synth via `setGeneralVolume`, observed live to be verifiable through
 * `onGeneralAudioStateChanged` (fired `[0.8, 0, 0]` alongside the engine log
 * `MusicSheet::SetGeneralVolume | volume: 0.800000` — DEVLOG.md, group 3 opening brief).
 *
 * Chosen over the alternatives: the `AudioWorkletNode` has zero `AudioParam`s (no worklet-level
 * gain), and suspending the whole `AudioContext` would silence the tab TabSpot's own Spotify
 * playback shares — `setGeneralVolume` mutes the engine only.
 *
 * **Restores the volume observed before muting, not a hard-coded value.** The controller subscribes
 * to `onGeneralAudioStateChanged` from construction so it always has the most recent volume UG
 * reported, muted or not — including whatever UG reports before TabSpot ever mutes anything.
 *
 * **Refuses to mute when no volume has ever been observed**, rather than muting and discovering only
 * later that `restore()` has nothing to restore to. Reviewer finding (block 3B, medium 4): "do not
 * fabricate" and "do not strand the user" are both satisfiable by failing *before* changing UG's
 * state, not after — muting with an unknown restore target is exactly the state TabSpot must never
 * leave the user in.
 *
 * **State changes only after `setGeneralVolume` succeeds** (medium 3): if the call throws, `isMuted`
 * and the captured restore target are left untouched, so a permanently-muted-with-no-recovery-path
 * state can't arise from an engine call that failed.
 */
export interface SynthVolumeSource {
  setGeneralVolume(volume: number): void;
  onGeneralAudioStateChanged(listener: (volume: number) => void): () => void;
}

export interface SynthMuteController {
  mute(): void;
  restore(): void;
  readonly isMuted: boolean;
  dispose(): void;
}

const MUTED_VOLUME = 0;

export function createSynthMuteController(
  source: SynthVolumeSource,
  logger: Logger,
): SynthMuteController {
  let lastObservedVolume: number | undefined;
  let volumeBeforeMute: number | undefined;
  let isMuted = false;

  const unsubscribe = source.onGeneralAudioStateChanged((volume) => {
    lastObservedVolume = volume;
  });

  return {
    mute() {
      if (isMuted) {
        return;
      }
      if (lastObservedVolume === undefined) {
        logger.warn(
          'refusing to mute: no volume has ever been observed via onGeneralAudioStateChanged, so restore() would have nothing to restore to',
        );
        return;
      }
      const target = lastObservedVolume;
      try {
        source.setGeneralVolume(MUTED_VOLUME);
      } catch (error) {
        logger.warn('setGeneralVolume(0) threw; synth left unmuted', error);
        return;
      }
      volumeBeforeMute = target;
      isMuted = true;
      if (lastObservedVolume !== MUTED_VOLUME) {
        logger.warn(
          'setGeneralVolume(0) was not confirmed by onGeneralAudioStateChanged',
        );
      }
    },
    restore() {
      if (!isMuted) {
        return;
      }
      const target = volumeBeforeMute;
      if (target === undefined) {
        // Unreachable in practice: mute() never sets isMuted without capturing a target. Kept as a
        // defensive floor rather than assuming the invariant.
        logger.warn(
          'restore() found isMuted with no captured pre-mute volume; this should be unreachable',
        );
        return;
      }
      try {
        source.setGeneralVolume(target);
      } catch (error) {
        logger.warn('setGeneralVolume(restore) threw; synth left muted', error);
        return;
      }
      isMuted = false;
      volumeBeforeMute = undefined;
      if (lastObservedVolume !== target) {
        logger.warn(
          'setGeneralVolume(restore) was not confirmed by onGeneralAudioStateChanged',
        );
      }
    },
    get isMuted() {
      return isMuted;
    },
    dispose: unsubscribe,
  };
}
