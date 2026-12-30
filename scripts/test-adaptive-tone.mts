/**
 * Adaptive phone-vocal tone checks (roadmap move 4, 2026-12-30).
 * Run: npm run test:adaptive-tone
 */
import {
  ADAPTIVE_TONE_MAX_BOOST_DB,
  ADAPTIVE_TONE_MAX_CUT_DB,
  applyAdaptiveTone,
  boundedBoostDb,
  genreTonePreset,
  measureVocalTone,
  planAdaptiveTone,
} from "../lib/ap-engine/restoration/adaptive-tone";
import { smartDeess } from "../lib/ap-engine/restoration/smart-deess";
import { applyEqStereo } from "../lib/ap-engine/dsp";
import type { PcmStereo } from "../lib/ap-engine/types";

let fails = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) fails++;
}
const SR = 48000;
/** Synthetic sung take: harmonic stack + optional resonance/sibilance, phrase-gated. */
function vocal(sec: number, opts: { boxy?: number; harsh?: number; sib?: number; dull?: boolean } = {}): PcmStereo {
  const n = Math.floor(SR * sec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff * 2 - 1;
  };
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const phrase = Math.floor(t / 0.8) % 2 === 0 ? 1 : 0.05; // gaps between phrases
    const f0 = 180 + 40 * Math.sin(2 * Math.PI * 0.7 * t);
    let v =
      Math.sin(2 * Math.PI * f0 * t) * 0.30 +
      Math.sin(2 * Math.PI * f0 * 2 * t) * 0.18 +
      Math.sin(2 * Math.PI * f0 * 3 * t) * 0.12 +
      Math.sin(2 * Math.PI * f0 * 5 * t) * 0.05;
    if (opts.boxy) v += Math.sin(2 * Math.PI * 300 * t) * opts.boxy;
    if (opts.harsh) v += Math.sin(2 * Math.PI * 3500 * t) * opts.harsh;
    if (opts.sib && Math.floor(t / 0.4) % 3 === 0) {
      v += (Math.sin(2 * Math.PI * 7000 * t) * 0.6 + rnd() * 0.4) * opts.sib;
    }
    if (opts.dull) v = Math.sin(2 * Math.PI * f0 * t) * 0.35 + Math.sin(2 * Math.PI * f0 * 2 * t) * 0.1;
    left[i] = v * phrase;
    right[i] = v * phrase;
  }
  return { left, right, sampleRate: SR };
}

// 1. Boxy take → measured, cut at ~300 Hz, capped.
{
  const pcm = vocal(4, { boxy: 0.45 });
  const m = measureVocalTone(pcm);
  check("boxy take measured active", !!m && m.activeSec > 1, m ? `active=${m.activeSec.toFixed(1)}s boxy=${m.boxyDb.toFixed(1)}dB` : "null");
  const plan = planAdaptiveTone(pcm, { role: "lead", genre: "afrobeats" });
  const cut = plan.bands.find((b) => b.freq >= 200 && b.freq <= 400 && (b.gainDb ?? 0) < 0);
  check("boxy cut planned in 200–400 Hz", !!cut, JSON.stringify(plan.notes));
  check("boxy cut capped at 2.5 dB", !!cut && Math.abs(cut.gainDb ?? 0) <= ADAPTIVE_TONE_MAX_CUT_DB);
  const before = measureVocalTone(pcm)!.boxyDb;
  applyAdaptiveTone(pcm, { role: "lead", genre: "afrobeats" });
  const after = measureVocalTone(pcm)!.boxyDb;
  check("boxy band actually reduced", after < before - 0.5, `${before.toFixed(1)} → ${after.toFixed(1)} dB`);
}

// 2. Harsh take → cut in 2–5 kHz, presence delta negative, capped.
{
  const pcm = vocal(4, { harsh: 0.4 });
  const plan = planAdaptiveTone(pcm, { role: "lead", genre: "rnb" });
  const cut = plan.bands.find((b) => b.freq >= 2000 && b.freq <= 5000 && (b.gainDb ?? 0) < 0);
  check("harsh cut planned in 2–5 kHz", !!cut, JSON.stringify(plan.notes));
  check("harsh cut capped + delta tracked", !!cut && Math.abs(cut.gainDb ?? 0) <= ADAPTIVE_TONE_MAX_CUT_DB && plan.presenceDeltaDb < 0);
  const before = measureVocalTone(pcm)!.harshDb;
  applyAdaptiveTone(pcm, { role: "lead", genre: "rnb" });
  const after = measureVocalTone(pcm)!.harshDb;
  check("harsh band actually reduced", after < before - 0.5, `${before.toFixed(1)} → ${after.toFixed(1)} dB`);
}

// 3. Genre presets actually differ: trap brighter budget than ballad; warmth tolerates boxiness.
{
  const trap = genreTonePreset("trap", "lead");
  const ballad = genreTonePreset("acoustic ballad", "lead");
  const gospel = genreTonePreset("gospel worship", "lead");
  check("trap presence budget > ballad", trap.presenceBudgetDb > ballad.presenceBudgetDb + 0.8, `${trap.presenceBudgetDb.toFixed(1)} vs ${ballad.presenceBudgetDb.toFixed(1)}`);
  check("trap air budget > ballad", trap.airBudgetDb > ballad.airBudgetDb);
  check("gospel resolves to ballad preset", gospel.genreId === "ballad");
  check("support role budget < lead", genreTonePreset("trap", "harmony_mid").presenceBudgetDb < trap.presenceBudgetDb);
  // Same boxy take: warmth-forward ballad cuts less (or not at all) vs trap.
  const take = () => vocal(4, { boxy: 0.45 });
  const trapCut = Math.abs(planAdaptiveTone(take(), { role: "lead", genre: "trap" }).bands.find((b) => b.freq <= 400)?.gainDb ?? 0);
  const balladCut = Math.abs(planAdaptiveTone(take(), { role: "lead", genre: "ballad" }).bands.find((b) => b.freq <= 400)?.gainDb ?? 0);
  check("genre changes correction on same take", trapCut > balladCut, `trap -${trapCut.toFixed(1)} ballad -${balladCut.toFixed(1)}`);
}

// 4. Stack budget guard.
{
  check("boost within budget passes", boundedBoostDb({ requestedDb: 0.5, alreadyDb: 1.2, reserveDb: 0.8, budgetDb: 3.2 }) === 0.5);
  check("boost clamped to remaining headroom", Math.abs(boundedBoostDb({ requestedDb: 1.25, alreadyDb: 1.2, reserveDb: 1.1, budgetDb: 2.4 }) - 0.1) < 1e-9);
  check("spent budget → zero, never a cut", boundedBoostDb({ requestedDb: 0.75, alreadyDb: 1.2, reserveDb: 0.8, budgetDb: 2.0 }) === 0);
  check("negative request untouched (mud cut)", boundedBoostDb({ requestedDb: -1.5, alreadyDb: 1.2, budgetDb: 2.0 }) === -1.5);
}

// 4b. Healthy plain take: no resonance cuts (dead-zone + calibrated targets).
{
  const plan = planAdaptiveTone(vocal(4), { role: "lead", genre: "afrobeats" });
  check("healthy take gets no cuts", plan.bands.every((b) => (b.gainDb ?? 0) >= 0), JSON.stringify(plan.notes));
}

// 5. Silence / too-short takes are a no-op, never a crash or random EQ.
{
  const silent: PcmStereo = { left: new Float32Array(SR * 2), right: new Float32Array(SR * 2), sampleRate: SR };
  const plan = planAdaptiveTone(silent, { role: "lead", genre: "pop" });
  check("silent take no bands", plan.bands.length === 0 && plan.measurement === null, JSON.stringify(plan.notes));
  const tiny = vocal(0.2, { boxy: 0.5 });
  check("tiny take no bands", planAdaptiveTone(tiny, { role: "lead" }).bands.length === 0);
}

// 6. Dull take gets at most the capped presence boost.
{
  const plan = planAdaptiveTone(vocal(4, { dull: true }), { role: "lead", genre: "trap" });
  const boost = plan.bands.find((b) => (b.gainDb ?? 0) > 0 && b.freq >= 2000);
  check("dull take boost capped", !boost || (boost.gainDb ?? 0) <= ADAPTIVE_TONE_MAX_BOOST_DB, JSON.stringify(plan.notes));
}

// 7. De-ess AFTER presence/air boosts beats de-ess before (the order bug):
// boost re-lifts sibilance; final-check pass brings it back down.
{
  const boosted = vocal(4, { sib: 0.35 });
  applyEqStereo(boosted, [
    { type: "peak", freq: 3200, gainDb: 1.2, q: 1.0 },
    { type: "highshelf", freq: 11000, gainDb: 1.2, q: 0.7 },
  ]);
  const sibBefore = measureVocalTone(boosted)!.sibilanceDb;
  const de = smartDeess({ pcm: boosted, role: "lead", amount: 0.38 });
  const sibAfter = measureVocalTone(de.pcm)!.sibilanceDb;
  check("de-ess after boosts reduces sibilance", de.qc.applied && sibAfter < sibBefore, `${sibBefore.toFixed(1)} → ${sibAfter.toFixed(1)} dB applied=${de.qc.applied}`);
}

if (fails) {
  console.error(`\n${fails} adaptive-tone check(s) failed`);
  process.exit(1);
}
console.log("\nAll adaptive-tone checks passed");
