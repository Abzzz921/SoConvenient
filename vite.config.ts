import { reactRouter } from "@react-router/dev/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// SOCO_PERSIST lets isolated browser/E2E runs use a throwaway local D1/R2 state
// directory so the normal development database never receives test records.
export default defineConfig({
  plugins: [
    cloudflare({
      viteEnvironment: { name: "ssr" },
      persistState: process.env.SOCO_PERSIST ? { path: process.env.SOCO_PERSIST } : true,
    }),
    reactRouter(),
    tsconfigPaths(),
  ],
});
