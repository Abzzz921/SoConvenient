import { createRequestHandler } from "react-router";
import { handleApi, runScheduled } from "../app/.server/api";
import { makeCtx } from "../app/.server/auth";
import type { Ctx } from "../app/.server/core";

declare module "react-router" {
  export interface AppLoadContext {
    cloudflare: { env: Env; ctx: ExecutionContext };
    /** Request context (database + signed-in user), resolved once per request. */
    soco: () => Promise<Ctx>;
  }
}

const requestHandler = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "geolocation=(self), camera=(), microphone=(), payment=()",
};

export default {
  async fetch(request, env, ctx) {
    let response = await handleApi(request, env, ctx);
    if (!response) {
      let memo: Promise<Ctx> | undefined;
      response = await requestHandler(request, { cloudflare: { env, ctx }, soco: () => (memo ??= makeCtx(request, env, ctx)) });
    }
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
    if (new URL(request.url).protocol === "https:") headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  },
} satisfies ExportedHandler<Env>;
