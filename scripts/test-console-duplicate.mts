/**
 * Pure tests for Console duplicate / split isolation helpers (no network, no DB).
 * Run: npm run test:console-duplicate
 */
import assert from "node:assert/strict";
import {
  clipRecordingIds,
  filterOwnedClipRecordingIds,
  pushClipsHistory,
} from "../lib/console/clip-ownership.ts";
import { remapDuplicateClips, stripDuplicateMetadata } from "../lib/console/duplicate-clips.ts";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

test("clipRecordingIds dedupes and drops empty ids", () => {
  const ids = clipRecordingIds([
    { recording_id: "a" },
    { recording_id: "b" },
    { recording_id: "a" },
    { recording_id: null },
    { recording_id: "" },
    {},
  ]);
  assert.deepEqual(ids, ["a", "b"]);
});

test("filterOwnedClipRecordingIds separates foreign (source-track) takes", () => {
  const clips = [
    { id: "c1", start_ms: 0, end_ms: 1000, recording_id: "orig-take" },
    { id: "c2", start_ms: 1000, end_ms: 2000, recording_id: "dup-take" },
  ];
  const r = filterOwnedClipRecordingIds(clips, ["dup-take"]);
  assert.deepEqual(r.owned, ["dup-take"]);
  assert.deepEqual(r.foreign, ["orig-take"]);
});

test("filterOwnedClipRecordingIds with no owned rows keeps nothing", () => {
  const r = filterOwnedClipRecordingIds([{ recording_id: "x" }], []);
  assert.deepEqual(r.owned, []);
  assert.deepEqual(r.foreign, ["x"]);
});

test("pushClipsHistory appends previous clips and caps length", () => {
  let hist: unknown = undefined;
  for (let i = 0; i < 25; i++) {
    hist = pushClipsHistory([{ id: `c${i}` }], hist, 20, `t${i}`);
  }
  const arr = hist as Array<{ at: string; clips: unknown }>;
  assert.equal(arr.length, 20);
  assert.equal(arr[0].at, "t5");
  assert.equal(arr[19].at, "t24");
});

test("pushClipsHistory ignores non-array prev and junk history entries", () => {
  const h = pushClipsHistory(undefined, [{ at: "a", clips: [] }, "junk", null], 20, "b");
  assert.deepEqual(h, [{ at: "a", clips: [] }]);
});

test("pushClipsHistory does not mutate inputs", () => {
  const prevHist = [{ at: "a", clips: [] }];
  const prev = [{ id: "x" }];
  pushClipsHistory(prev, prevHist, 20, "b");
  assert.equal(prevHist.length, 1);
});

test("stripDuplicateMetadata removes per-track clip / take state", () => {
  const m = stripDuplicateMetadata({
    console_clips: [{ id: "c" }],
    console_clips_history: [],
    media_offset_ms: 120,
    takes_cleared: true,
    section_label: "Verse",
    track_color: "#ff0000",
  });
  assert.deepEqual(m, { section_label: "Verse", track_color: "#ff0000" });
});

test("remapDuplicateClips maps to new takes with fresh clip ids", () => {
  const src = [
    { id: "s1", start_ms: 0, end_ms: 4000, recording_id: "r1", offset_ms: 0 },
    { id: "s2", start_ms: 4000, end_ms: 8000, recording_id: "r1", offset_ms: 4000 },
    { id: "s3", start_ms: 9000, end_ms: 10000, recording_id: "other-task-take" },
  ];
  let n = 0;
  const out = remapDuplicateClips(src, new Map([["r1", "n1"]]), () => `new-${++n}`);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { id: "new-1", start_ms: 0, end_ms: 4000, recording_id: "n1", offset_ms: 0 });
  assert.deepEqual(out[1], { id: "new-2", start_ms: 4000, end_ms: 8000, recording_id: "n1", offset_ms: 4000 });
  for (const c of out) {
    assert.ok(!["s1", "s2", "s3"].includes(c.id), "clip ids must be fresh");
    assert.notEqual(c.recording_id, "r1", "must not reference the source take");
  }
});

test("remapDuplicateClips accepts a plain-object map and drops invalid clips", () => {
  const out = remapDuplicateClips(
    [
      { id: "a", start_ms: 100, end_ms: 50, recording_id: "r" },
      { id: "b", start_ms: 0, end_ms: 10, recording_id: null },
      "junk",
      { id: "c", start_ms: 0, end_ms: 10, recording_id: "r" },
    ],
    { r: "n" },
    () => "fresh"
  );
  assert.deepEqual(out, [{ id: "fresh", start_ms: 0, end_ms: 10, recording_id: "n" }]);
});

test("remapDuplicateClips on non-array returns []", () => {
  assert.deepEqual(remapDuplicateClips(undefined, new Map(), () => "x"), []);
});

console.log(`\n${passed} console-duplicate tests passed`);
