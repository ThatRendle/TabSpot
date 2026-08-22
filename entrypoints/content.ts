export default defineContentScript({
  matches: ['https://tabs.ultimate-guitar.com/*'],
  main() {
    // Proves the content script fires on a real UG tab page. Replaced by
    // real UG interop starting in group 3 — see the change's scope fence.
    console.log('[TabSpot] content script loaded');
  },
});
