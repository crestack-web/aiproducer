/**
 * P0 security regression checks (2026-12-22 audit).
 * Source-level assertions for invariants that must not regress:
 * user-writable state must never grant admin, entitlements, credits,
 * free beats, session membership, or another artist's vocal.
 */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// 1. Admin gate: env allowlist only, no profile role/metadata fallback.
const adminAuth = read("lib/admin/auth.ts");
assert.ok(adminAuth.includes("ADMIN_EMAILS"), "admin gate uses ADMIN_EMAILS");
assert.ok(!adminAuth.includes('role === "admin"'), "no profile-role admin fallback");
assert.ok(!adminAuth.includes("is_admin"), "no metadata.is_admin admin fallback");

// 2. Project PATCH: metadata allowlist, no arbitrary merge.
const projectRoute = read("app/api/projects/[id]/route.ts");
assert.ok(projectRoute.includes("clientMeta.cover_url"), "cover_url allowlisted");
assert.ok(projectRoute.includes("clientMeta.beat_studio"), "beat_studio allowlisted");
assert.ok(
  !projectRoute.includes("...body.metadata"),
  "arbitrary client metadata must not be merged"
);

// 3. Produce refund: verified against the ledger, not the job row amount.
const produceQuota = read("lib/produce-quota.ts");
assert.ok(produceQuota.includes('.eq("entry_type", "produce")'), "refund verifies debit");
assert.ok(produceQuota.includes("const amount = -debitAmount"), "refund amount from ledger");
assert.ok(
  !produceQuota.includes("Math.floor(Number(charge.amount)"),
  "refund must not trust charge.amount on the job row"
);

// 4. Free-beat bonus: app_metadata only, never user_metadata.
const signup = read("app/api/auth/signup/route.ts");
assert.ok(signup.includes("appMetadata.free_beat_bonus"), "bonus stored in app_metadata");
assert.ok(!signup.includes("metadata.free_beat_bonus"), "bonus not in user_metadata");
const quota = read("lib/music-generation/beat-quota-core.ts");
assert.ok(quota.includes("app_metadata"), "quota reads app_metadata");
assert.ok(!quota.includes("?.user_metadata"), "quota must not read user_metadata");

// 5. Music health probe: admin only, no key fingerprint.
const health = read("app/api/music/health/route.ts");
assert.ok(health.includes("requireAdmin"), "health probe is admin-only");
assert.ok(!health.includes("keyLast4"), "no key fingerprint leak");

// 6. Showcase: opt-in only, storage paths only.
const showcase = read("app/api/public/showcase/route.ts");
assert.ok(showcase.includes("showcase_opt_in"), "showcase requires opt-in");
assert.ok(showcase.includes("showcaseOptIn"), "showcase checks opt-in");
assert.ok(!showcase.includes("return path;"), "no external URL passthrough");

// 7. Choir: explicit recording_id is project-scoped (no global by-id fetch).
const choir = read("app/api/recording-tasks/[id]/choir/route.ts");
assert.ok(!choir.includes('.eq("id", recordingIdHint)'), "no global recording fetch");
assert.ok(choir.includes("assertDailyProviderCap"), "choir AI spend is capped");

// 8. Paid features outside quota/credits are daily-capped, attempt recorded first.
for (const [file, kind] of [
  ["app/api/projects/[id]/add-instrument/route.ts", "add_instrument"],
  ["app/api/projects/[id]/build-around-vocal/route.ts", "around_vocal"],
]) {
  const src = read(file);
  assert.ok(src.includes("assertDailyProviderCap"), `${kind} is daily-capped`);
  assert.ok(
    src.indexOf('"SUBMITTING"') < src.indexOf("await murekaSubmit"),
    `${kind} records attempt before submitting`
  );
  assert.ok(!src.includes("metadata: {"), `${kind} does not insert unmigrated metadata column`);
}

// 9. Build-around-vocal: client path confined to own project prefix.
const around = read("app/api/projects/[id]/build-around-vocal/route.ts");
assert.ok(
  around.includes("users/${user.id}/projects/${projectId}/"),
  "recording_path confined to own project prefix"
);

// 10. Migration: guards + select-only quota tables + no self-join policy.
const migration = read("supabase/migrations/20261222120000_p0_security_hardening.sql");
for (const needle of [
  "ap_guard_profile_privileged",
  "ap_guard_project_metadata",
  "ap_guard_jobs",
  "music_gen_jobs_select_own",
  "try_it_select_own",
  'drop policy if exists "ap_session_members_insert_self_or_owner"',
  "ap_guard_session_member",
]) {
  assert.ok(migration.includes(needle), `migration contains ${needle}`);
}

console.log("test-p0-security: all checks passed");
