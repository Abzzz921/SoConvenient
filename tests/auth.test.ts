import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { handleApi } from "../app/.server/api";
import { sha256Hex } from "../app/.server/core";
import { Client, ORIGIN, anon, row, rows, signUp, staff, uniq } from "./helpers";

describe("accounts and sessions", () => {
  it("registers, stores only a salted hash and signs in", async () => {
    const c = await signUp();
    const u = (await row("SELECT password_hash, email_verified_at FROM users WHERE id = ?", c.userId))!;
    expect(u.password_hash).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(u.password_hash).not.toContain("correct horse");
    expect(u.email_verified_at).toBeNull();
    expect((await c.ctx()).user?.id).toBe(c.userId);
    // The cookie value is never stored; only its SHA-256 is.
    const token = c.cookie.split("=")[1];
    expect(await row("SELECT 1 AS x FROM sessions WHERE id = ?", token)).toBeNull();
    expect(await row("SELECT 1 AS x FROM sessions WHERE id = ?", await sha256Hex(token))).not.toBeNull();
  });

  it("sets a hardened session cookie", async () => {
    const email = `${uniq("c")}@example.test`;
    const res = (await handleApi(new Request(`${ORIGIN}/api/auth.register`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": "10.9.9.1" }, body: JSON.stringify({ email, password: "correct horse battery", name: "Cookie Check" }) }), env))!;
    const cookie = res.headers.get("Set-Cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/");
  });

  it("rejects duplicate emails, weak passwords and malformed input", async () => {
    const c = await signUp();
    const dup = await anon().call("auth.register", { email: c.email.toUpperCase(), password: "correct horse battery", name: "Again" });
    expect(dup.status).toBe(409);
    const weak = await anon().call("auth.register", { email: `${uniq("w")}@example.test`, password: "short", name: "Weak" });
    expect(weak.status).toBe(400);
    expect(weak.error?.fields?.password).toBeTruthy();
    const bad = await anon().call("auth.register", { email: "not-an-email", password: "correct horse battery", name: "" });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.error!.fields!)).toEqual(expect.arrayContaining(["email", "name"]));
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const c = await signUp();
    const wrong = await anon().call("auth.login", { email: c.email, password: "definitely not right" });
    const unknown = await anon().call("auth.login", { email: `${uniq("nobody")}@example.test`, password: "definitely not right" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.error?.message).toBe(unknown.error?.message);
  });

  it("rate limits repeated sign-in attempts for one email", async () => {
    const c = await signUp();
    const attacker = anon();
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await attacker.call("auth.login", { email: c.email, password: `guess number ${i}` })).status);
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses[9]).toBe(429);
    // Even the right password is refused while the limit is active.
    expect((await anon().call("auth.login", { email: c.email, password: "correct horse battery" })).status).toBe(429);
  });

  it("signs out on the server, not just in the browser", async () => {
    const c = await signUp();
    const stolen = c.cookie;
    await c.must("auth.logout");
    expect(c.cookie).toBe("");
    const replay = new Client();
    replay.cookie = stolen;
    expect((await replay.call("profile.update", { name: "X", account_type: "individual" })).status).toBe(401);
  });

  it("changing the password ends every other session", async () => {
    const a = await signUp();
    const b = new Client();
    await b.must("auth.login", { email: a.email, password: "correct horse battery" });
    expect((await a.call("auth.password", { current: "wrong wrong wrong", password: "a brand new passphrase" })).status).toBe(400);
    await a.must("auth.password", { current: "correct horse battery", password: "a brand new passphrase" });
    expect((await b.ctx()).user).toBeNull();
    expect((await a.ctx()).user?.id).toBe(a.userId);
    expect((await anon().call("auth.login", { email: a.email, password: "correct horse battery" })).status).toBe(401);
    expect((await anon().call("auth.login", { email: a.email, password: "a brand new passphrase" })).ok).toBe(true);
  });

  it("fails closed when email delivery is not configured", async () => {
    const c = await signUp();
    const forgot = await anon().call("auth.forgot", { email: c.email });
    expect(forgot.status).toBe(503);
    expect((await c.call("auth.resendVerification")).status).toBe(503);
    expect(await row("SELECT 1 AS x FROM auth_tokens WHERE user_id = ?", c.userId)).toBeNull();
  });

  it("resets a password with a one-time, expiring token", async () => {
    const c = await signUp();
    const token = "reset-token-" + uniq();
    await env.DB.prepare("INSERT INTO auth_tokens (id, purpose, user_id, email, expires_at, created_at) VALUES (?,?,?,?,?,?)").bind(await sha256Hex(token), "reset", c.userId, c.email, Date.now() + 60_000, Date.now()).run();
    expect((await anon().call("auth.reset", { token: "wrong-" + token, password: "another long passphrase" })).status).toBe(400);
    await anon().must("auth.reset", { token, password: "another long passphrase" });
    expect((await c.ctx()).user).toBeNull(); // old sessions revoked
    expect((await anon().call("auth.reset", { token, password: "third long passphrase" })).status).toBe(400); // single use
    const expired = "expired-" + uniq();
    await env.DB.prepare("INSERT INTO auth_tokens (id, purpose, user_id, email, expires_at, created_at) VALUES (?,?,?,?,?,?)").bind(await sha256Hex(expired), "reset", c.userId, c.email, Date.now() - 1, Date.now() - 60_000).run();
    expect((await anon().call("auth.reset", { token: expired, password: "fourth long passphrase" })).status).toBe(400);
  });
});

describe("first administrator provisioning", () => {
  it("has no default admin and no public route to become staff", async () => {
    expect(await rows("SELECT 1 AS x FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.email NOT LIKE '%@example.test'")).toHaveLength(0);
    const c = await signUp();
    const res = await c.call("auth.register", { email: `${uniq("r")}@example.test`, password: "correct horse battery", name: "Sneaky", role: "admin", roles: ["admin"] });
    expect(res.ok).toBe(true);
    expect(await row("SELECT 1 AS x FROM user_roles WHERE user_id = ?", res.data.userId)).toBeNull();
    expect((await c.call("admin.user.role", { user_id: c.userId, role: "admin", grant: true, reason: "self promotion" })).status).toBe(403);
  });

  it("accepts a CLI-issued bootstrap token exactly once", async () => {
    const token = "bootstrap-" + uniq();
    const email = `${uniq("founder")}@example.test`;
    await env.DB.prepare("INSERT INTO auth_tokens (id, purpose, user_id, email, expires_at, created_at) VALUES (?,?,?,?,?,?)").bind(await sha256Hex(token), "bootstrap", null, email, Date.now() + 60_000, Date.now()).run();
    const c = anon();
    expect((await c.call("auth.bootstrap", { token: "guess", name: "Founder", password: "a founder passphrase" })).status).toBe(400);
    await c.must("auth.bootstrap", { token, name: "Founder", password: "a founder passphrase" });
    const user = (await c.ctx()).user!;
    expect(user.roles).toEqual(["admin"]);
    expect(user.email).toBe(email);
    expect((await anon().call("auth.bootstrap", { token, name: "Again", password: "a founder passphrase" })).status).toBe(400);
    expect(await row("SELECT 1 AS x FROM audit_log WHERE action = 'admin.bootstrap' AND entity_id = ?", user.id)).not.toBeNull();
  });
});

describe("authorisation", () => {
  it("blocks cross-site and origin-less state changes", async () => {
    const c = await signUp();
    const post = (headers: Record<string, string>) => handleApi(new Request(`${ORIGIN}/api/profile.update`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: c.cookie, ...headers }, body: JSON.stringify({ name: "Hijacked", account_type: "individual" }) }), env);
    expect((await post({ Origin: "https://evil.example" }))!.status).toBe(403);
    expect((await post({}))!.status).toBe(403);
    expect((await row("SELECT name FROM users WHERE id = ?", c.userId))!.name).toBe("Test Person");
    const form = await handleApi(new Request(`${ORIGIN}/api/profile.update`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded", Cookie: c.cookie }, body: "name=Hijacked&account_type=individual" }), env);
    expect(form!.status).toBe(415);
  });

  it("requires sign-in, and the right role, on the server", async () => {
    expect((await anon().call("address.save", { line1: "1 Road", city: "Town", postcode: "RM9 5XX" })).status).toBe(401);
    const customer = await signUp();
    for (const [action, body] of [
      ["admin.setting.update", { key: "services_live", value: true }],
      ["admin.user.status", { user_id: "usr_x", status: "suspended", reason: "no" }],
      ["admin.refund", { entity_type: "booking", entity_id: "bkg_x", amount_gbp: "5", reason: "no", idem_key: "k1" }],
      ["admin.provider.review", { user_id: customer.userId, action: "approve", reason: "self approve" }],
      ["listing.publish", { id: "lst_x", publish: true }],
      ["provider.flags", { online: true }],
      ["driver.accept", { order_id: "ord_x" }],
      ["booking.offer", { offer_id: "off_x", accept: true, available: true }],
    ] as const) expect((await customer.call(action, body)).status, action).toBe(403);
    expect((await customer.get("/api/export/ledger.csv")).status).toBe(403);
    expect((await anon().get("/api/export/ledger.csv")).status).toBe(401);
    expect((await anon().call("no.such.action")).status).toBe(404);
  });

  it("separates support, operations and administrator powers", async () => {
    const admin = await staff("admin");
    const ops = await staff("operations");
    const support = await staff("support");
    const target = await signUp();
    const refund = { entity_type: "booking", entity_id: "bkg_x", amount_gbp: "5", reason: "test", idem_key: uniq("k") };
    expect((await support.call("admin.refund", refund)).status).toBe(403);
    expect((await ops.call("admin.refund", refund)).status).toBe(403);
    expect((await admin.call("admin.refund", refund)).status).toBe(404); // permitted, but there is no such booking
    expect((await ops.call("admin.setting.update", { key: "grocery_fee_pence", value_gbp: "1.00", reason: "x" })).status).toBe(403);
    expect((await support.call("admin.user.status", { user_id: target.userId, status: "suspended", reason: "x" })).status).toBe(403);
    expect((await ops.call("admin.user.role", { user_id: target.userId, role: "support", grant: true, reason: "x" })).status).toBe(403);
    expect((await support.call("admin.category.save", { name: "Nope", kind: "service" })).status).toBe(403);
    expect((await ops.get("/api/export/ledger.csv")).status).toBe(403);
    expect((await admin.get("/api/export/ledger.csv")).status).toBe(200);
  });

  it("suspending an account ends its sessions and blocks sign-in; every change is audited", async () => {
    const admin = await staff("admin");
    const target = await signUp();
    expect((await admin.call("admin.user.status", { user_id: admin.userId, status: "suspended", reason: "self" })).status).toBe(400);
    await admin.must("admin.user.status", { user_id: target.userId, status: "suspended", reason: "Fraud review" });
    expect((await target.ctx()).user).toBeNull();
    expect((await anon().call("auth.login", { email: target.email, password: "correct horse battery" })).status).toBe(403);
    const log = (await row("SELECT actor_id, reason FROM audit_log WHERE action = 'user.suspend' AND entity_id = ?", target.userId))!;
    expect(log).toMatchObject({ actor_id: admin.userId, reason: "Fraud review" });
    await admin.must("admin.user.status", { user_id: target.userId, status: "active", reason: "Cleared" });
    expect((await anon().call("auth.login", { email: target.email, password: "correct horse battery" })).ok).toBe(true);
  });

  it("grants and revokes staff roles with an audit trail", async () => {
    const admin = await staff("admin");
    const person = await signUp();
    await admin.must("admin.user.role", { user_id: person.userId, role: "support", grant: true, reason: "Joined support" });
    expect((await person.ctx()).user?.roles).toEqual(["support"]);
    await admin.must("admin.user.role", { user_id: person.userId, role: "support", grant: false, reason: "Left" });
    expect((await person.ctx()).user).toBeNull(); // sessions revoked on demotion
    expect(await rows("SELECT action FROM audit_log WHERE entity_id = ? ORDER BY created_at", person.userId)).toHaveLength(2);
  });

  it("keeps saved addresses private to their owner", async () => {
    const a = await signUp();
    const b = await signUp();
    const id = (await a.must("address.save", { label: "Home", line1: "1 Private Road", city: "Dagenham", postcode: "rm95xx" })).id;
    expect((await row("SELECT postcode FROM addresses WHERE id = ?", id))!.postcode).toBe("RM9 5XX");
    expect((await b.call("address.save", { id, line1: "Hijack", city: "X", postcode: "RM9 5XX" })).status).toBe(404);
    expect((await b.call("address.delete", { id })).status).toBe(404);
    expect((await row("SELECT line1 FROM addresses WHERE id = ?", id))!.line1).toBe("1 Private Road");
    expect((await a.call("address.save", { line1: "2 Road", city: "Town", postcode: "ZZZ 999" })).status).toBe(400);
  });
});
