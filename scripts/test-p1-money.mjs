/**
 * P1 money-path regression checks: atomic wallet, Whop fail-closed binding,
 * fixed payment origin, no signed master URL in JSON.
 */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// Wallet: atomic RPC first, idempotency verified, no-op update not success.
const wallet = read("lib/credits/wallet.ts");
assert.ok(wallet.includes('service.rpc("credit_grant"'), "grant uses atomic RPC");
assert.ok(wallet.includes('service.rpc("credit_spend"'), "spend uses atomic RPC");
assert.ok(wallet.includes("idempotency_mismatch"), "idempotency replay verified");
assert.ok(wallet.includes("if (!updated?.length)"), "no-op spend update is not success");

const migration = read("supabase/migrations/20261222130000_atomic_credit_wallet.sql");
assert.ok(migration.includes("for update"), "wallet row locked in RPC");
assert.ok(migration.includes("revoke all on function public.credit_grant"), "grant RPC service-only");
assert.ok(migration.includes("revoke all on function public.credit_spend"), "spend RPC service-only");

// Whop: fail-closed binding, no plan default, no hint-only unlock, replay guard.
const whop = read("lib/whop.ts");
assert.ok(whop.includes('"unknown_plan"'), "unknown plan rejected");
assert.ok(whop.includes('"missing_amount"'), "missing amount rejected");
assert.ok(whop.includes('"user_mismatch"'), "payment user must own project");
assert.ok(whop.includes('"payment_reused"'), "global replay guard");
assert.ok(!whop.includes('|| "session")'), "plan does not default to session");
assert.ok(
  !whop.includes("metaIn.project_id || hint.projectId"),
  "hint alone cannot select the project to unlock"
);

// Payment redirects: fixed origin, never request Origin/host reflection.
for (const file of [
  "app/api/projects/[id]/checkout/route.ts",
  "app/api/projects/[id]/beat/checkout/route.ts",
]) {
  const src = read(file);
  assert.ok(!src.includes('req.headers.get("origin")'), `${file} does not reflect Origin`);
}
const callback = read("app/api/whop/callback/route.ts");
assert.ok(!callback.includes("url.host"), "callback origin is not host-reflected");

// Master JSON: no signed URL or storage path leaves the server.
const master = read("app/api/projects/[id]/master/route.ts");
assert.ok(!master.includes("signed_url: signed"), "master JSON has no signed URL");
assert.ok(!master.includes("path: audioPath"), "master JSON has no storage path");

console.log("test-p1-money: all checks passed");
