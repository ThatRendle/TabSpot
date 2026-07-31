// TabSpot spike — block 1A (task 1.1), path 1 of 2.
//
// Registered in manifest.json with "world": "MAIN", so this file executes as if it were the
// page's own <script> tag: it shares tabs.ultimate-guitar.com's real `window`, not an isolated
// copy. If this file's logs appear in the page console, path 1 (world: MAIN) works on this page
// and CSP is irrelevant to it (world: MAIN is not script injection, so script-src does not apply).
//
// Throwaway spike code — deleted at the end of group 1 (openspec/changes/add-spotify-playalong).
// Observes only: no attempt to control, mute, or seek anything (ADR-0002).

(function () {
  const PREFIX = "[TabSpot-spike]";
  const PATH = "MAIN-WORLD (world:MAIN content script)";

  try {
    console.log(
      `${PREFIX} path=${PATH} is running. location=${location.href}`
    );

    // Direct, named proof of page-context reach: UGAPP is a page-only global (confirmed present
    // on a live UG Pro tab) that an isolated-world script cannot see. typeof/Boolean only — never
    // read into UGAPP.store, and never UGAPP.store.user, which carries the account's email, IP,
    // user id and subscription rights.
    console.log(
      `${PREFIX} path=${PATH} PAGE-CONTEXT CHECK: typeof window.UGAPP =`,
      typeof window.UGAPP,
      "| UGAPP.store present:",
      Boolean(window.UGAPP && window.UGAPP.store)
    );

    // Diff this window's own property names against a freshly created, same-origin, blank
    // iframe's window — same browser/version, so its own-property set approximates "standard
    // globals" without needing a hand-maintained allowlist. What's left over is plausibly
    // page-added (UG's own code, or globals injected by other extensions on this tab).
    const iframe = document.createElement("iframe");
    iframe.style.display = "none";
    document.documentElement.appendChild(iframe);
    const baselineKeys = new Set(
      Object.getOwnPropertyNames(iframe.contentWindow)
    );
    document.documentElement.removeChild(iframe);

    const pageKeys = Object.getOwnPropertyNames(window);
    const extraKeys = pageKeys.filter((key) => !baselineKeys.has(key));

    console.log(
      `${PREFIX} path=${PATH} window has ${pageKeys.length} own properties; ` +
        `${extraKeys.length} are not present on a clean blank-iframe window (candidate page-added globals).`
    );

    // Full list first: this is the primary evidence. The filtered "interesting" line below is a
    // convenience scan of it, not a separate result — an empty filter match is not a failure.
    console.log(
      `${PREFIX} path=${PATH} full list of page-added globals:`,
      extraKeys
    );

    const interesting = extraKeys.filter((key) =>
      /player|tab|synth|audio|midi|sound|transport|playback/i.test(key)
    );
    if (interesting.length === 0) {
      console.log(
        `${PREFIX} path=${PATH} page-added globals matching ` +
          "/player|tab|synth|audio|midi|sound|transport|playback/i: none. " +
          "This does NOT mean there is no player — it means nothing on window happens to match " +
          "those names (UG's player may live inside webpack module scope instead). See the full " +
          "list above for what IS on window."
      );
    } else {
      console.log(
        `${PREFIX} path=${PATH} page-added globals matching /player|tab|synth|audio|midi|sound|transport|playback/i:`,
        interesting
      );
    }

    const mediaElements = Array.from(document.querySelectorAll("audio, video"));
    console.log(
      `${PREFIX} path=${PATH} <audio>/<video> elements found: ${mediaElements.length}`,
      mediaElements
    );

    const cspMeta = document.querySelector(
      'meta[http-equiv="Content-Security-Policy"]'
    );
    console.log(
      `${PREFIX} path=${PATH} CSP <meta> tag:`,
      cspMeta
        ? cspMeta.getAttribute("content")
        : "(none present — check the Network tab's response headers on the main document " +
            "request for an HTTP Content-Security-Policy header; a content script cannot read it)"
    );
  } catch (error) {
    console.error(`${PREFIX} path=${PATH} probe failed:`, error);
  }
})();
