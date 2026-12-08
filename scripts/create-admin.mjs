#!/usr/bin/env node
// Provision the first administrator securely.
//
// Creates a one-time, expiring set-up link for the given email address. Only a SHA-256 hash of the token is
// written to the database (through Wrangler, so it needs the same access as a deployment); the token itself is
// printed once, here. Opening the link lets that person choose their own password — no default credentials exist.
//
//   npm run admin:create -- founder@example.com                 (local development database)
//   npm run admin:create -- founder@example.com --env staging   (remote staging database)
//   npm run admin:create -- founder@example.com --env production --url https://your-domain
//   npm run admin:create -- tester@example.test --persist-to .e2e/state --config .e2e/wrangler.jsonc --url http://localhost:5199   (isolated E2E database)
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const email = (args.find((a) => !a.startsWith("--") && a.includes("@")) ?? "").trim().toLowerCase();
const envName = flag("env");
const minutes = Number(flag("minutes") ?? 60);
const persistTo = flag("persist-to");
const configPath = flag("config");
const baseUrl = (flag("url") ?? (envName ? "" : "http://localhost:5173")).replace(/\/$/, "");

if (!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email) || email.length > 200) {
  console.error("Usage: npm run admin:create -- <email> [--env staging|production] [--url https://your-domain] [--minutes 60]");
  process.exit(1);
}
if (envName && !["staging", "production"].includes(envName)) {
  console.error("--env must be staging or production (omit it for the local database).");
  process.exit(1);
}
if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) {
  console.error("--minutes must be between 5 and 1440.");
  process.exit(1);
}

const token = randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(token).digest("hex");
const now = Date.now();
// The email is validated above (no quotes or whitespace) and the other values are generated here.
const sql = `INSERT INTO auth_tokens (id, purpose, user_id, email, expires_at, created_at) VALUES ('${hash}', 'bootstrap', NULL, '${email}', ${now + minutes * 60_000}, ${now});`;
// Run Wrangler's own entry point with Node (no shell), passing the statement in a temporary file so nothing needs quoting.
const dir = mkdtempSync(join(tmpdir(), "soco-admin-"));
const file = join(dir, "bootstrap.sql");
writeFileSync(file, sql, { mode: 0o600 });
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const wranglerArgs = [wrangler, "d1", "execute", "DB", envName ? "--remote" : "--local", ...(envName ? ["--env", envName] : []), "--file", file, "--yes", ...(persistTo && !envName ? ["--persist-to", persistTo] : []), ...(configPath ? ["-c", configPath] : [])];
const result = spawnSync(process.execPath, wranglerArgs, { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8", cwd: fileURLToPath(new URL("..", import.meta.url)) });
rmSync(dir, { recursive: true, force: true });
if (result.status !== 0) {
  console.error(result.stdout ?? "");
  console.error("\nCould not write the set-up token. Have the migrations been applied (npm run db:migrate)?");
  process.exit(result.status ?? 1);
}

console.log(`\nOne-time administrator set-up link for ${email} (${envName ?? "local"} database), valid for ${minutes} minutes:\n`);
console.log(`  ${baseUrl || "https://<your-domain>"}/setup/${token}\n`);
console.log("Open it in a browser to choose a password. The link works once; this token is not stored anywhere in readable form.");
