/**
 * Locates UG's `xtzApi` object by walking the Preact vnode tree, mirroring the walk measured live in
 * group 1 (DEVLOG.md, group 3 opening brief): 8545 vnodes visited, exactly one hit.
 *
 * **UG is Preact, not React** — `preact/compat` makes the bundled source read like React
 * (`class extends i.Component`), but React's own markers (`__reactFiber$*`, `[data-reactroot]`,
 * `window.__REACT_DEVTOOLS_GLOBAL_HOOK__`) are all absent on the live page. The walk below follows
 * Preact's mangled internals instead: `__k` (children) and `__c` (component instance).
 *
 * This is the UG interop boundary: everything past this file's exports treats `xtzApi` as an opaque
 * `object` and narrows individual members on demand (see `xtz-hooks.ts`), never as a typed shape this
 * module invents.
 */

export const UG_HOST_SELECTOR = 'div.js-page.js-global-wrapper.ug-p';

export type FindXtzApiResult =
  | {
      readonly ok: true;
      readonly xtzApi: object;
      readonly visitedCount: number;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly visitedCount: number;
    };

function hasOwn(target: object, key: string): boolean {
  return Object.hasOwn(target, key);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * DFS over a Preact vnode's children (`__k`), checking each child's component instance (`__c`) for
 * an *own* `xtzApi` property before recursing further. Guarded against cycles with `visited` — group
 * 1 flagged this as necessary on a tree this size, even though Preact's own tree should be acyclic.
 */
function walk(
  vnodes: readonly unknown[],
  visited: Set<object>,
  budget: { count: number },
): object | undefined {
  for (const vnode of vnodes) {
    if (!isObject(vnode) || visited.has(vnode)) {
      continue;
    }
    visited.add(vnode);
    budget.count += 1;

    const component = vnode.__c;
    if (isObject(component) && hasOwn(component, 'xtzApi')) {
      const xtzApi = component.xtzApi;
      if (isObject(xtzApi)) {
        return xtzApi;
      }
    }

    const children = vnode.__k;
    if (Array.isArray(children)) {
      const found = walk(children, visited, budget);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

/**
 * Walks from the host element found at `UG_HOST_SELECTOR` — the only element on the page carrying
 * `__k`, per group 1's measurement.
 */
export function findXtzApi(document: Document): FindXtzApiResult {
  const host = document.querySelector(UG_HOST_SELECTOR);
  if (host === null) {
    return {
      ok: false,
      reason: `no element matched ${UG_HOST_SELECTOR}`,
      visitedCount: 0,
    };
  }
  return findXtzApiFromHost(host);
}

/** Exposed separately so tests can walk a synthetic Preact-shaped object without a real `Document`. */
export function findXtzApiFromHost(host: unknown): FindXtzApiResult {
  const budget = { count: 0 };

  if (!isObject(host)) {
    return {
      ok: false,
      reason: 'host element is not an object',
      visitedCount: 0,
    };
  }
  if (!hasOwn(host, '__k')) {
    return {
      ok: false,
      reason:
        'host element has no __k (Preact children) — not the Preact root, or UG changed shape',
      visitedCount: 0,
    };
  }

  const children = host.__k;
  if (!Array.isArray(children)) {
    return { ok: false, reason: 'host.__k is not an array', visitedCount: 0 };
  }

  const visited = new Set<object>([host]);
  const xtzApi = walk(children, visited, budget);
  if (xtzApi === undefined) {
    return {
      ok: false,
      reason: `walked ${budget.count} vnodes; no component held an own xtzApi property`,
      visitedCount: budget.count,
    };
  }
  return { ok: true, xtzApi, visitedCount: budget.count };
}
