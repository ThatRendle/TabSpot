import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

// WXT's auto-imports and path aliases (`@/…`) need this plugin to resolve under Vitest — see
// DEVLOG.md reviewer finding N3.
export default defineConfig({
  plugins: [WxtVitest()],
});
