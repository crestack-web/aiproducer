/**
 * Structural integrity checks for the Console export:
 * - bounce keeps the exact Console mix (edits/FX/automation/mutes/splits)
 * - the bounce result exposes the mix PCM so mastering can run on it
 * - the export applies the AP mastering agent (same chain as Produce master)
 * - the export is gated behind the same $4.99 unlock flow (paywall)
 * Does not require a browser (OfflineAudioContext).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function src(rel) {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}

// --- session-bounce: encoder export + mix PCM in the result ---
const bounceSrc = src("../lib/client/session-bounce.ts");
assert.ok(bounceSrc.includes("export function encodeWavStereo"));
assert.ok(/pcm\?:/.test(bounceSrc), "BounceResult must declare pcm");
assert.ok(
  /pcm: \{ left: outL, right: outR, sampleRate: sr \},/.test(bounceSrc),
  "bounceSessionToWavDetailed must return the mix PCM"
);
assert.ok(bounceSrc.includes("bounceSessionToWavDetailed"));

// --- session-master: client-side mastering entry (AP mastering agent) ---
const masterSrc = src("../lib/client/session-master.ts");
assert.ok(masterSrc.includes("runMasteringAgent"));
assert.ok(masterSrc.includes("masterSessionPcm"));
assert.ok(masterSrc.includes("resolveMasterContext"));
// The client import must avoid agent.ts (server-only reference-matching dynamic import).
assert.ok(masterSrc.includes('agent-core'));

// --- producer-view: unlock gate + mastering wiring inside exportSessionBounce ---
const viewSrc = src("../components/producer-view.tsx");
const start = viewSrc.indexOf("async function exportSessionBounce");
assert.ok(start >= 0, "exportSessionBounce not found");
const end = viewSrc.indexOf("// Returning from checkout");
assert.ok(end > start, "exportSessionBounce region not found");
const exportFnSrc = viewSrc.slice(start, end);
assert.ok(
  /if \(projectId && !songUnlocked\)/.test(exportFnSrc),
  "exportSessionBounce must gate on the song unlock"
);
assert.ok(
  /setPaywallOpen\(true\)/.test(exportFnSrc),
  "locked export must open the paywall"
);
assert.ok(
  exportFnSrc.includes("masterSessionPcm"),
  "exportSessionBounce must run the session master"
);
assert.ok(
  exportFnSrc.includes("encodeWavStereo"),
  "exportSessionBounce must encode the mastered PCM"
);
assert.ok(
  exportFnSrc.includes("result.pcm"),
  "mastering must run on the bounced mix PCM"
);
assert.ok(
  exportFnSrc.includes("ensureSongUnlocked"),
  "locked export must try the credits unlock before the paywall"
);
assert.ok(
  /if \(!unlocked\)/.test(exportFnSrc),
  "exportSessionBounce must open the paywall only when no unlock path works"
);

// --- credits fallback: ensureSongUnlocked must exist and be used by downloadMaster ---
assert.ok(
  viewSrc.includes("async function ensureSongUnlocked"),
  "ensureSongUnlocked helper must exist in producer-view"
);
assert.ok(
  viewSrc.includes("/unlock-with-credits"),
  "credits unlock must call /api/projects/:id/unlock-with-credits"
);
assert.ok(
  viewSrc.includes("Unlocked with") && viewSrc.includes("AP credits"),
  "credits unlock must notify the user"
);
const dlStart = viewSrc.indexOf("async function downloadMaster");
assert.ok(
  dlStart >= 0 && viewSrc.slice(dlStart, dlStart + 700).includes("ensureSongUnlocked"),
  "downloadMaster must attempt the credits unlock before downloading"
);

// --- mastering chain must be browser-safe (process may be undefined in the browser) ---
// The pure chain lives in agent-core.ts (the client import path); agent.ts keeps
// only the pure re-export + the server-only reference-matching wrapper.
const agentCoreSrc = src("../lib/ap-engine/master/agent-core.ts");
assert.ok(agentCoreSrc.includes('apEnvFlagEnabled("AP_TONE_V2")'));
assert.ok(agentCoreSrc.includes('apEnvFlagEnabled("AP_GLUE_V2")'));
const loudSrc = src("../lib/ap-engine/master/master-loudness.ts");
assert.ok(loudSrc.includes('apEnvFlagEnabled("AP_LOUDNESS_V2")'));
const envSrc = src("../lib/ap-engine/master/env.ts");
assert.ok(envSrc.includes("typeof process === \"undefined\""));

console.log("test-console-export: ok");

// Functional current-region selection and trim regression checks.
await import('./test-console-export-selection.mjs');
