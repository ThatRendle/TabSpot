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
  hooks: {
    // Block 3E, M7: `entrypoints/load-recorder.content.ts` is a DEV-only investigative probe
    // (`import.meta.env.DEV`-guarded at runtime), but WXT still registers every content-script
    // entrypoint it finds into the production manifest regardless of that guard — a 367-byte
    // no-op `main(){}` is not the same as "not injected". Dropping it here, declaratively, before
    // WXT resolves entrypoints, means the production manifest carries no second `content_scripts`
    // entry at all, rather than an inert one. `wxt.config.mode` is `'production'` for `wxt build`/
    // `wxt zip` and `'development'` for `wxt dev`; this only ever removes the recorder, never
    // `content.ts`.
    'entrypoints:found': (wxt, entrypoints) => {
      if (wxt.config.mode !== 'production') {
        return;
      }
      const index = entrypoints.findIndex(
        (entry) => entry.name === 'load-recorder',
      );
      if (index !== -1) {
        entrypoints.splice(index, 1);
      }
    },
  },
});
