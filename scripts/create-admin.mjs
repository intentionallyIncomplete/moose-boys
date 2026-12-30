#!/usr/bin/env node
/**
 * Seed the first site admin (ADR §7.3). Operational command, not a public route.
 *
 *   node scripts/create-admin.mjs <username> <password> [--local]
 *
 * Defaults to the remote D1 database; pass --local for `wrangler dev` storage.
 * The password is hashed with PBKDF2-HMAC-SHA256 (600,000 iterations, 16-byte salt).
 */
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [, , username, password, ...rest] = process.argv;
const local = rest.includes("--local");

if (!username || !password) {
  console.error("Usage: node scripts/create-admin.mjs <username> <password> [--local]");
  process.exit(1);
}
if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
  console.error("Username must be 3–20 characters: letters, digits, underscore.");
  process.exit(1);
}
if (password.length < 10 || password.length > 256) {
  console.error("Password must be 10–256 characters.");
  process.exit(1);
}

/**
 * Same scheme as workers/site/src/crypto/password.ts: Workers WebCrypto caps PBKDF2 at
 * 100,000 iterations, so 600,000 iterations are run as chained 100,000-iteration passes
 * (each round uses the previous output as the password and salt || roundByte as the salt).
 */
const ITERATIONS = 600_000;
const MAX_PER_CALL = 100_000;
const salt = randomBytes(16);
function chainedPbkdf2(pw, saltBytes, iterations) {
  const rounds = Math.max(1, Math.ceil(iterations / MAX_PER_CALL));
  let passwordBytes = Buffer.from(pw, "utf8");
  let roundSalt = saltBytes;
  let derived = Buffer.alloc(0);
  for (let round = 0; round < rounds; round++) {
    const roundIterations = Math.min(MAX_PER_CALL, iterations - round * MAX_PER_CALL);
    derived = pbkdf2Sync(passwordBytes, roundSalt, roundIterations, 32, "sha256");
    passwordBytes = derived;
    roundSalt = Buffer.concat([saltBytes, Buffer.from([round + 1])]);
  }
  return derived;
}
const hash = chainedPbkdf2(password, salt, ITERATIONS);
const sql = (value) => `'${String(value).replace(/'/g, "''")}'`;
const statement =
  `INSERT INTO users (username, display_name, password_hash, password_salt, password_iters, role, created_at) ` +
  `VALUES (${sql(username)}, ${sql(username)}, ${sql(hash.toString("base64"))}, ${sql(salt.toString("base64"))}, ${ITERATIONS}, 'admin', ${Date.now()});`;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteDir = path.join(root, "workers", "site");
const workDir = mkdtempSync(path.join(tmpdir(), "moose-admin-"));
const sqlFile = path.join(workDir, "create-admin.sql");
writeFileSync(sqlFile, `${statement}\n`, "utf8");

console.log(`Creating admin '${username}' in ${local ? "local" : "remote"} D1 (moose-boys-db)…`);
const args = [
  "wrangler",
  "d1",
  "execute",
  "moose-boys-db",
  local ? "--local" : "--remote",
  "--file",
  sqlFile,
  "--yes"
];
const result = spawnSync("npx", args, {
  cwd: siteDir,
  stdio: "inherit",
  shell: process.platform === "win32"
});
rmSync(workDir, { recursive: true, force: true });
process.exit(result.status ?? 1);
