// TabSpot spike — block 1A (task 1.1), path 2 of 2 (page-context half).
//
// This file is NOT registered as a content script. It is loaded by isolated-injector.js via a
// real <script src="chrome-extension://.../injected-script-probe.js"> element appended to the
// page, and is declared in manifest.json's web_accessible_resources so the browser will serve it
// to the page. If this code runs at all, it is executing as a genuine page script — sharing
// tabs.ultimate-guitar.com's real `window` — which is the thing path 2 sets out to prove.
//
// Throwaway spike code — deleted at the end of group 1 (openspec/changes/add-spotify-playalong).
// Observes only: no attempt to control, mute, or seek anything (ADR-0002).

(function () {
  const PREFIX = "[TabSpot-spike]";
  const PATH = "INJECTED-SCRIPT (page context)";

  try {
    console.log(
      `${PREFIX} path=${PATH} is running for real inside the page. location=${location.href}`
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

    // Same clean-iframe diff trick as main-world-probe.js — see that file's comment for why.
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
            "request for an HTTP Content-Security-Policy header)"
    );
  } catch (error) {
    console.error(`${PREFIX} path=${PATH} probe failed:`, error);
  }
})();
