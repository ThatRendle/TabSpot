import { describe, expect, it } from 'vitest';
import { findXtzApiFromHost } from './find-xtz-api.ts';

/** A synthetic Preact vnode: `__k` holds children, `__c` holds a component instance. */
interface FakeVNode {
  __k?: unknown[];
  __c?: Record<string, unknown>;
}

function host(children: unknown[]): FakeVNode {
  return { __k: children };
}

describe('findXtzApiFromHost', () => {
  it('fails when the host is not an object', () => {
    const result = findXtzApiFromHost('not an element');

    expect(result.ok).toBe(false);
  });

  it('fails when the host has no __k property', () => {
    const result = findXtzApiFromHost({});

    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining('__k'),
      visitedCount: 0,
    });
  });

  it('reports no hit across a tree with no component carrying an own xtzApi', () => {
    const tree = host([
      { __k: [{ __c: { somethingElse: true } }, { __k: [{ __c: {} }] }] },
      { __c: null },
      null,
    ]);

    const result = findXtzApiFromHost(tree);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('no component held an own xtzApi');
      expect(result.visitedCount).toBeGreaterThan(0);
    }
  });

  it('finds the single component whose own xtzApi property matches, mirroring the live 8545-vnode, one-hit walk', () => {
    const targetXtzApi = { requestPlaybackSecond: () => {} };
    const tree = host([
      { __k: [{ __c: { xtzApi: undefined } }] }, // has the property, but it isn't an object
      {
        __k: [
          { __c: { other: 1 } },
          {
            __k: [{ __c: { xtzApi: targetXtzApi } }],
          },
        ],
      },
    ]);

    const result = findXtzApiFromHost(tree);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.xtzApi).toBe(targetXtzApi);
    }
  });

  it('ignores xtzApi found on the prototype rather than as an own property', () => {
    const proto = { xtzApi: { spurious: true } };
    const component = Object.create(proto);
    const tree = host([{ __c: component }]);

    const result = findXtzApiFromHost(tree);

    expect(result.ok).toBe(false);
  });

  it('does not loop forever on a cyclic vnode graph', () => {
    const cyclic: FakeVNode = {};
    cyclic.__k = [cyclic];
    const tree = host([cyclic]);

    const result = findXtzApiFromHost(tree);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      // Exactly one vnode is visited before the cycle guard stops re-entry — proof it terminated,
      // not just that it happened to return.
      expect(result.visitedCount).toBe(1);
    }
  });
});
