/** Song form: realistic, bar-aligned sections that are never a few seconds long. */
import { planSongForm, MIN_SECTION_MS, barMsFor } from "../lib/song-form";
import { generateDevBlueprint } from "../lib/blueprint";
import { planProduction } from "../lib/production-planner";

let fail = 0;
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.log("FAIL", m); } };

const cases = [
  { genre: "Hip-Hop", bpm: 140, s: 180 }, { genre: "R&B", bpm: 72, s: 200 }, { genre: "Afrobeats", bpm: 104, s: 190 },
  { genre: "Amapiano", bpm: 113, s: 240 }, { genre: "Pop", bpm: 120, s: 150 }, { genre: "Trap", bpm: 150, s: 60 },
  { genre: "R&B", bpm: 90, s: 30 }, { genre: "Afrobeats", bpm: 100, s: 45 }, { genre: "Drill", bpm: 142, s: 95 },
];
for (const c of cases) {
  const f = planSongForm({ genre: c.genre, bpm: c.bpm, durationMs: c.s * 1000 });
  const d = c.s * 1000;
  ok(f.sections[0]!.start_ms === 0, `${c.genre} starts at 0`);
  ok(f.sections[f.sections.length - 1]!.end_ms === d, `${c.genre} ends with beat`);
  for (let i = 0; i < f.sections.length; i++) {
    const s = f.sections[i]!;
    ok(s.end_ms - s.start_ms >= Math.min(MIN_SECTION_MS, d), `${c.genre} ${c.s}s ${s.label} ${s.end_ms - s.start_ms}ms >= min`);
    if (i > 0) ok(s.start_ms === f.sections[i - 1]!.end_ms, `${c.genre} contiguous`);
    ok(Math.abs(s.start_ms - s.start_bar * f.barMs) < 2, `${c.genre} ${s.label} on bar line`);
  }
  ok(f.sections.some((s) => s.type === "chorus"), `${c.genre} has a hook`);
  console.log(`${c.genre} ${c.bpm}BPM ${c.s}s ->`, f.sections.map((s) => `${s.label}:${s.bars}b/${Math.round((s.end_ms - s.start_ms) / 1000)}s`).join(" | "));
}
// Full-length beats get full song forms with 16-bar rap verses, 8-bar hooks.
const hh = planSongForm({ genre: "hip hop", bpm: 90, durationMs: 200_000 });
ok(hh.sections.filter((s) => s.type === "verse").every((s) => s.bars >= 16), "rap verses are 16 bars");
ok(hh.sections.filter((s) => s.type === "chorus").every((s) => s.bars >= 8), "hooks are 8 bars");

// Listening: a beat with an 8-bar quiet intro and a lift at bar 24 (hook).
const bpm = 100, bm = barMsFor(bpm), bars = 72;
const energy = Array.from({ length: bars }, (_, b) => (b < 8 ? 0.05 : b >= 24 && b < 32 ? 0.5 : b >= 68 ? 0.05 : 0.25));
const L = planSongForm({ genre: "hip hop", bpm, durationMs: bars * bm, barEnergy: energy });
ok(L.listened, "listened");
ok(L.sections[0]!.type === "intro" && L.sections[0]!.bars === 8, `heard 8-bar intro (${L.sections[0]!.bars})`);
const firstHook = L.sections.find((s) => s.type === "chorus")!;
ok(firstHook.start_bar === 24, `hook starts where the beat lifts (bar ${firstHook.start_bar})`);
console.log("listened ->", L.sections.map((s) => `${s.label}@${s.start_bar}:${s.bars}`).join(" | "));

// Planner: no recording window shorter than the minimum on a real beat.
for (const c of cases.filter((x) => x.s >= 60)) {
  const secs = generateDevBlueprint({ genre: c.genre, bpm: c.bpm, durationMs: c.s * 1000 });
  const plan = planProduction({ genre: c.genre, bpm: c.bpm, sections: secs.map((s) => ({ ...s })) });
  for (const t of plan.tasks) ok(t.end_ms - t.start_ms >= MIN_SECTION_MS, `${c.genre} task ${t.title} ${t.end_ms - t.start_ms}ms`);
}
// Old bug: 30s beat split into 9 sections of ~3s. Now one performable section.
const short = generateDevBlueprint({ genre: "R&B", bpm: 90, durationMs: 30_000 });
ok(short.length === 1 && short[0]!.end_ms - short[0]!.start_ms === 30_000, "30s beat -> one 30s hook");

console.log(fail ? `test-song-form: ${fail} FAIL` : "test-song-form: all PASS");
process.exit(fail ? 1 : 0);
