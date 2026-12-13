// Accounts and sessions. Passwords: PBKDF2-HMAC-SHA256 via WebCrypto with a per-user salt.
// Sessions: random 256-bit token in an HttpOnly cookie; only its SHA-256 is stored.
import { AppError, all, audit, bad, newId, one, randomToken, rateLimit, run, sha256Hex, stmt, type Ctx, type ProfileStatus, type SessionUser, type StaffRole } from "./core";
import { sendEmail } from "./email";
import { emailConfigured } from "./settings";

const COOKIE = "sc_session";
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100_000; // maximum supported by the Workers runtime
const DAY = 86_400_000;

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iter, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2-sha256" || !iter || !salt || !hash) return false;
  const expected = unb64(hash);
  const actual = await pbkdf2(password, unb64(salt), Number(iter));
  if (expected.length !== actual.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ actual[i];
  return diff === 0;
}
// Verified against when the email is unknown so response time does not reveal which emails exist.
const DUMMY_HASH = `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64(new Uint8Array(16))}$${b64(new Uint8Array(32))}`;

export function validatePassword(password: string): void {
  if (password.length < 10) throw bad("Choose a password with at least 10 characters.", { password: "At least 10 characters." });
  if (password.length > 200) throw bad("Password is too long.", { password: "At most 200 characters." });
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
function cookieHeader(request: Request, value: string, maxAgeSeconds: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export async function loadUser(db: D1Database, userId: string): Promise<SessionUser | null> {
  const row = await one<{ id: string; email: string; name: string; status: string; email_verified_at: number | null; roles: string | null; provider: ProfileStatus | null; driver: ProfileStatus | null }>(
    db,
    `SELECT u.id, u.email, u.name, u.status, u.email_verified_at,
      (SELECT group_concat(role) FROM user_roles r WHERE r.user_id = u.id) AS roles,
      (SELECT status FROM provider_profiles p WHERE p.user_id = u.id) AS provider,
      (SELECT status FROM driver_profiles d WHERE d.user_id = u.id) AS driver
     FROM users u WHERE u.id = ?`,
    userId,
  );
  if (!row || row.status !== "active") return null;
  return {
    id: row.id, email: row.email, name: row.name,
    roles: (row.roles ? row.roles.split(",") : []) as StaffRole[],
    provider: row.provider, driver: row.driver, emailVerified: row.email_verified_at != null,
  };
}

/** Build the per-request context, resolving the signed-in user from the session cookie. */
export async function makeCtx(request: Request, env: Env, exec?: { waitUntil(p: Promise<unknown>): void }): Promise<Ctx> {
  const now = Date.now();
  const url = new URL(request.url);
  const ctx: Ctx = {
    env, db: env.DB, user: null, now,
    origin: env.APP_URL || url.origin,
    ip: request.headers.get("CF-Connecting-IP") || "local",
    waitUntil: (p) => (exec ? exec.waitUntil(p) : void p.catch(() => {})),
  };
  const token = readCookie(request, COOKIE);
  if (token) {
    const session = await one<{ user_id: string }>(
      env.DB,
      "SELECT user_id FROM sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?",
      await sha256Hex(token), now,
    );
    if (session) ctx.user = await loadUser(env.DB, session.user_id);
  }
  return ctx;
}

async function startSession(ctx: Ctx, request: Request, userId: string): Promise<string> {
  const token = randomToken();
  await run(ctx.db, "INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?,?,?,?)", await sha256Hex(token), userId, ctx.now, ctx.now + SESSION_DAYS * DAY);
  return cookieHeader(request, token, SESSION_DAYS * 86400);
}

async function issueToken(ctx: Ctx, purpose: "verify" | "reset", userId: string, email: string, minutes: number): Promise<string> {
  const token = randomToken();
  await run(
    ctx.db,
    "INSERT INTO auth_tokens (id, purpose, user_id, email, expires_at, created_at) VALUES (?,?,?,?,?,?)",
    await sha256Hex(token), purpose, userId, email, ctx.now + minutes * 60_000, ctx.now,
  );
  return token;
}

async function sendVerification(ctx: Ctx, userId: string, email: string): Promise<boolean> {
  if (!emailConfigured(ctx.env)) return false;
  const token = await issueToken(ctx, "verify", userId, email, 60 * 24);
  const res = await sendEmail(ctx, email, "Confirm your SoConvenient email", `Confirm your email address by opening this link:\n\n${ctx.origin}/verify/${token}\n\nThe link expires in 24 hours. If you didn't create an account you can ignore this message.`);
  return res.sent;
}

export interface RegisterInput {
  email: string;
  password: string;
  name: string;
  phone: string | null;
  account_type: "individual" | "business";
  business_name: string | null;
}

export async function register(ctx: Ctx, request: Request, input: RegisterInput) {
  await rateLimit(ctx, `register:${ctx.ip}`, 10, 3600);
  validatePassword(input.password);
  if (input.account_type === "business" && !input.business_name) throw bad("Enter your business name.", { business_name: "Required for business accounts." });
  const id = newId("usr");
  const hash = await hashPassword(input.password);
  try {
    await run(
      ctx.db,
      "INSERT INTO users (id, email, password_hash, name, phone, account_type, business_name, created_at) VALUES (?,?,?,?,?,?,?,?)",
      id, input.email.toLowerCase(), hash, input.name, input.phone, input.account_type, input.account_type === "business" ? input.business_name : null, ctx.now,
    );
  } catch (e) {
    if (String(e).includes("UNIQUE")) throw new AppError(409, "An account with this email already exists. Try signing in instead.", { email: "Already registered." });
    throw e;
  }
  const verificationSent = await sendVerification(ctx, id, input.email.toLowerCase());
  return { cookie: await startSession(ctx, request, id), data: { userId: id, verificationSent } };
}

export async function login(ctx: Ctx, request: Request, input: { email: string; password: string }) {
  const email = input.email.toLowerCase();
  await rateLimit(ctx, `login:ip:${ctx.ip}`, 30, 900);
  await rateLimit(ctx, `login:email:${email}`, 8, 900);
  const user = await one<{ id: string; password_hash: string; status: string }>(ctx.db, "SELECT id, password_hash, status FROM users WHERE email = ?", email);
  const ok = await verifyPassword(input.password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new AppError(401, "Incorrect email or password.");
  if (user.status !== "active") throw new AppError(403, "This account has been suspended. Contact support if you think this is a mistake.");
  return { cookie: await startSession(ctx, request, user.id), data: { userId: user.id } };
}

export async function logout(ctx: Ctx, request: Request) {
  const token = readCookie(request, COOKIE);
  if (token) await run(ctx.db, "UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", ctx.now, await sha256Hex(token));
  return { cookie: cookieHeader(request, "", 0), data: {} };
}

export const revokeSessionsStmt = (ctx: Ctx, userId: string) =>
  stmt(ctx.db, "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", ctx.now, userId);

export async function changePassword(ctx: Ctx, request: Request, input: { current: string; password: string }) {
  const user = ctx.user!;
  await rateLimit(ctx, `pw:${user.id}`, 8, 900);
  const row = await one<{ password_hash: string }>(ctx.db, "SELECT password_hash FROM users WHERE id = ?", user.id);
  if (!row || !(await verifyPassword(input.current, row.password_hash))) throw bad("Your current password is incorrect.", { current: "Incorrect password." });
  validatePassword(input.password);
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(input.password), user.id),
    revokeSessionsStmt(ctx, user.id),
  ]);
  return { cookie: await startSession(ctx, request, user.id), data: {} };
}

/** Always answers identically so the form cannot be used to discover registered emails. */
export async function requestPasswordReset(ctx: Ctx, input: { email: string }) {
  if (!emailConfigured(ctx.env)) throw new AppError(503, "Password recovery by email isn't available yet. Please contact support.");
  const email = input.email.toLowerCase();
  await rateLimit(ctx, `reset:ip:${ctx.ip}`, 10, 3600);
  await rateLimit(ctx, `reset:email:${email}`, 3, 3600);
  const user = await one<{ id: string; status: string }>(ctx.db, "SELECT id, status FROM users WHERE email = ?", email);
  if (user && user.status === "active") {
    const token = await issueToken(ctx, "reset", user.id, email, 30);
    await sendEmail(ctx, email, "Reset your SoConvenient password", `Someone asked to reset the password for this account. Open this link to choose a new one:\n\n${ctx.origin}/reset/${token}\n\nThe link expires in 30 minutes and can be used once. If this wasn't you, ignore this message.`);
  }
  return {};
}

/** Marks an account created by staff whose owner hasn't chosen a password yet. It can never match a password. */
export const INVITED = "invited";

/**
 * Email a one-time link (valid for 7 days) that lets the owner of a staff-created account choose their password.
 * Reports truthfully whether it was sent; nothing is sent when email isn't configured.
 */
export async function sendInvitation(ctx: Ctx, userId: string, email: string, name: string): Promise<{ sent: boolean; reason?: string }> {
  if (!emailConfigured(ctx.env)) return { sent: false, reason: "Email sending isn't configured." };
  const token = await issueToken(ctx, "reset", userId, email, 7 * 24 * 60);
  return sendEmail(ctx, email, "You've been invited to SoConvenient",
    `Hello ${name},\n\nSoConvenient has set up a service provider account for you. Open this link to choose your password and finish your profile:\n\n${ctx.origin}/reset/${token}\n\nThe link expires in 7 days and can be used once. If you weren't expecting this, you can ignore this message.`);
}

async function consumeToken(ctx: Ctx, token: string, purpose: "verify" | "reset" | "bootstrap") {
  const id = await sha256Hex(token);
  const row = await one<{ user_id: string | null; email: string | null }>(
    ctx.db,
    "UPDATE auth_tokens SET used_at = ? WHERE id = ? AND purpose = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id, email",
    ctx.now, id, purpose, ctx.now,
  );
  if (!row) throw bad("This link is invalid or has expired.");
  return row;
}

export async function resetPassword(ctx: Ctx, request: Request, input: { token: string; password: string }) {
  await rateLimit(ctx, `resetuse:${ctx.ip}`, 20, 3600);
  validatePassword(input.password);
  const row = await consumeToken(ctx, input.token, "reset");
  await ctx.db.batch([
    stmt(ctx.db, "UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?", await hashPassword(input.password), ctx.now, row.user_id),
    revokeSessionsStmt(ctx, row.user_id!),
  ]);
  return { cookie: await startSession(ctx, request, row.user_id!), data: {} };
}

export async function verifyEmail(ctx: Ctx, token: string): Promise<boolean> {
  try {
    const row = await consumeToken(ctx, token, "verify");
    await run(ctx.db, "UPDATE users SET email_verified_at = ? WHERE id = ? AND email = ?", ctx.now, row.user_id, row.email);
    return true;
  } catch {
    return false;
  }
}

export async function resendVerification(ctx: Ctx) {
  const user = ctx.user!;
  if (user.emailVerified) return { sent: false, reason: "Your email is already confirmed." };
  if (!emailConfigured(ctx.env)) throw new AppError(503, "Email confirmation isn't available yet.");
  await rateLimit(ctx, `verify:${user.id}`, 3, 3600);
  const sent = await sendVerification(ctx, user.id, user.email);
  if (!sent) throw new AppError(502, "We couldn't send the email. Please try again later.");
  return { sent: true };
}

/** Is this bootstrap token currently valid? Used to render the one-time admin set-up page. */
export async function bootstrapTokenEmail(ctx: Ctx, token: string): Promise<string | null> {
  const row = await one<{ email: string }>(
    ctx.db,
    "SELECT email FROM auth_tokens WHERE id = ? AND purpose = 'bootstrap' AND used_at IS NULL AND expires_at > ?",
    await sha256Hex(token), ctx.now,
  );
  return row?.email ?? null;
}

/**
 * Complete first-admin provisioning. The token is created out-of-band by `npm run admin:create`
 * (which needs Wrangler access to the database), expires quickly and works once.
 */
export async function completeBootstrap(ctx: Ctx, request: Request, input: { token: string; name: string; password: string }) {
  await rateLimit(ctx, `bootstrap:${ctx.ip}`, 10, 3600);
  validatePassword(input.password);
  const row = await consumeToken(ctx, input.token, "bootstrap");
  const email = row.email!.toLowerCase();
  const hash = await hashPassword(input.password);
  let user = await one<{ id: string }>(ctx.db, "SELECT id FROM users WHERE email = ?", email);
  if (user) {
    await ctx.db.batch([
      stmt(ctx.db, "UPDATE users SET password_hash = ?, name = ?, status = 'active' WHERE id = ?", hash, input.name, user.id),
      revokeSessionsStmt(ctx, user.id),
    ]);
  } else {
    user = { id: newId("usr") };
    await run(ctx.db, "INSERT INTO users (id, email, password_hash, name, created_at) VALUES (?,?,?,?,?)", user.id, email, hash, input.name, ctx.now);
  }
  await run(ctx.db, "INSERT OR IGNORE INTO user_roles (user_id, role, granted_by, created_at) VALUES (?,?,NULL,?)", user.id, "admin", ctx.now);
  ctx.user = await loadUser(ctx.db, user.id);
  await audit(ctx, "admin.bootstrap", "user", user.id, "First-admin provisioning via one-time CLI token");
  return { cookie: await startSession(ctx, request, user.id), data: {} };
}

export async function updateProfile(ctx: Ctx, input: { name: string; phone: string | null; account_type: "individual" | "business"; business_name: string | null }) {
  if (input.account_type === "business" && !input.business_name) throw bad("Enter your business name.", { business_name: "Required for business accounts." });
  await run(
    ctx.db, "UPDATE users SET name = ?, phone = ?, account_type = ?, business_name = ? WHERE id = ?",
    input.name, input.phone, input.account_type, input.account_type === "business" ? input.business_name : null, ctx.user!.id,
  );
  return {};
}

export async function listSessions(ctx: Ctx) {
  return all<{ created_at: number; expires_at: number }>(ctx.db, "SELECT created_at, expires_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 20", ctx.user!.id, ctx.now);
}

/** Sign out everywhere, then start a fresh session for this device. */
export async function revokeOtherSessions(ctx: Ctx, request: Request) {
  await revokeSessionsStmt(ctx, ctx.user!.id).run();
  return { cookie: await startSession(ctx, request, ctx.user!.id), data: {} };
}
