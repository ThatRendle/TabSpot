import { describe, expect, it } from 'vitest';
import {
  findPreactRoots,
  findXtzApi,
  findXtzApiFromHost,
} from './find-xtz-api.ts';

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

describe('findPreactRoots', () => {
  it('returns nothing when no element carries an own __k', () => {
    const roots = findPreactRoots([
      { tagName: 'DIV' },
      { tagName: 'SPAN' },
      null,
      'not an element',
    ]);

    expect(roots).toEqual([]);
  });

  it('finds the single element carrying an own __k among many that do not', () => {
    const preactRoot = { __k: [] };

    const roots = findPreactRoots([
      { tagName: 'DIV' },
      preactRoot,
      { tagName: 'SPAN' },
    ]);

    expect(roots).toEqual([preactRoot]);
  });

  it('returns every element carrying an own __k when there is more than one', () => {
    const first = { __k: [] };
    const second = { __k: [] };

    const roots = findPreactRoots([{ tagName: 'DIV' }, first, second]);

    expect(roots).toEqual([first, second]);
  });

  it('ignores __k found on the prototype rather than as an own property', () => {
    const proto = { __k: [] };
    const element = Object.create(proto);

    const roots = findPreactRoots([element]);

    expect(roots).toEqual([]);
  });
});

describe('findXtzApi', () => {
  /** A fake `Document` whose `querySelectorAll('*')` returns the given elements, nothing else used. */
  function fakeDocument(elements: unknown[]): Document {
    return { querySelectorAll: () => elements } as unknown as Document;
  }

  it('fails, diagnostically, when the scan finds no Preact root at all', () => {
    const result = findXtzApi(
      fakeDocument([{ tagName: 'DIV' }, { tagName: 'SPAN' }]),
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('scanned 2 elements');
      expect(result.reason).toContain('none carried an own __k');
    }
  });

  it("finds xtzApi via the scan regardless of the element's tag or class — no selector is consulted", () => {
    // The regression this pins: group 1 recorded a class name (`ug-p`) that turned out to be wrong
    // (`ug-page`) on a later live run, taking a selector-based implementation to zero. The scan does
    // not care what the element is tagged or classed as — only that it carries an own __k.
    const targetXtzApi = { requestPlaybackSecond: () => {} };
    const host = {
      tagName: 'DIV',
      className: 'nothing-like-the-old-selector',
      __k: [{ __c: { xtzApi: targetXtzApi } }],
    };

    const result = findXtzApi(
      fakeDocument([{ tagName: 'SPAN', className: 'unrelated' }, host]),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.xtzApi).toBe(targetXtzApi);
    }
  });

  it('walks every __k-carrying element in turn when there is more than one, until one yields xtzApi', () => {
    const targetXtzApi = { requestPlaybackSecond: () => {} };
    const emptyRoot = { __k: [] }; // carries __k, but no component holds an xtzApi under it
    const realRoot = { __k: [{ __c: { xtzApi: targetXtzApi } }] };

    const result = findXtzApi(fakeDocument([emptyRoot, realRoot]));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.xtzApi).toBe(targetXtzApi);
    }
  });

  it('fails with a diagnostic naming every candidate tried when several __k-carrying elements yield no xtzApi', () => {
    const first = { tagName: 'DIV', __k: [] };
    const second = { tagName: 'SECTION', __k: [] };

    const result = findXtzApi(fakeDocument([first, second]));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('found 2 element(s) carrying __k');
      expect(result.reason).toContain('div');
      expect(result.reason).toContain('section');
    }
  });
});
