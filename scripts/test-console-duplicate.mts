/**
 * Pure tests for Console duplicate / split isolation helpers (no network, no DB).
 * Run: npm run test:console-duplicate
 */
import assert from "node:assert/strict";
import {
  clipRecordingIds,
  filterOwnedClipRecordingIds,
  hasLocalClipIds,
  isLocalClipId,
  localClipKeys,
  planClipSelection,
  pushClipsHistory,
  remapLocalClipPayload,
  resolveLocalClipIds,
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

// —— Local split id mapping (split race defence) ——

test("isLocalClipId / hasLocalClipIds detect split placeholders", () => {
  assert.equal(isLocalClipId("local-L-1796467715492"), true);
  assert.equal(isLocalClipId("local-R-1796467715493-ab12cd"), true);
  assert.equal(isLocalClipId("0c5ca551-0000-4000-8000-000000000000"), false);
  assert.equal(isLocalClipId(null), false);
  assert.equal(hasLocalClipIds([{ id: "a", recording_id: "b" }]), false);
  assert.equal(hasLocalClipIds([{ id: "a", recording_id: "local-R-1" }]), true);
  assert.equal(hasLocalClipIds([{ id: "local-L-1", recording_id: null }]), true);
});

test("localClipKeys collects unique local ids and recording_ids", () => {
  const keys = localClipKeys([
    { id: "local-L-1", recording_id: "local-L-1" },
    { id: "local-R-2", recording_id: null },
    { id: "real", recording_id: "real" },
  ]);
  assert.deepEqual(keys.sort(), ["local-L-1", "local-R-2"]);
});

test("resolveLocalClipIds maps placeholders to this task's recordings by client_clip_id", () => {
  const clips = [
    { id: "local-L-1", start_ms: 8750, end_ms: 28219, recording_id: "local-L-1" },
    { id: "local-R-2", start_ms: 28219, end_ms: 39306, recording_id: null },
    { id: "keep", start_ms: 40000, end_ms: 41000, recording_id: "keep" },
  ];
  const r = resolveLocalClipIds(clips, new Map([["local-L-1", "rec-L"], ["local-R-2", "rec-R"]]));
  assert.deepEqual(r.unresolved, []);
  assert.deepEqual(r.clips, [
    { id: "rec-L", start_ms: 8750, end_ms: 28219, recording_id: "rec-L" },
    { id: "rec-R", start_ms: 28219, end_ms: 39306, recording_id: "rec-R" },
    { id: "keep", start_ms: 40000, end_ms: 41000, recording_id: "keep" },
  ]);
  assert.equal(hasLocalClipIds(r.clips), false);
});

test("resolveLocalClipIds reports unresolved placeholders (caller keeps previous layout)", () => {
  const r = resolveLocalClipIds(
    [
      { id: "local-L-1", start_ms: 0, end_ms: 10, recording_id: "local-L-1" },
      { id: "local-R-2", start_ms: 10, end_ms: 20, recording_id: "local-R-2" },
    ],
    new Map([["local-L-1", "rec-L"]])
  );
  assert.deepEqual(r.unresolved, ["local-R-2"]);
});

test("resolveLocalClipIds does not mutate input", () => {
  const clips = [{ id: "local-L-1", start_ms: 0, end_ms: 10, recording_id: "local-L-1" }];
  resolveLocalClipIds(clips, new Map([["local-L-1", "rec"]]));
  assert.equal(clips[0].id, "local-L-1");
});

test("remapLocalClipPayload swaps client placeholders for saved ids before autosave", () => {
  const saved = new Map([
    ["local-L-1", { id: "rec-L", recordingId: "rec-L" }],
    ["local-R-2", { id: "rec-R", recordingId: "rec-R" }],
  ]);
  const out = remapLocalClipPayload(
    [
      { id: "local-L-1", start_ms: 0, end_ms: 5, recording_id: "local-L-1" },
      { id: "local-R-2", start_ms: 5, end_ms: 9, recording_id: null },
      { id: "real", start_ms: 9, end_ms: 12, recording_id: "real" },
    ],
    (lid) => saved.get(lid)
  );
  assert.deepEqual(out.map((c) => [c.id, c.recording_id]), [
    ["rec-L", "rec-L"],
    ["rec-R", "rec-R"],
    ["real", "real"],
  ]);
  assert.equal(hasLocalClipIds(out), false);
});

test("remapLocalClipPayload leaves unknown placeholders so caller can refuse to send", () => {
  const out = remapLocalClipPayload(
    [{ id: "local-L-9", start_ms: 0, end_ms: 5, recording_id: null }],
    () => undefined
  );
  assert.equal(hasLocalClipIds(out), true);
});

// —— Selection rule ——

test("planClipSelection selects exactly the owned takes referenced by the clips", () => {
  const plan = planClipSelection(
    [
      { recording_id: "rec-L" },
      { recording_id: "rec-R" },
      { recording_id: "foreign" },
      { recording_id: null },
    ],
    ["rec-L", "rec-R", "old-take-2"]
  );
  assert.deepEqual(plan, { ok: true, select: ["rec-L", "rec-R"] });
  // An unreferenced older take (e.g. take 2) is never selected by a clip save.
  assert.ok(plan.ok && !plan.select.includes("old-take-2"));
});

test("planClipSelection rejects a non-empty layout with no take of this task", () => {
  assert.deepEqual(planClipSelection([{ recording_id: "local-L-1" }], ["rec-L"]), {
    ok: false,
    reason: "no_owned_take",
  });
  assert.deepEqual(planClipSelection([{ recording_id: null }], ["rec-L"]), {
    ok: false,
    reason: "no_owned_take",
  });
});

test("planClipSelection on an empty layout does not drive selection", () => {
  assert.deepEqual(planClipSelection([], ["rec-L"]), { ok: true, select: [] });
});

console.log(`\n${passed} console-duplicate tests passed`);
