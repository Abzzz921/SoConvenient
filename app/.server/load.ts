// Helpers for route loaders: resolve the request context and enforce access before any data is read.
import { data, redirect, type AppLoadContext } from "react-router";
import { normalisePostcode } from "~/shared/format";
import { AppError, can, type Capability, type Ctx, type SessionUser } from "./core";

type Args = { request: Request; context: AppLoadContext };
export type UserCtx = Ctx & { user: SessionUser };

export const ctxOf = (args: Args): Promise<Ctx> => args.context.soco();

export async function userCtx(args: Args): Promise<UserCtx> {
  const ctx = await ctxOf(args);
  if (!ctx.user) {
    const url = new URL(args.request.url);
    throw redirect(`/signin?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  return ctx as UserCtx;
}

export async function staffCtx(args: Args, cap: Capability = "staff"): Promise<UserCtx> {
  const ctx = await userCtx(args);
  // 404 rather than 403: non-staff are not told the admin area exists.
  if (!can(ctx.user, "staff")) throw data({ message: "Not found." }, { status: 404 });
  if (!can(ctx.user, cap)) throw data({ message: "You don't have permission to view this." }, { status: 403 });
  return ctx;
}

/** Run a server query, turning expected application errors into HTTP error responses for the error boundary. */
export async function q<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (e) {
    if (e instanceof AppError) throw data({ message: e.message }, { status: e.status });
    throw e;
  }
}

export const param = (url: URL | string, name: string): string | null => {
  const v = (typeof url === "string" ? new URL(url) : url).searchParams.get(name);
  return v && v.trim() ? v.trim().slice(0, 200) : null;
};
/** The postcode a visitor last gave us, kept in a first-party cookie (set in the browser) so they choose their area once. */
export function areaOf(request: Request): string | null {
  const raw = /(?:^|;\s*)sc_area=([^;]+)/.exec(request.headers.get("Cookie") ?? "")?.[1];
  if (!raw) return null;
  try { return normalisePostcode(decodeURIComponent(raw))?.postcode ?? null; } catch { return null; }
}

export const pageParam = (url: URL): number => Math.max(1, Math.min(10000, Number(url.searchParams.get("page")) || 1));
