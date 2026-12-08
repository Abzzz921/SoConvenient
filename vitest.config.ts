import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

// Tests run inside the Workers runtime against a throwaway in-memory D1 database and R2 bucket.
// They never touch the development database, and all Stripe traffic goes to an isolated test double.
export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.resolve("migrations"));
  return {
    plugins: [
      tsconfigPaths(),
      cloudflareTest({
        miniflare: {
          compatibilityDate: "2026-08-01",
          compatibilityFlags: ["nodejs_compat"],
          d1Databases: ["DB"],
          r2Buckets: ["BUCKET"],
          bindings: {
            TEST_MIGRATIONS: migrations,
            APP_ENV: "test",
            POSTCODE_LOOKUP_URL: "",
            STRIPE_SECRET_KEY: "sk_test_isolated_double",
            STRIPE_WEBHOOK_SECRET: "whsec_isolated_double",
          },
        },
      }),
    ],
    test: { include: ["tests/**/*.test.ts"], setupFiles: ["tests/setup.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
  };
});
