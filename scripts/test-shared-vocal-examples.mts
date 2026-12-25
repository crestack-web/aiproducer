import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getSharedExample, sharedExamplePath } from "../lib/vocals-guidance/shared-example";

const saved = new Set<string>(); const claims = new Set<string>(); let calls = 0;
const io = {
  exists: async (path: string) => saved.has(path),
  claim: async (path: string) => { if (claims.has(path)) return false; claims.add(path); return true; },
  generate: async (path: string) => { calls++; await Promise.resolve(); saved.add(path); },
};
await Promise.all(Array.from({ length: 20 }, () => getSharedExample("lead", io)));
assert.equal(calls, 1, "Concurrent users must generate a part only once");
assert.equal((await getSharedExample("lead", io))?.cached, true);
assert.equal(calls, 1, "New sessions/projects must reuse the same example");
assert.equal(sharedExamplePath("lead"), "shared/vocals-guidance/v1/lead.audio");
await getSharedExample("harmony", io); assert.equal(calls, 2, "Each part has its own example");
let failures = 0;
const failed = { ...io, generate: async () => { failures++; throw new Error("uncertain provider outcome"); } };
await assert.rejects(getSharedExample("double", failed));
assert.equal(await getSharedExample("double", failed), null);
assert.equal(failures, 1, "Uncertain failures must not silently bill again");
let claimed = false;
await assert.rejects(getSharedExample("adlib", { ...io, exists: async () => { throw new Error("storage outage"); }, claim: async () => { claimed = true; return true; } }));
assert.equal(claimed, false, "Storage outages must not start paid work");
await assert.rejects(getSharedExample("background", { ...io, prepare: async () => { throw new Error("cap reached"); } }));
assert.equal(claims.has(sharedExamplePath("background") + ".claim"), false);
const route = readFileSync(new URL("../app/api/projects/[id]/vocals-guidance/example/route.ts", import.meta.url), "utf8");
assert.match(route, /\.eq\("user_id", user.id\)/);
assert.match(route, /buildExampleVocalPrompt\(\{ part \}\)/);
assert.doesNotMatch(route, /vocals_guidance_examples|\.from\("projects"\)\s*\.update/);
const player = readFileSync(new URL("../components/track-vocal-guidance.tsx", import.meta.url), "utf8");
assert.match(player, /controlsList="nodownload noremoteplayback"/);
assert.doesNotMatch(player, /<audio\s+controls|<a\b[^>]*download/);
const storage = readFileSync(new URL("../lib/storage.ts", import.meta.url), "utf8");
assert.match(storage, /IfNoneMatch: "\*"/);
console.log("PASS: shared reuse, concurrency, failure/no-rebill, storage outage, ownership, neutral prompts and custom playback-only controls");
