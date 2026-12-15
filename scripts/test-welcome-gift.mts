import assert from "node:assert/strict";
import { welcomeBeatCredits, welcomeGiftIdempotencyKey } from "../lib/credits/welcome-gift";

assert.equal(welcomeBeatCredits(undefined), 10, "default gift covers the 10-credit beat");
assert.equal(welcomeBeatCredits("25"), 25, "gift follows the configured beat price");
assert.equal(welcomeBeatCredits("invalid"), 10, "invalid configuration keeps a usable gift");
assert.equal(welcomeGiftIdempotencyKey("user-1"), "welcome-beat:user-1");
assert.notEqual(welcomeGiftIdempotencyKey("user-1"), welcomeGiftIdempotencyKey("user-2"));
console.log("welcome gift tests passed");
