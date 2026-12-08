import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, vi } from "vitest";
import { stripeDouble } from "./stripe-double";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  // No test may reach the network: Stripe calls go to the in-memory double, anything else fails loudly.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    if (url.hostname === "api.stripe.com") return stripeDouble.fetch(url, init ?? {});
    return Promise.reject(new Error(`Unexpected network call in tests: ${url.origin}`));
  });
});
