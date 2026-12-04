/**
 * Produce membership by owner: once a song is in Console, Produce uses only the
 * Console-owned parts (exactly what the Console shows). Booth originals left behind
 * by Open in Console must never come back in the produced song.
 * Run: npx tsx scripts/test-produce-ownership.mts
 */
import assert from "node:assert/strict";
import { partitionTasksForProduce } from "../lib/edit-ownership.ts";

let n = 0;
function test(name: string, fn: () => void) {
  fn();
  n += 1;
  console.log(`ok - ${name}`);
}

// A song produced in Booth, handed off to Console, then edited: the Console copy of
// the verse was deleted (skipped) and a new Console take was recorded.
const tasks = [
  { id: "booth-verse", plan_source: "ai" },
  { id: "booth-chorus", plan_source: "restored_ai" },
  { id: "booth-adlib", plan_source: "artist" },
  { id: "booth-default", plan_source: null },
  { id: "console-chorus", plan_source: "console", metadata: { handed_off_from: "booth-chorus" } },
  { id: "console-new", plan_source: "console" },
  { id: "scratch-1", plan_source: null, metadata: { plan_source: "scratch" } },
];

test("console mode keeps only Console-owned parts", () => {
  const r = partitionTasksForProduce("console", tasks);
  assert.deepEqual(r.kept.map((t) => t.id), ["console-chorus", "console-new", "scratch-1"]);
  assert.deepEqual(
    [...r.excludedIds].sort(),
    ["booth-adlib", "booth-chorus", "booth-default", "booth-verse"]
  );
});

test("console mode reports every excluded Booth part in the diagnostics", () => {
  const r = partitionTasksForProduce("CONSOLE", tasks);
  assert.ok(r.diagnostics.includes("produce_edit_mode=console"));
  assert.ok(
    r.diagnostics.some((d) => d.startsWith("excluded_booth_owned_in_console task=booth-verse"))
  );
  assert.ok(r.diagnostics.includes("excluded_booth_owned_total=4"));
});

test("booth mode (and unknown edit_mode) keeps every part, as before", () => {
  for (const mode of ["booth", null, undefined, "whatever"]) {
    const r = partitionTasksForProduce(mode, tasks);
    assert.equal(r.kept.length, tasks.length);
    assert.equal(r.excluded.length, 0);
    assert.equal(r.excludedIds.size, 0);
  }
});

test("ownership unknown (plan_source column not loaded) is kept, never guessed away", () => {
  const legacy = [
    { id: "a" },
    { id: "b", metadata: { section_label: "Verse" } },
    { id: "c", metadata: { plan_source: "ai" } },
    { id: "d", metadata: { plan_source: "console" } },
  ];
  const r = partitionTasksForProduce("console", legacy);
  assert.deepEqual(r.kept.map((t) => t.id), ["a", "b", "d"]);
  assert.deepEqual([...r.excludedIds], ["c"]);
  assert.ok(r.diagnostics.includes("ownership_unknown_kept=2 (plan_source not loaded)"));
});

test("a column present but null counts as Booth (column default is 'ai')", () => {
  const r = partitionTasksForProduce("console", [{ id: "x", plan_source: null }]);
  assert.equal(r.kept.length, 0);
  assert.deepEqual([...r.excludedIds], ["x"]);
});

test("the input array is never mutated", () => {
  const copy = tasks.map((t) => t.id);
  partitionTasksForProduce("console", tasks);
  assert.deepEqual(tasks.map((t) => t.id), copy);
});

console.log(`\n${n} produce-ownership tests passed`);
