/**
 * Locates UG's `xtzApi` object by scanning the page for a Preact root and walking its vnode tree,
 * mirroring the *method* group 1 used, not the specific selector it happened to record.
 *
 * **Why a scan and not a selector.** Group 1's DEVLOG entry named a CSS selector,
 * `div.js-page.js-global-wrapper.ug-p`, as shorthand for what its scan found that day. 3B hard-coded
 * that string as the primary mechanism — and a later live run found the real class is `ug-page`, not
 * `ug-p`, taking the whole module to zero on a one-character transcription error. The actual
 * measurement was never "the class is `ug-p`"; it was "scanning every element for an own `__k`
 * finds exactly one hit" (8545 vnodes under it, group 1; 1429 elements scanned, 1 hit, a later live
 * run). Scanning is cheap enough on a call made once per `attach()` that a selector fast path isn't
 * worth the risk of silently going stale again — so this module scans, unconditionally, every time.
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
 * A short, diagnostic label for an element — used only in failure `reason`s, so a live run's report
 * names what was actually tried instead of just "not found". Never throws on an element shape this
 * module doesn't otherwise assume.
 */
function describeElement(element: unknown): string {
  if (!isObject(element)) {
    return String(element);
  }
  const tagName =
    typeof element.tagName === 'string'
      ? element.tagName.toLowerCase()
      : 'unknown';
  const className =
    typeof element.className === 'string' && element.className.length > 0
      ? `.${element.className.trim().split(/\s+/).join('.')}`
      : '';
  return `${tagName}${className}`;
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
 * Walks from a candidate Preact root (an element carrying an own `__k`), looking for a component
 * whose own `xtzApi` property matches. Exposed separately so tests can walk a synthetic Preact-shaped
 * object directly, without going through a `Document` at all.
 */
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
      reason: 'host element has no __k (Preact children) — not a Preact root',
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
      reason: `walked ${budget.count} vnodes under ${describeElement(host)}; no component held an own xtzApi property`,
      visitedCount: budget.count,
    };
  }
  return { ok: true, xtzApi, visitedCount: budget.count };
}

/**
 * Scans a flat list of candidate elements (e.g. every element on the page) for ones carrying an own
 * `__k`. Pure and independently testable — no `Document` required — so the "how many roots, and
 * what happens with more than one" logic can be tested directly against a synthetic list.
 */
export function findPreactRoots(elements: Iterable<unknown>): object[] {
  const roots: object[] = [];
  for (const element of elements) {
    if (isObject(element) && hasOwn(element, '__k')) {
      roots.push(element);
    }
  }
  return roots;
}

/**
 * Locates `xtzApi` on the live page: scans every element for one carrying an own `__k`, then walks
 * each candidate (in document order) until one yields an `xtzApi`.
 *
 * Group 1 and a later live run each found exactly one such element (8545 vnodes under it; 1429
 * elements scanned, 1 hit) — but that is two observations, not a guarantee UG will never render a
 * second Preact root. If more than one candidate is found, every one is walked in turn and the first
 * to yield an `xtzApi` wins; if none do, the failure names every candidate tried, not just "not
 * found" — that diagnostic quality is what turned the `ug-p`/`ug-page` mismatch into a five-minute
 * live diagnosis instead of a lost session, and it must survive whatever the next failure mode is.
 */
export function findXtzApi(document: Document): FindXtzApiResult {
  const scanned = Array.from(document.querySelectorAll('*'));
  const roots = findPreactRoots(scanned);

  if (roots.length === 0) {
    return {
      ok: false,
      reason: `scanned ${scanned.length} elements; none carried an own __k (Preact children) — UG may not have rendered yet, or has changed its renderer`,
      visitedCount: 0,
    };
  }

  const attempts: string[] = [];
  let totalVisited = 0;
  for (const root of roots) {
    const result = findXtzApiFromHost(root);
    totalVisited += result.visitedCount;
    if (result.ok) {
      return result;
    }
    attempts.push(`${describeElement(root)} (${result.reason})`);
  }

  return {
    ok: false,
    reason: `found ${roots.length} element(s) carrying __k out of ${scanned.length} scanned, but none yielded an xtzApi: ${attempts.join('; ')}`,
    visitedCount: totalVisited,
  };
}
