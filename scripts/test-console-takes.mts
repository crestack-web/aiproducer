/**
 * Console takes identification: labels, display numbers, timeline truth,
 * best-take ranking from persisted analysis, and purpose inference
 * (what AP treats the take as when producing/mixing).
 * Run: npx tsx scripts/test-console-takes.mts
 */
import assert from "node:assert/strict";
import {
  bestTakeId,
  formatTakeContext,
  formatTakeDate,
  formatTakeDuration,
  formatTakeLabel,
  formatTakePurpose,
  inferTakePurpose,
  isTakeOnTimeline,
  purposeConfirmation,
  takeAssessmentScore,
  takeDisplayNumber,
  type ConsoleTakeLike,
} from "../lib/console-takes";

const take = (partial: Partial<ConsoleTakeLike> & { id: string }): ConsoleTakeLike => partial;

// Duration
assert.equal(formatTakeDuration(24_000), "0:24");
assert.equal(formatTakeDuration(65_400), "1:05");
assert.equal(formatTakeDuration(3_723_000), "1:02:03");
assert.equal(formatTakeDuration(0), null);
assert.equal(formatTakeDuration(null), null);
assert.equal(formatTakeDuration(undefined), null);

// Date (local time; construct from local components to stay TZ-safe)
const now = new Date(2026, 11, 8, 15, 0); // Tue 8 Dec 2026
assert.equal(formatTakeDate(new Date(2026, 11, 8, 14, 2).toISOString(), now), "Today 14:02");
assert.equal(formatTakeDate(new Date(2026, 11, 7, 9, 15).toISOString(), now), "Yesterday 09:15");
assert.equal(formatTakeDate(new Date(2026, 11, 3, 14, 2).toISOString(), now), "Thu 14:02");
assert.equal(formatTakeDate(new Date(2026, 10, 20, 14, 2).toISOString(), now), "20 Nov 14:02");
assert.equal(formatTakeDate(new Date(2025, 11, 3, 14, 2).toISOString(), now), "3 Dec 2025 14:02");
assert.equal(formatTakeDate("not-a-date", now), null);
assert.equal(formatTakeDate(null, now), null);

// Display numbers: unique stored numbers kept; duplicates/nulls → chronological ordinal
const clean = [take({ id: "a", take_number: 2 }), take({ id: "b", take_number: 5 })];
assert.equal(takeDisplayNumber(clean[0], clean), 2);
assert.equal(takeDisplayNumber(clean[1], clean), 5);
const dupes = [
  take({ id: "a", take_number: 1, created_at: "2026-12-01T10:00:00Z" }),
  take({ id: "b", take_number: 1, created_at: "2026-12-01T11:00:00Z" }),
  take({ id: "c", take_number: null, created_at: "2026-12-01T09:00:00Z" }),
];
assert.equal(takeDisplayNumber(dupes[2], dupes), 1);
assert.equal(takeDisplayNumber(dupes[0], dupes), 2);
assert.equal(takeDisplayNumber(dupes[1], dupes), 3);

// Timeline truth is the clip recordingId, not is_selected
const selectedNotOnTimeline = take({ id: "old", is_selected: true });
assert.equal(isTakeOnTimeline(selectedNotOnTimeline, [{ id: "new", recordingId: "new" }]), false);
assert.equal(isTakeOnTimeline(take({ id: "new" }), [{ id: "clip1", recordingId: "new" }]), true);
assert.equal(isTakeOnTimeline(take({ id: "x" }), [], "x"), true);
assert.equal(isTakeOnTimeline(selectedNotOnTimeline, [], null), false);

// Best from persisted analysis; needs 2+ scored and a strict winner
const analysed = (id: string, action: string, confidence = 0.9) =>
  take({
    id,
    metadata: {
      analysis: { quality: { clippingDetected: false, silenceDetected: false }, timing: { onsetDeviationMs: 10 } },
      producer_recommendation: { action, confidence },
    },
  });
assert.equal(bestTakeId([analysed("a", "KEEP"), analysed("b", "RETAKE")]), "a");
assert.equal(bestTakeId([analysed("a", "KEEP")]), null);
assert.equal(bestTakeId([analysed("a", "KEEP"), analysed("b", "KEEP")]), null);
assert.equal(bestTakeId([take({ id: "a" }), take({ id: "b" })]), null);
assert.equal(takeAssessmentScore(take({ id: "a" })), null);
assert.equal(takeAssessmentScore(take({ id: "a", metadata: { quality_score: 87 } })), 87);
assert.equal(
  bestTakeId([
    take({ id: "a", metadata: { quality_score: 40 } }),
    take({ id: "b", metadata: { quality_score: 91 } }),
  ]),
  "b"
);

// Full label
const layer = { label: "Chorus Lead", role: "lead", sectionLabel: "Chorus" };
const takes = [
  take({ id: "t1", take_number: 1, created_at: new Date(2026, 11, 3, 13, 0).toISOString(), duration_ms: 20_000 }),
  take({ id: "t2", take_number: 2, created_at: new Date(2026, 11, 3, 14, 2).toISOString(), duration_ms: 24_000 }),
];
assert.equal(
  formatTakeLabel(takes[1], layer, { takes, clips: [{ recordingId: "t2" }], bestTakeId: "t2", now }),
  "Chorus · Lead · Take 2 · 0:24 · Thu 14:02 · ★ best · ● on timeline"
);
assert.equal(
  formatTakeLabel(take({ id: "t9", is_selected: true }), layer, { clips: [{ recordingId: "other" }], now }),
  "Chorus · Lead · Take 1 · selected"
);
assert.equal(formatTakeContext(layer), "Chorus · Lead · Chorus Lead");
assert.equal(formatTakeContext({ label: "Lead", role: "lead", sectionLabel: "Lead" }), "Lead");

// Purpose inference: confirmed vs AP-thinks vs unknown
assert.deepEqual(
  inferTakePurpose({ role: "high_harmony", purposeSection: "Chorus", purposeConfirmed: true }),
  { purpose: "harmony", source: "confirmed", section: "Chorus", fullSong: false }
);
assert.deepEqual(
  inferTakePurpose({ role: "high_harmony", purposeSection: "Chorus" }),
  { purpose: "harmony", source: "inferred", section: "Chorus", fullSong: false }
);
assert.equal(inferTakePurpose({ role: "low_harmony" }).purpose, "harmony");
assert.equal(inferTakePurpose({ role: "choir" }).purpose, "choir");
assert.equal(inferTakePurpose({ role: "background" }).purpose, "background");
assert.equal(inferTakePurpose({ role: "adlib" }).purpose, "adlib");
assert.equal(inferTakePurpose({ role: "double" }).purpose, "double");
assert.equal(inferTakePurpose({ role: "lead", vocalScope: "full_song" }).section, "Full song");
// Generic upload with a label cue → inferred; without → honestly unknown
assert.deepEqual(inferTakePurpose({ role: "custom", label: "Hook harmony take" }), {
  purpose: "harmony",
  source: "inferred",
  section: null,
  fullSong: false,
});
assert.deepEqual(inferTakePurpose({ role: "custom", label: "voice memo 3" }), {
  purpose: null,
  source: "unknown",
  section: null,
  fullSong: false,
});
assert.equal(inferTakePurpose({ role: "", label: "" }).source, "unknown");
assert.equal(
  formatTakePurpose(inferTakePurpose({ role: "high_harmony", purposeSection: "Chorus" })),
  "Harmony · Chorus"
);
assert.equal(formatTakePurpose(inferTakePurpose({ role: "custom", label: "memo" })), null);
assert.equal(
  purposeConfirmation({ purpose: "harmony", source: "confirmed", section: "Chorus", fullSong: false }),
  "Saved — Produce will treat this as the Chorus harmony."
);

console.log("test-console-takes: all assertions passed");
