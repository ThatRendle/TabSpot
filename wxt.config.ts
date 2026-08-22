import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  manifestVersion: 3,
  manifest: {
    name: 'TabSpot',
    description:
      'Plays a Spotify recording in time with an interactive Ultimate Guitar Pro tab.',
  },
  // `pnpm dev` must not launch its own signed-out browser profile: 2.3 verifies
  // against a live UG Pro tab, which only exists in the Product Owner's own
  // Chrome Dev profile. `wxt` builds and watches `.output/chrome-mv3-dev/` for
  // manual load-unpacked instead.
  webExt: {
    disabled: true,
  },
});
