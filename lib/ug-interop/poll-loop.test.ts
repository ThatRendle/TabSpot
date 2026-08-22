import { describe, expect, it, vi } from 'vitest';
import { createPositionPollLoop, type PollScheduler } from './poll-loop.ts';

function fakeScheduler() {
  let nextHandle = 1;
  const active = new Set<number>();
  const scheduler: PollScheduler = {
    setInterval: vi.fn((_callback, _intervalMs) => {
      const handle = nextHandle++;
      active.add(handle);
      return handle;
    }),
    clearInterval: vi.fn((handle) => {
      active.delete(handle);
    }),
  };
  return { scheduler, activeCount: () => active.size };
}

/** Extracts the tick callback most recently passed to `scheduler.setInterval`. */
function lastTickCallback(scheduler: PollScheduler): () => void {
  const calls = vi.mocked(scheduler.setInterval).mock.calls;
  const lastCall = calls[calls.length - 1];
  if (lastCall === undefined) {
    throw new Error('scheduler.setInterval was never called');
  }
  const [tickCallback] = lastCall;
  return tickCallback;
}

describe('createPositionPollLoop', () => {
  it('is not running until start() is called', () => {
    const { scheduler } = fakeScheduler();
    const loop = createPositionPollLoop({
      intervalMs: 250,
      onTick: () => {},
      scheduler,
    });

    expect(loop.isRunning).toBe(false);
    expect(scheduler.setInterval).not.toHaveBeenCalled();
  });

  it('starts on play', () => {
    const { scheduler } = fakeScheduler();
    const loop = createPositionPollLoop({
      intervalMs: 250,
      onTick: () => {},
      scheduler,
    });

    loop.start();

    expect(loop.isRunning).toBe(true);
    expect(scheduler.setInterval).toHaveBeenCalledTimes(1);
    expect(scheduler.setInterval).toHaveBeenCalledWith(
      expect.any(Function),
      250,
    );
  });

  it('stops on pause', () => {
    const { scheduler, activeCount } = fakeScheduler();
    const loop = createPositionPollLoop({
      intervalMs: 250,
      onTick: () => {},
      scheduler,
    });

    loop.start();
    loop.stop();

    expect(loop.isRunning).toBe(false);
    expect(scheduler.clearInterval).toHaveBeenCalledTimes(1);
    expect(activeCount()).toBe(0);
  });

  it('does not accumulate intervals across repeated start() calls', () => {
    const { scheduler } = fakeScheduler();
    const loop = createPositionPollLoop({
      intervalMs: 250,
      onTick: () => {},
      scheduler,
    });

    loop.start();
    loop.start();
    loop.start();

    expect(scheduler.setInterval).toHaveBeenCalledTimes(1);
  });

  it('stop() is a no-op when not running', () => {
    const { scheduler } = fakeScheduler();
    const loop = createPositionPollLoop({
      intervalMs: 250,
      onTick: () => {},
      scheduler,
    });

    loop.stop();

    expect(scheduler.clearInterval).not.toHaveBeenCalled();
  });

  it('does not accumulate across repeated stop/start cycles — only one interval is ever active', () => {
    const { scheduler, activeCount } = fakeScheduler();
    const loop = createPositionPollLoop({
      intervalMs: 250,
      onTick: () => {},
      scheduler,
    });

    for (let cycle = 0; cycle < 5; cycle++) {
      loop.start();
      expect(activeCount()).toBe(1);
      loop.stop();
      expect(activeCount()).toBe(0);
    }

    expect(scheduler.setInterval).toHaveBeenCalledTimes(5);
    expect(scheduler.clearInterval).toHaveBeenCalledTimes(5);
  });

  it('invokes onTick on each scheduled tick', () => {
    const { scheduler } = fakeScheduler();
    const onTick = vi.fn();
    const loop = createPositionPollLoop({ intervalMs: 250, onTick, scheduler });

    loop.start();
    const tickCallback = lastTickCallback(scheduler);
    tickCallback();
    tickCallback();

    expect(onTick).toHaveBeenCalledTimes(2);
  });

  it('stops the loop and rethrows when onTick throws, rather than repeating the failure every tick', () => {
    const { scheduler, activeCount } = fakeScheduler();
    const error = new Error('boom');
    const onTick = vi.fn(() => {
      throw error;
    });
    const loop = createPositionPollLoop({ intervalMs: 250, onTick, scheduler });

    loop.start();
    const tickCallback = lastTickCallback(scheduler);

    expect(tickCallback).toThrow(error);
    expect(loop.isRunning).toBe(false);
    expect(scheduler.clearInterval).toHaveBeenCalledTimes(1);
    expect(activeCount()).toBe(0);
  });

  it('falls back to the platform scheduler when none is injected', () => {
    vi.useFakeTimers();
    try {
      const onTick = vi.fn();
      const loop = createPositionPollLoop({ intervalMs: 250, onTick });

      loop.start();
      vi.advanceTimersByTime(500);
      loop.stop();
      vi.advanceTimersByTime(1000);

      expect(onTick).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
