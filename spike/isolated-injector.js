// TabSpot spike — block 1A (task 1.1), path 2 of 2 (isolated half).
//
// This file runs in the ISOLATED world (the default for content scripts): it shares the DOM with
// tabs.ultimate-guitar.com but NOT the page's JS globals — it cannot see anything path 1
// (world: MAIN) or a real page <script> can see. It proves nothing about page-context access on
// its own. Its only job is to inject a real <script src> element pointing at an extension
// resource (injected-script-probe.js, listed in web_accessible_resources); once that element's
// src loads, its contents execute as a genuine page script, in the page's real context.
//
// Whether the injection succeeds depends on the page's Content-Security-Policy (script-src /
// script-src-elem). If UG serves a strict CSP without the extension's origin allow-listed, the
// load event below will not fire and the error event will, which is itself the answer for path 2.
//
// Throwaway spike code — deleted at the end of group 1 (openspec/changes/add-spotify-playalong).
// Observes only: no attempt to control, mute, or seek anything (ADR-0002).

(function () {
  const PREFIX = "[TabSpot-spike]";
  const PATH = "INJECTED-SCRIPT (isolated content script side)";

  console.log(
    `${PREFIX} path=${PATH} isolated content script is running (this world cannot see page JS globals). ` +
      `Attempting to inject <script src> from web_accessible_resources...`
  );

  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("injected-script-probe.js");

  script.addEventListener("load", () => {
    console.log(
      `${PREFIX} path=${PATH} injected <script src> element loaded (no CSP block on this document). ` +
        `Look for further "[TabSpot-spike] path=INJECTED-SCRIPT (page context)" logs above/below — ` +
        `those come from the injected script running for real inside the page.`
    );
    script.remove();
  });

  script.addEventListener("error", (event) => {
    console.error(
      `${PREFIX} path=${PATH} injected <script src> element FAILED to load — most likely blocked by ` +
        `the page's Content-Security-Policy (script-src / script-src-elem). Check the console for a ` +
        `separate "Refused to load the script..." CSP violation message, and the Network tab's ` +
        `response headers on the main document request for the exact policy.`,
      event
    );
  });

  (document.head || document.documentElement).appendChild(script);
})();
