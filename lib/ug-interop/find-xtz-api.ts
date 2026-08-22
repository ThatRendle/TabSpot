/**
 * Locates UG's `xtzApi` object by scanning the page for a Preact root and walking its vnode tree,
 * mirroring the *method* group 1 used, not the specific details it happened to record on one session.
 *
 * **Why a scan and not a selector.** Group 1's DEVLOG entry named a CSS selector,
 * `div.js-page.js-global-wrapper.ug-p`, as shorthand for what its scan found that day. 3B hard-coded
 * that string as the primary mechanism — and a later live run found the real class is `ug-page`, not
 * `ug-p`, taking the whole module to zero on a one-character transcription error. The actual
 * measurement was never "the class is `ug-p`"; it was "scanning every element for an own `__k`
 * finds exactly one hit". Scanning is cheap enough on a call made once per `attach()` that a selector
 * fast path isn't worth the risk of silently going stale again — so this module scans, unconditionally,
 * every time.
 *
 * **Why the walk accepts `__k` as either a single vnode or an array, at every level.** The scan fix
 * above still failed live: `host.__k is not an array`. A DOM node's `__k` (`_children`) holds the
 * single root vnode rendered into it; a *vnode*'s `__k` is the array of its child vnodes. Group 1's
 * write-up ("from `host.__k`, DFS the vnode tree following `vnode.__k`") blurred the two shapes under
 * one name, and the first implementation took only the array reading. A live diagnostic then
 * confirmed the rest of the mechanism is intact once the walk accepts both shapes: 3446 vnodes
 * visited, exactly one hit, class `ji`, 20 own members, `_xtzMainWasmModule` present — the same class
 * and member count group 1 originally recorded. **The fix normalises `__k` at every level it's read,
 * not just at the host** — hard-coding "the host is special, children are always arrays" would have
 * been the same kind of over-fit one level down, and Preact can put `null`/`undefined` holes in an
 * actual children array, which this walk also has to skip rather than treat as a failure.
 *
 * **UG is Preact, not React** — `preact/compat` makes the bundled source read like React
 * (`class extends i.Component`), but React's own markers (`__reactFiber$*`, `[data-reactroot]`,
 * `window.__REACT_DEVTOOLS_GLOBAL_HOOK__`) are all absent on the live page. The walk below follows
 * Preact's mangled internals instead: `__k` (children) and `__c` (component instance).
 *
 * **Reachability, considered and not just assumed.** This walk only ever follows `__k` forward. A
 * live vnode also carries `__c` (component instance — read, never descended into as a branch) and,
 * per a live diagnostic, `__` (Preact's own parent link) and `__v` (on a *vnode*, Preact's `_original`
 * — a clone/id marker, not a back-reference; the component-to-vnode back-reference is a *component's*
 * own `__v`, a different object). Neither `__` nor either `__v` is a *forward* link to a subtree the
 * `__k` descent wouldn't already reach: `__` points toward the root, not away from it, and a
 * component's `__v` points back to its own vnode, already visited on the way down. Preact's render
 * tree has exactly one kind of forward edge — children — so an exhaustive `__k` descent from the root
 * already covers everything rendered under it; this is a property of Preact's own (well-documented,
 * third-party, not UG-authored) internal model, not a UG-specific detail liable to have been
 * mis-recorded the way the selector and the `__k` shape were. It is consistent with the measured
 * visit counts (3446 visited, matching a plain children-only descent), but has not been independently
 * confirmed live by, say, trying to walk via `__` and seeing whether it reaches anything `__k` didn't.
 * (This paragraph states the Preact field mapping from general knowledge of the library, not from a
 * live measurement of this specific page — treat any of it as worth re-checking, not as gospel.)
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
 * A short, diagnostic label for a `__k` value's shape — used only in failure `reason`s, so a third
 * shape neither array nor single-vnode (a genuine "we don't recognise this" case, not merely "no
 * children") names itself instead of silently normalising to zero children with no clue why.
 */
function describeShape(value: unknown): string {
  if (value === undefined) {
    return 'undefined';
  }
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `an array of length ${value.length}`;
  }
  if (isObject(value)) {
    return `an object (keys: ${Object.keys(value).slice(0, 8).join(', ') || 'none'})`;
  }
  return `a ${typeof value} (${String(value)})`;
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
 * Normalises a `__k` value into the list of child vnodes it represents, regardless of which of
 * Preact's two shapes it's in: a DOM node's `__k` is a single vnode, a vnode's `__k` is an array of
 * vnodes (with possible `null`/`undefined` holes for removed children). Both `null` and `undefined`
 * (no children) normalise to an empty list. Applied at every level of the walk, not only at the host,
 * so the same ambiguity recurring elsewhere in the tree doesn't reproduce the original failure one
 * level down.
 */
function childVNodes(k: unknown): readonly unknown[] {
  if (Array.isArray(k)) {
    return k.filter((child) => child !== null && child !== undefined);
  }
  if (isObject(k)) {
    return [k];
  }
  return [];
}

/**
 * DFS over a Preact vnode's children (`__k`, normalised via `childVNodes`), checking each child's
 * component instance (`__c`) for an *own* `xtzApi` property before recursing further. Guarded against
 * cycles with `visited` — group 1 flagged this as necessary on a tree this size, even though Preact's
 * own tree should be acyclic.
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

    const found = walk(childVNodes(vnode.__k), visited, budget);
    if (found) {
      return found;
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

  const visited = new Set<object>([host]);
  let xtzApi: object | undefined;
  try {
    xtzApi = walk(childVNodes(host.__k), visited, budget);
  } catch (error) {
    if (error instanceof RangeError) {
      // The walk recurses once per tree level; group 1's tree bottoms out around 3446 vnodes total,
      // far short of the call-stack depth (~5000, measured) that trips this — but a boundary this
      // module owns must report a failure, not let one escape as a thrown exception.
      return {
        ok: false,
        reason: `walk under ${describeElement(host)} exceeded the call stack depth after visiting ${budget.count} vnodes — the tree may be far deeper than previously measured, or contains a cycle the visited-set guard didn't catch`,
        visitedCount: budget.count,
      };
    }
    throw error;
  }
  if (xtzApi === undefined) {
    const shapeNote =
      budget.count === 0 ? ` (host.__k was ${describeShape(host.__k)})` : '';
    return {
      ok: false,
      reason: `walked ${budget.count} vnodes under ${describeElement(host)}; no component held an own xtzApi property${shapeNote}`,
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
 * Group 1 and two later live runs each found exactly one such element — but that is three
 * observations, not a guarantee UG will never render a second Preact root. If more than one candidate
 * is found, every one is walked in turn and the first to yield an `xtzApi` wins; if none do, the
 * failure names every candidate tried, not just "not found" — that diagnostic quality is what turned
 * both the `ug-p`/`ug-page` mismatch and the `__k` shape mismatch into fast live diagnoses instead of
 * lost sessions, and it must survive whatever the next failure mode is.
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
