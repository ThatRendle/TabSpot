import { describe, expect, it } from 'vitest';
import { decodeTransportSignal } from './transport.ts';

describe('decodeTransportSignal', () => {
  it('decodes 0 as playing', () => {
    expect(decodeTransportSignal(0)).toEqual({ ok: true, state: 'playing' });
  });

  it('decodes 1 as paused', () => {
    expect(decodeTransportSignal(1)).toEqual({ ok: true, state: 'paused' });
  });

  it('models exactly two states — anything else is rejected, not guessed at', () => {
    expect(decodeTransportSignal(2).ok).toBe(false);
    expect(decodeTransportSignal(-1).ok).toBe(false);
    expect(decodeTransportSignal('playing').ok).toBe(false);
    expect(decodeTransportSignal(undefined).ok).toBe(false);
  });
});
