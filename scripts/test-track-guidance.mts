/**
 * Per-track vocal guidance: role resolution + visibility/toggle rules.
 * Run: npx tsx scripts/test-track-guidance.mts
 */
import assert from "node:assert/strict";
import {
  guidanceContextLine,
  parseAiGuidancePref,
  resolveTrackGuidancePart,
} from "../lib/vocals-guidance/track-guidance";
import {
  guidanceTrackOnSelect,
  shouldShowTrackGuidance,
} from "../lib/console-guidance";

const part = (role?: string | null, label?: string | null, sectionLabel?: string | null) =>
  resolveTrackGuidancePart({ role, label, sectionLabel });

// Explicit roles (planner + relabel vocabularies) win.
assert.equal(part("lead", "Verse 1 Lead").part, "lead");
assert.equal(part("main").part, "lead");
assert.equal(part("emotional_take").part, "lead");
assert.equal(part("spoken").part, "lead");
assert.equal(part("double", "Hook Double").part, "double");
assert.equal(part("doubler").part, "double");
assert.equal(part("high_harmony").part, "harmony");
assert.equal(part("low_harmony").roleLabel, "Low harmony");
assert.equal(part("harmony2").part, "harmony");
assert.equal(part("adlib").part, "adlib");
assert.equal(part("call_response").part, "adlib");
assert.equal(part("chant").part, "adlib");
assert.equal(part("background").part, "background");
assert.equal(part("bgv").part, "background");
assert.equal(part("hum").part, "background");
assert.equal(part("texture").part, "background");
assert.equal(part("whisper").part, "background");
assert.equal(part("choir").part, "background");
assert.equal(part("choir").roleLabel, "Choir / background");
assert.equal(part("intro_vocal").part, "lead");
assert.equal(part("intro_vocal").roleLabel, "Intro lead");
assert.equal(part("outro_vocal").roleLabel, "Outro lead");
assert.equal(part("LEAD").source, "role");
assert.equal(part("High Harmony").part, "harmony");

// A lead track never gets harmony guidance from its name/section.
assert.equal(part("lead", "Harmony practice take", "Chorus Harmony").part, "lead");
assert.equal(part("double", "Lead double").part, "double");

// Generic roles infer from the track name, labelled as inferred.
assert.equal(part("custom", "Chorus Harmony").part, "harmony");
assert.equal(part("custom", "Chorus Harmony").source, "name");
assert.equal(part("vocal", "Hook ad-libs").part, "adlib");
assert.equal(part("upload", "BGV oohs").part, "background");
assert.equal(part("other", "Verse Double").part, "double");
assert.equal(part("", "Main vocal").part, "lead");
assert.equal(part(null, "Choir stack").part, "background");

// Section alone never decides the part ("Chorus" is where, not what).
assert.equal(part("custom", "Take 3", "Chorus").source, "generic");

// Unknown/custom tracks get honest general guidance, not a guessed part.
const unknown = part("custom", "My cool take");
assert.equal(unknown.source, "generic");
assert.equal(unknown.roleLabel, "General vocal");
assert.equal(part(null, null).source, "generic");

// Context line: section + tempo when known.
assert.equal(guidanceContextLine({ sectionLabel: "Hook/Chorus", tempoBpm: 104.4 }), "Hook/Chorus · 104 BPM");
assert.equal(guidanceContextLine({ sectionLabel: "Verse 1" }), "Verse 1");
assert.equal(guidanceContextLine({}), null);

// Toggle preference: default on, explicit off values respected.
assert.equal(parseAiGuidancePref(null), true);
assert.equal(parseAiGuidancePref("1"), true);
assert.equal(parseAiGuidancePref("0"), false);
assert.equal(parseAiGuidancePref("off"), false);

// Visibility: enabled + requested track, never while busy, dismiss sticks.
const base = {
  enabled: true,
  guidanceTrackId: "t1",
  dismissedTrackId: null,
  isRecording: false,
  isCountingIn: false,
  isPlaying: false,
};
assert.equal(shouldShowTrackGuidance(base), true);
assert.equal(shouldShowTrackGuidance({ ...base, enabled: false }), false);
assert.equal(shouldShowTrackGuidance({ ...base, guidanceTrackId: null }), false);
assert.equal(shouldShowTrackGuidance({ ...base, dismissedTrackId: "t1" }), false);
assert.equal(shouldShowTrackGuidance({ ...base, dismissedTrackId: "t2" }), true);
assert.equal(shouldShowTrackGuidance({ ...base, isRecording: true }), false);
assert.equal(shouldShowTrackGuidance({ ...base, isCountingIn: true }), false);
assert.equal(shouldShowTrackGuidance({ ...base, isPlaying: true }), false);

// Selection: only vocal tracks, only when enabled and not busy.
const sel = {
  selectedTrackId: "t1",
  isVocalTrack: true,
  enabled: true,
  isRecording: false,
  isCountingIn: false,
  isPlaying: false,
};
assert.equal(guidanceTrackOnSelect(sel), "t1");
assert.equal(guidanceTrackOnSelect({ ...sel, enabled: false }), null);
assert.equal(guidanceTrackOnSelect({ ...sel, isVocalTrack: false }), null);
assert.equal(guidanceTrackOnSelect({ ...sel, selectedTrackId: null }), null);
assert.equal(guidanceTrackOnSelect({ ...sel, isRecording: true }), null);
assert.equal(guidanceTrackOnSelect({ ...sel, isPlaying: true }), null);

console.log("All track guidance checks passed");
