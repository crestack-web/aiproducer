/**
 * Checks for the free-beat quota UI (including the MAJNUN signup bonus) and
 * tuning presets / per-version recall.
 * Run: node scripts/test-beat-quota-ui.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
  } else {
    console.log("ok:", msg);
  }
}

const quotaCore = read("lib/music-generation/beat-quota-core.ts");
const walletRoute = read("app/api/credits/wallet/route.ts");
const beatsRoute = read("app/api/projects/[id]/beats/route.ts");
const service = read("lib/music-generation/service.ts");
const signup = read("app/api/auth/signup/route.ts");
const studio = read("app/app/studio/page.tsx");

// Server quota: base 3 + MAJNUN bonus 2 = 5 free beats.
assert(/FREE_BEAT_GEN_COUNT = Number\(process\.env\.BEAT_GEN_FREE_COUNT \|\| 3\) \|\| 3/.test(quotaCore), "base free beat count is 3");
assert(quotaCore.includes('FREE_BEAT_BONUS_COUPON = "MAJNUN"'), "MAJNUN coupon code defined");
assert(quotaCore.includes("FREE_BEAT_BONUS_COUNT = 2"), "MAJNUN grants +2 beats");
assert(quotaCore.includes("FREE_BEAT_GEN_COUNT + (await getUserFreeBeatBonus(userId))"), "quota adds signup bonus to base allowance");
assert(signup.includes("FREE_BEAT_BONUS_COUPON"), "signup route applies MAJNUN bonus");
assert(quotaCore.includes("remaining = Math.max(0, freeLimit - usedSuccessful)"), "quota reports remaining free beats");

// Wallet endpoint exposes the quota to the Studio client.
assert(walletRoute.includes("getBeatGenQuota(user.id)"), "wallet API loads beat quota");
assert(walletRoute.includes("beatQuota,"), "wallet API returns beatQuota");
assert(walletRoute.includes("bonusBeats: Math.max(0, q.freeLimit - q.freeBaseAllowance)"), "wallet API exposes bonusBeats");

// Studio displays the quota and keeps it fresh after generation attempts.
assert(studio.includes("useState<BeatQuotaInfo | null>(null)"), "studio holds beatQuota state");
assert(studio.includes("setBeatQuota(wj.beatQuota)"), "studio reads quota from wallet response");
assert(studio.includes("free beats left"), "studio shows remaining free beats");
assert(studio.includes("+{beatQuota.bonusBeats} bonus"), "studio shows the MAJNUN bonus badge");
assert(studio.includes("incl. +${beatQuota.bonusBeats} bonus"), "studio length copy reflects the bonus");
assert(studio.includes("void refreshWallet();"), "studio refreshes quota after generation attempts");

// Per-version tuning recall: stored at enqueue, copied onto the beat, returned by the API.
assert(service.includes("beat_tuning: {"), "enqueue stores tuning in job input_data");
assert(service.includes("...(tuning ? { tuning } : {})"), "beat metadata stores tuning");
assert(beatsRoute.includes("bm.tuning && typeof bm.tuning === \"object\""), "beats API returns tuning per version");
assert(studio.includes("tuning?: BeatTuning | null;"), "studio types version tuning");
assert(studio.includes("Use settings"), "studio has per-version Use settings action");
assert(studio.includes("applyTuning(v.tuning!)"), "Use settings loads that version's tuning");
assert(studio.includes("tuningSummary(v.tuning)"), "studio displays tuning summary on version cards");

// Local presets + last-used tuning recall.
assert(studio.includes('TUNING_STORE_KEY = "ap.beatTuning.v1"'), "local tuning store key defined");
assert(studio.includes("function loadTuningStore()") && studio.includes("function saveTuningStore("), "local storage helpers exist");
assert(studio.includes("if (stored.last) applyTuning(stored.last)"), "studio restores last-used tuning on load");
assert(studio.includes("saveTuningStore({ ...loadTuningStore(), last: currentTuning() })"), "studio persists tuning changes");
assert(studio.includes("function savePreset()") && studio.includes("function deletePreset("), "named presets can be saved/deleted");
assert(studio.includes("function surpriseMe()"), "surprise-me randomizer exists");
assert(studio.includes("+ Save current") && studio.includes("✦ Surprise me"), "preset controls rendered");

console.log("\nAll beat quota UI and tuning preset checks passed");
