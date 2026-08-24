import { describe, expect, it, vi } from 'vitest';
import type { Logger } from './logger.ts';
import { createPartMuteController, type PartMuteSource } from './part-mute.ts';

function fakeSource(roster?: ReadonlyMap<number, number>) {
  let currentRoster = roster;
  const volumes = new Map<number, number>(roster);
  const setPartVolume = vi.fn((part: number, volume: number) => {
    volumes.set(part, volume);
  });
  const expectOwnWrite = vi.fn();
  const withdrawOwnWrite = vi.fn();
  let externalChangeListener:
    | ((part: number, volume: number) => void)
    | undefined;
  const source: PartMuteSource = {
    setPartVolume,
    getRoster: () => currentRoster,
    expectOwnWrite,
    withdrawOwnWrite,
    onExternalChange: (listener) => {
      externalChangeListener = listener;
      return () => {
        if (externalChangeListener === listener) {
          externalChangeListener = undefined;
        }
      };
    },
  };
  return {
    source,
    setPartVolume,
    expectOwnWrite,
    withdrawOwnWrite,
    getVolume: (part: number) => volumes.get(part),
    setRoster: (next: ReadonlyMap<number, number> | undefined) => {
      currentRoster = next;
    },
    fireExternalChange: (part: number, volume: number) => {
      externalChangeListener?.(part, volume);
    },
    hasExternalChangeListener: () => externalChangeListener !== undefined,
  };
}

function fakeLogger(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return { warnings, warn: vi.fn((message: string) => warnings.push(message)) };
}

const TEN_PART_ROSTER = new Map([
  [0, 1.0],
  [1, 0.7952755689620972],
  [5, 1.0],
  [9, 0.4881889820098877],
]);

describe('createPartMuteController', () => {
  it('mutes every roster part to 0 and restores each to its own recorded volume — not a shared default', () => {
    const { source, getVolume } = fakeSource(TEN_PART_ROSTER);
    const controller = createPartMuteController(source, fakeLogger());

    controller.mute();
    for (const part of TEN_PART_ROSTER.keys()) {
      expect(getVolume(part)).toBe(0);
    }
    expect(controller.isMuted).toBe(true);

    controller.restore();
    for (const [part, volume] of TEN_PART_ROSTER) {
      expect(getVolume(part)).toBe(volume);
    }
    expect(controller.isMuted).toBe(false);
  });

  it('registers an expectOwnWrite for every write it issues, immediately before that write', () => {
    const { source, expectOwnWrite, setPartVolume } = fakeSource(
      new Map([[0, 0.8]]),
    );
    const calls: string[] = [];
    expectOwnWrite.mockImplementation((part: number, volume: number) =>
      calls.push(`expect(${part},${volume})`),
    );
    setPartVolume.mockImplementation((part: number, volume: number) =>
      calls.push(`write(${part},${volume})`),
    );
    const controller = createPartMuteController(source, fakeLogger());

    controller.mute();
    controller.restore();

    expect(calls).toEqual([
      'expect(0,0)',
      'write(0,0)',
      'expect(0,0.8)',
      'write(0,0.8)',
    ]);
  });

  it('mute() and restore() are no-ops when already in that state', () => {
    const { source, setPartVolume } = fakeSource(TEN_PART_ROSTER);
    const controller = createPartMuteController(source, fakeLogger());

    controller.restore(); // not muted yet
    expect(setPartVolume).not.toHaveBeenCalled();

    controller.mute();
    const callsAfterFirstMute = setPartVolume.mock.calls.length;
    controller.mute();
    expect(setPartVolume.mock.calls.length).toBe(callsAfterFirstMute);
  });

  it('refuses to mute when no roster has ever been captured, rather than muting with nothing to restore to', () => {
    const { source, setPartVolume } = fakeSource(undefined);
    const logger = fakeLogger();
    const controller = createPartMuteController(source, logger);

    controller.mute();

    expect(setPartVolume).not.toHaveBeenCalled();
    expect(controller.isMuted).toBe(false);
    expect(logger.warnings.some((w) => w.includes('refusing to mute'))).toBe(
      true,
    );
  });

  it('refuses to mute when the roster is present but empty', () => {
    const { source, setPartVolume } = fakeSource(new Map());
    const logger = fakeLogger();
    const controller = createPartMuteController(source, logger);

    controller.mute();

    expect(setPartVolume).not.toHaveBeenCalled();
    expect(controller.isMuted).toBe(false);
  });

  it('N22(d): restore() refuses and stays muted when the roster has become empty by restore time — the empty-roster check is not subsumed by the all-zero backstop, which only guards mute()', () => {
    // Distinguishes `roster.size === 0` from `isAllZero`: an empty roster is vacuously all-zero, so
    // for mute() the two checks overlap. `isAllZero` is only consulted for the 'mute' action, so
    // restore() depends on the size check alone — this is the case that separates them.
    const { source, setPartVolume, setRoster } = fakeSource(TEN_PART_ROSTER);
    const logger = fakeLogger();
    const controller = createPartMuteController(source, logger);
    controller.mute();
    setPartVolume.mockClear();
    setRoster(new Map()); // roster becomes present-but-empty by restore time

    controller.restore();

    expect(setPartVolume).not.toHaveBeenCalled();
    expect(controller.isMuted).toBe(true); // stays muted — nothing was written to restore to
    expect(
      logger.warnings.some((w) =>
        w.includes('no part roster has ever been captured'),
      ),
    ).toBe(true);
  });

  it('restore() is a no-op — and logs nothing — when never muted, even with no roster ever captured', () => {
    // N1 (block 3F round 2): removing the `!isMuted` guard must be caught by this test — dispose()
    // calls restore() unconditionally, so a spurious warning here would fire on every dispose().
    const { source, setPartVolume } = fakeSource(undefined);
    const logger = fakeLogger();
    const controller = createPartMuteController(source, logger);

    controller.restore();

    expect(setPartVolume).not.toHaveBeenCalled();
    expect(logger.warnings).toEqual([]);
  });

  // Shape validation of an out-of-range part index or an out-of-0-1 volume (B2) moved to the boundary
  // (round 6, R30) — `part-roster.ts`'s `convertRoster` refuses the whole roster before it ever reaches
  // `PartMuteSource.getRoster()`, so by contract this module never observes such a value; that
  // conversion is pinned in `part-roster.test.ts`'s `convertRoster` suite instead.

  it('refuses to mute against an all-zero roster — B1 backstop, not the fix', () => {
    const { source, setPartVolume } = fakeSource(
      new Map([
        [0, 0],
        [1, 0],
      ]),
    );
    const logger = fakeLogger();
    const controller = createPartMuteController(source, logger);

    controller.mute();

    expect(setPartVolume).not.toHaveBeenCalled();
    expect(controller.isMuted).toBe(false);
    expect(logger.warnings.some((w) => w.includes('already at volume 0'))).toBe(
      true,
    );
  });

  it('does NOT refuse a roster where only some parts are 0 — the all-zero guard is not a partial-zero guard', () => {
    const { source, setPartVolume } = fakeSource(
      new Map([
        [0, 0],
        [1, 0.8],
      ]),
    );
    const controller = createPartMuteController(source, fakeLogger());

    controller.mute();

    expect(setPartVolume).toHaveBeenCalledWith(0, 0);
    expect(setPartVolume).toHaveBeenCalledWith(1, 0);
    expect(controller.isMuted).toBe(true);
  });

  it('refuses to restore — and stays muted — when the roster becomes undefined between mute() and restore()', () => {
    // The boundary conversion (round 6, R30) collapses any hostile shape to `undefined`, never a
    // malformed Map — so "the roster went bad by restore time" now presents to this module as
    // `getRoster()` returning `undefined`, not as a Map with a bad entry.
    const { source, setPartVolume, setRoster } = fakeSource(TEN_PART_ROSTER);
    const logger = fakeLogger();
    const controller = createPartMuteController(source, logger);
    controller.mute();
    setPartVolume.mockClear();
    setRoster(undefined); // a tampered/recovering bridge could stop producing a roster by restore time

    controller.restore();

    expect(setPartVolume).not.toHaveBeenCalled();
    expect(controller.isMuted).toBe(true); // staying muted with a diagnostic beats guessing
    expect(
      logger.warnings.some((w) =>
        w.includes('no part roster has ever been captured'),
      ),
    ).toBe(true);
  });

  it('a throwing setPartVolume during mute() is logged and does not stop the other parts from muting', () => {
    const roster = new Map([
      [0, 1.0],
      [1, 0.8],
    ]);
    const logger = fakeLogger();
    const setPartVolume = vi.fn((part: number) => {
      if (part === 0) {
        throw new Error('engine boom');
      }
    });
    const withdrawOwnWrite = vi.fn();
    const source: PartMuteSource = {
      setPartVolume,
      getRoster: () => roster,
      expectOwnWrite: vi.fn(),
      withdrawOwnWrite,
      onExternalChange: () => () => {},
    };
    const controller = createPartMuteController(source, logger);

    expect(() => controller.mute()).not.toThrow();

    expect(setPartVolume).toHaveBeenCalledWith(0, 0);
    expect(setPartVolume).toHaveBeenCalledWith(1, 0);
    expect(controller.isMuted).toBe(true); // the other part did mute; not left permanently unmutable
    expect(logger.warnings.some((w) => w.includes('threw'))).toBe(true);
  });

  it('R24: mute() withdraws the expectation for the part whose write threw, only for that part', () => {
    const roster = new Map([
      [0, 1.0],
      [1, 0.8],
    ]);
    const setPartVolume = vi.fn((part: number) => {
      if (part === 0) {
        throw new Error('engine boom');
      }
    });
    const withdrawOwnWrite = vi.fn();
    const source: PartMuteSource = {
      setPartVolume,
      getRoster: () => roster,
      expectOwnWrite: vi.fn(),
      withdrawOwnWrite,
      onExternalChange: () => () => {},
    };
    const controller = createPartMuteController(source, fakeLogger());

    controller.mute();

    expect(withdrawOwnWrite).toHaveBeenCalledTimes(1);
    expect(withdrawOwnWrite).toHaveBeenCalledWith(0, 0);
  });

  it('a throwing setPartVolume during restore() is logged and does not stop the other parts restoring, nor leave isMuted stuck', () => {
    const roster = new Map([
      [0, 1.0],
      [1, 0.8],
    ]);
    const logger = fakeLogger();
    const setPartVolume = vi.fn();
    const withdrawOwnWrite = vi.fn();
    const source: PartMuteSource = {
      setPartVolume,
      getRoster: () => roster,
      expectOwnWrite: vi.fn(),
      withdrawOwnWrite,
      onExternalChange: () => () => {},
    };
    const controller = createPartMuteController(source, logger);
    controller.mute();
    setPartVolume.mockImplementationOnce((part: number) => {
      if (part === 0) throw new Error('engine boom');
    });

    expect(() => controller.restore()).not.toThrow();

    expect(setPartVolume).toHaveBeenCalledWith(1, 0.8);
    expect(controller.isMuted).toBe(false); // restore() completed the attempt regardless
    expect(logger.warnings.some((w) => w.includes('threw'))).toBe(true);
  });

  it('R24: restore() withdraws the expectation for the part whose write threw, at the value restore() attempted', () => {
    const roster = new Map([
      [0, 1.0],
      [1, 0.8],
    ]);
    const logger = fakeLogger();
    const setPartVolume = vi.fn();
    const withdrawOwnWrite = vi.fn();
    const source: PartMuteSource = {
      setPartVolume,
      getRoster: () => roster,
      expectOwnWrite: vi.fn(),
      withdrawOwnWrite,
      onExternalChange: () => () => {},
    };
    const controller = createPartMuteController(source, logger);
    controller.mute();
    withdrawOwnWrite.mockClear();
    setPartVolume.mockImplementationOnce((part: number) => {
      if (part === 0) throw new Error('engine boom');
    });

    controller.restore();

    expect(withdrawOwnWrite).toHaveBeenCalledTimes(1);
    expect(withdrawOwnWrite).toHaveBeenCalledWith(0, 1.0); // the value restore() attempted to write
  });

  it('dispose() does not throw and is safe to call unmuted', () => {
    const { source } = fakeSource(TEN_PART_ROSTER);
    const controller = createPartMuteController(source, fakeLogger());

    expect(() => controller.dispose()).not.toThrow();
  });

  it('dispose() unsubscribes from onExternalChange — a fader move after dispose does not re-mute anything', () => {
    const {
      source,
      setPartVolume,
      fireExternalChange,
      hasExternalChangeListener,
    } = fakeSource(TEN_PART_ROSTER);
    const controller = createPartMuteController(source, fakeLogger());
    controller.mute();
    setPartVolume.mockClear();

    controller.dispose();
    expect(hasExternalChangeListener()).toBe(false);
    fireExternalChange(0, 0.9);

    expect(setPartVolume).not.toHaveBeenCalled();
  });

  describe('fader moved while muted — Product Owner ruling 2 (block 3F round 2)', () => {
    it('re-mutes the changed part immediately, registering the re-mute as its own write first', () => {
      const { source, setPartVolume, expectOwnWrite, fireExternalChange } =
        fakeSource(TEN_PART_ROSTER);
      const calls: string[] = [];
      expectOwnWrite.mockImplementation((part: number, volume: number) =>
        calls.push(`expect(${part},${volume})`),
      );
      setPartVolume.mockImplementation((part: number, volume: number) =>
        calls.push(`write(${part},${volume})`),
      );
      const controller = createPartMuteController(source, fakeLogger());
      controller.mute();
      calls.length = 0; // only care about the re-mute, not mute()'s own writes

      fireExternalChange(1, 0.9); // Bass Guitar's fader moved while muted

      expect(calls).toEqual(['expect(1,0)', 'write(1,0)']);
    });

    it('does nothing when the change arrives while NOT muted — that is just an ordinary baseline update', () => {
      const { source, setPartVolume, fireExternalChange } =
        fakeSource(TEN_PART_ROSTER);
      const controller = createPartMuteController(source, fakeLogger());

      fireExternalChange(1, 0.9);

      expect(setPartVolume).not.toHaveBeenCalled();
      expect(controller.isMuted).toBe(false);
    });

    it('a throwing re-mute is logged, names the part, and does not throw out of the listener', () => {
      const { source, fireExternalChange } = fakeSource(TEN_PART_ROSTER);
      const logger = fakeLogger();
      (source.setPartVolume as ReturnType<typeof vi.fn>).mockImplementation(
        () => {
          throw new Error('engine boom');
        },
      );
      const controller = createPartMuteController(source, logger);
      controller.mute();
      (source.setPartVolume as ReturnType<typeof vi.fn>).mockClear();
      (source.withdrawOwnWrite as ReturnType<typeof vi.fn>).mockClear();

      expect(() => fireExternalChange(1, 0.9)).not.toThrow();

      expect(logger.warnings.some((w) => w.includes('part 1'))).toBe(true);
      // R24: the re-mute's own expectation is withdrawn when its write throws — otherwise it lingers
      // to misattribute a later genuine change back to 0 for part 1.
      expect(source.withdrawOwnWrite).toHaveBeenCalledWith(1, 0);
    });
  });
});
