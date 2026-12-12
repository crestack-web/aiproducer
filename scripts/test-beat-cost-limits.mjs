/**
 * Lightweight checks for beat cost COGS, free length constants, and the
 * credit-based paid-beat flow.
 * Run: node scripts/test-beat-cost-limits.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

// Read source text assertions (no full Next compile needed)
const quota = fs.readFileSync(path.join(root, "lib/music-generation/beat-quota-core.ts"), "utf8");
const assertQuota = fs.readFileSync(path.join(root, "lib/music-generation/beat-quota-assert.ts"), "utf8");
const beatCredit = fs.readFileSync(path.join(root, "lib/music-generation/beat-credit.ts"), "utf8");
const service = fs.readFileSync(path.join(root, "lib/music-generation/service.ts"), "utf8");
const route = fs.readFileSync(
  path.join(root, "app/api/projects/[id]/generate-beat/route.ts"),
  "utf8"
);
const studio = fs.readFileSync(path.join(root, "app/app/studio/page.tsx"), "utf8");
const sessionCharge = fs.readFileSync(path.join(root, "lib/session-charge.ts"), "utf8");

function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
  } else {
    console.log("ok:", msg);
  }
}

// COGS + free tier constants live in beat-quota-core.ts
assert(quota.includes("0.15"), "COGS default 0.15 in elevenLabsMusicUsdPerMin");
assert(quota.includes("Math.ceil(sec / 60)"), "cost uses ceil minutes");
assert(!/\|\|\s*0\.08/.test(quota), "no 0.08 default leftover");
assert(quota.includes('BEAT_GEN_FREE_MAX_SEC || 90'), "FREE_MAX default 90");
assert(quota.includes("FREE_DURATION_OPTIONS_SEC = [60, 90]"), "free options 60/90");
assert(quota.includes('MAX_BEAT_GENS_PER_SONG || 3'), "per-song default 3");
assert(assertQuota.includes("PER_SONG_BEAT_GEN_LIMIT"), "per-song limit error code");
assert(quota.includes("countSuccessfulBeatGensForProject"), "per-song counter");
assert(assertQuota.includes("projectId?: string"), "assertBeatGenAllowed accepts projectId");

// Paid beats are denominated in credits, not a separate dollar charge.
assert(beatCredit.includes("DEFAULT_BEAT_CREDIT_COST = 10"), "beat credit default 10");
assert(quota.includes("BEAT_CREDIT_COST"), "server exposes BEAT_CREDIT_COST");
assert(assertQuota.includes("cost: BEAT_CREDIT_COST"), "limit details include credit cost");
assert(service.includes("forceBillable: req.forceBillable"), "billable beats honor forceBillable");
assert(service.includes("BEAT_CREDIT_COST"), "service charges the shared credit cost");
assert(route.includes("needsCredits"), "route exposes needsCredits");
assert(route.includes("creditCost:"), "route forwards credit cost to the message");
assert(studio.includes("creditGate"), "studio renders a credit confirmation gate");
assert(studio.includes("Generate beat ·"), "studio CTA is priced in credits");
assert(!studio.includes("Generate paid beat · $"), "no dollar-priced beat CTA");
assert(studio.includes("showSessionUnlock={!paywallForCredits}"), "credit packs use the credits-only paywall");
assert(studio.includes("idempotencyKey: `studio:"), "each billable attempt uses its own idempotency key");
assert(studio.includes("FREE_MAX_SEC = 90"), "studio FREE_MAX 90");
assert(studio.includes("FREE_LENGTH_PRESETS"), "studio free length presets");
assert(studio.includes("Longer beats unlock when you subscribe or finish a song"), "locked length message");
assert(studio.includes("PER_SONG_BEAT_GEN_LIMIT"), "studio handles per-song limit");
assert(studio.includes('setBeatMode("upload")'), "per-song limit switches to upload");

// Paid plans include long beats and must never be sent to the credit gate.
assert(
  /beatMode === "ai" && !isPaidPlan && beatDurationSec > FREE_MAX_SEC/.test(studio),
  "credit gate skips paid plans"
);
assert(
  studio.includes("AI beats are included in your plan"),
  "paid-plan beat copy does not advertise credit costs"
);

// Credit-charged beats are the full beat price: no USD surcharge at checkout.
assert(service.includes("beat_paid_with_credits"), "service stamps credit-paid beats");
assert(sessionCharge.includes("meta.beat_paid_with_credits === true"), "session charge skips credit-paid beats");
assert(sessionCharge.includes("!paidWithCredits"), "session charge guards the USD surcharge");

// Each enqueue attempt is charged independently so a retry after a refunded
// failure is billed again instead of reusing the old debit/refund pair.
assert(service.includes("const chargeKey = `beat-charge:${idem}:${attemptToken}`"), "debit key is attempt-scoped");
assert(service.includes("idempotencyKey: chargeKey"), "spendCredits uses the attempt key");
assert(service.includes("idempotency_key: `retired:${existing.id}`"), "failed attempts release their idempotency key");
assert(service.includes("existing.user_id !== req.userId"), "enqueue never returns another user's job");
assert(service.includes("again.user_id === req.userId && !againTerminal"), "insert fallback dedupes only active same-user jobs");
assert(service.includes("beat-refund:${opts.chargeKey}"), "refunds are idempotent per charge key");

// Variant B must not clobber the primary job's billing metadata.
assert(service.includes("const isVariant = Number(req.variantIndex) > 0"), "enqueue detects variant B");
assert(service.includes("variant_index: Number(req.variantIndex) || 0"), "variant index is stored on the job");
assert(service.includes("if (isVariant)") && service.includes("if (!jobIsVariant)"), "variants skip billing metadata/project failure");

// Limit/credit rejections must not strand the project as failed.
assert(route.includes("let jobStarted = false"), "route tracks whether a job started");
assert(route.includes("if (jobStarted)"), "route marks the project failed only after enqueue");

// Credit retry reuses the rejected project instead of orphaning a new draft.
assert(studio.includes("projectId: creditGate.projectId ?? undefined"), "credit retry reuses the project");
assert(studio.includes("if (opts?.projectId)"), "studio can generate into an existing project");

// Pure function reimplementation of estimate for numeric checks
function estimate(sec, rate = 0.15) {
  if (sec <= 0) return 0;
  const minutes = Math.max(1, Math.ceil(sec / 60));
  return Math.round(minutes * rate * 1000) / 1000;
}
assert(estimate(60) === 0.15, "60s => $0.15");
assert(estimate(90) === 0.3, "90s => $0.30 (ceil to 2 min)");
assert(estimate(120) === 0.3, "120s => $0.30");
assert(estimate(61) === 0.3, "61s => $0.30 ceil");
assert(estimate(180) === 0.45, "180s => $0.45");

if (process.exitCode) {
  console.error("\nSome checks failed");
  process.exit(1);
}
console.log("\nAll beat cost/limit checks passed");
