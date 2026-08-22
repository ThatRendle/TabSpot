import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifestVersion: 3,
  manifest: {
    name: 'TabSpot',
    description:
      'Plays a Spotify recording in time with an interactive Ultimate Guitar Pro tab.',
    // `entrypoints/content.ts` runs with `world: 'MAIN'` (Chrome 111+): 3B's hooks (`xtz-hooks.ts`)
    // wrap live properties on UG's own `_xtzMainWasmModule` object, which only exists as a real
    // object reference in the page's own JS context — an isolated-world content script cannot reach
    // it. Group 1 measured a second route to that same context, an injected `<script src>` (UG's CSP
    // is `frame-ancestors` only, so it isn't blocked); `world: 'MAIN'` was chosen over it because it
    // needs no injection-timing race against UG's own script and leaves no extra `<script>` tag
    // visible in the page — not because it is the only way to reach page context. The real cost of
    // this choice: `world: 'MAIN'` has no `chrome.*` at all, unlike the injected-script route, which
    // would have kept `chrome.*` reachable from the isolated half of a two-script split. See
    // design.md decision 5 for what that costs group 4/5 (`chrome.storage.local`, OAuth token
    // handling) — this content script cannot reach either.
    // TabSpot is built for one person on one machine on a current Chrome Dev, so gating on 111+
    // costs nothing here; declaring it keeps the manifest honest about what the extension needs.
    minimum_chrome_version: '111',
  },
  // `pnpm dev` must not launch its own signed-out browser profile: 2.3 verifies
  // against a live UG Pro tab, which only exists in the Product Owner's own
  // Chrome Dev profile. `wxt` builds and watches `.output/chrome-mv3-dev/` for
  // manual load-unpacked instead.
  webExt: {
    disabled: true,
  },
});
