import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// SOCO_PERSIST and SOCO_WRANGLER_CONFIG let the isolated browser/E2E run (scripts/e2e.mjs) use a throwaway
// local D1/R2 state directory and its own test-only configuration, so the normal development database and
// configuration never receive test records or test values.
export default defineConfig({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      configPath: process.env.SOCO_WRANGLER_CONFIG || undefined,
      persistState: process.env.SOCO_PERSIST ? { path: process.env.SOCO_PERSIST } : true,
    }),
    reactRouter(),
    tsconfigPaths(),
  ],
});
