import { describe, expect, it, vi } from 'vitest';
import type { Logger } from './logger.ts';
import {
  createSynthMuteController,
  type SynthVolumeSource,
} from './synth-mute.ts';

function fakeSource() {
  let volume = 0.8;
  let listener: ((volume: number) => void) | undefined;
  const setGeneralVolume = vi.fn((next: number) => {
    volume = next;
    listener?.(volume);
  });
  const source: SynthVolumeSource = {
    setGeneralVolume,
    onGeneralAudioStateChanged: vi.fn((cb) => {
      listener = cb;
      return () => {
        listener = undefined;
      };
    }),
  };
  return {
    source,
    setGeneralVolume,
    getVolume: () => volume,
    /** Simulates the engine reporting a volume the controller did not itself request. */
    reportVolume: (next: number) => {
      volume = next;
      listener?.(volume);
    },
  };
}

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    warn: vi.fn((message: string) => {
      warnings.push(message);
    }),
  };
}

describe('createSynthMuteController', () => {
  it('mutes to 0 and restores the volume observed before mute() — not a hard-coded value', () => {
    const { source, getVolume, reportVolume } = fakeSource();
    const logger = fakeLogger();
    const controller = createSynthMuteController(source, logger);

    // The engine reports a starting volume (e.g. from its own initialisation), observed passively —
    // the controller never asked for it.
    reportVolume(0.63);

    controller.mute();
    expect(getVolume()).toBe(0);
    expect(controller.isMuted).toBe(true);

    controller.restore();
    expect(getVolume()).toBe(0.63);
    expect(controller.isMuted).toBe(false);
  });

  it('verifies the mute took effect via onGeneralAudioStateChanged rather than firing and forgetting', () => {
    const logger = fakeLogger();
    let listener: ((volume: number) => void) | undefined;
    // A source whose setGeneralVolume never dispatches the confirming event.
    const source: SynthVolumeSource = {
      setGeneralVolume: vi.fn(),
      onGeneralAudioStateChanged: vi.fn((cb) => {
        listener = cb;
        return () => {};
      }),
    };
    const controller = createSynthMuteController(source, logger);
    listener?.(0.8); // an observed volume, so mute() proceeds

    controller.mute();

    expect(logger.warnings.some((w) => w.includes('not confirmed'))).toBe(true);
  });

  it('mute() and restore() are no-ops when already in that state', () => {
    const { source, setGeneralVolume, reportVolume } = fakeSource();
    const logger = fakeLogger();
    const controller = createSynthMuteController(source, logger);
    reportVolume(0.8);

    controller.restore(); // not muted yet
    expect(setGeneralVolume).not.toHaveBeenCalled();

    controller.mute();
    controller.mute();
    expect(setGeneralVolume).toHaveBeenCalledTimes(1);
  });

  it('refuses to mute when no volume has ever been observed, rather than muting and discovering restore has nothing to restore to', () => {
    const { source, setGeneralVolume, getVolume } = fakeSource();
    const logger = fakeLogger();
    const controller = createSynthMuteController(source, logger);

    // No onGeneralAudioStateChanged event has fired yet.
    controller.mute();

    expect(setGeneralVolume).not.toHaveBeenCalled();
    expect(controller.isMuted).toBe(false);
    expect(getVolume()).toBe(0.8); // untouched — UG's own state never changed
    expect(logger.warnings.some((w) => w.includes('refusing to mute'))).toBe(
      true,
    );
  });

  it('restore() is a no-op when never muted, even with no volume observed', () => {
    const { source, setGeneralVolume } = fakeSource();
    const logger = fakeLogger();
    const controller = createSynthMuteController(source, logger);

    controller.restore();

    expect(setGeneralVolume).not.toHaveBeenCalled();
  });

  it('leaves state untouched when setGeneralVolume(0) throws during mute()', () => {
    const logger = fakeLogger();
    let listener: ((volume: number) => void) | undefined;
    const setGeneralVolume = vi.fn(() => {
      throw new Error('engine boom');
    });
    const source: SynthVolumeSource = {
      setGeneralVolume,
      onGeneralAudioStateChanged: vi.fn((cb) => {
        listener = cb;
        return () => {};
      }),
    };
    const controller = createSynthMuteController(source, logger);
    listener?.(0.8);

    expect(() => controller.mute()).not.toThrow();

    expect(controller.isMuted).toBe(false); // not left believing it muted UG when the call failed
    expect(logger.warnings.some((w) => w.includes('threw'))).toBe(true);
  });

  it('leaves the mute in place when setGeneralVolume(restore) throws during restore() — no stranded state', () => {
    const { source, reportVolume } = fakeSource();
    const logger = fakeLogger();
    const controller = createSynthMuteController(source, logger);
    reportVolume(0.8);
    controller.mute();
    expect(controller.isMuted).toBe(true);

    (
      source.setGeneralVolume as ReturnType<typeof vi.fn>
    ).mockImplementationOnce(() => {
      throw new Error('engine boom');
    });

    expect(() => controller.restore()).not.toThrow();

    expect(controller.isMuted).toBe(true); // still muted, not silently forgotten
    expect(logger.warnings.some((w) => w.includes('threw'))).toBe(true);

    // A retry with a working call still recovers the original volume.
    controller.restore();
    expect(controller.isMuted).toBe(false);
  });

  it('dispose() unsubscribes from onGeneralAudioStateChanged', () => {
    const unsubscribe = vi.fn();
    const source: SynthVolumeSource = {
      setGeneralVolume: vi.fn(),
      onGeneralAudioStateChanged: vi.fn(() => unsubscribe),
    };
    const controller = createSynthMuteController(source, fakeLogger());

    controller.dispose();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
