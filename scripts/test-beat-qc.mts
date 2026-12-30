/**
 * Pure fixture tests for Move 3 beat QC + candidate selection + loop-extend.
 * No network, no provider spend. Run: npm run test:beat-qc
 */
import assert from "node:assert/strict";
import {
  analyzeBeatQc,
  beatRegenerationHint,
  loopExtendBeatPcm,
  parseRequestedKey,
  selectBestBeatCandidate,
  shouldRegenerateBeat,
  MAX_BEAT_QC_REGENERATIONS,
  type BeatQcPcm,
} from "../lib/audio/beat-qc";

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    console.error(`FAIL - ${name}`);
    throw e;
  }
}

const SR = 44100;

/** Deterministic pseudo-random for hats/noise. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff - 0.5;
  };
}

/**
 * Synthetic "good beat": kick + 808-ish bass (A minor root) on the grid,
 * stereo hats offbeat, a soft stereo chord pad. `bpm` controls the grid.
 */
function makeBeat(bpm = 100, seconds = 16, gain = 0.65): BeatQcPcm {
  const n = Math.floor(SR * seconds);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const rand = rng(42);
  const beatSec = 60 / bpm;
  const notes = [110, 110, 130.81, 98]; // A2 A2 C3 G2
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const beatIdx = Math.floor(t / beatSec);
    const inBeat = t - beatIdx * beatSec;
    const bar = Math.floor(beatIdx / 4);
    // kick: pitch-dropping sine burst each beat
    const kick =
      inBeat < 0.18
        ? Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-inBeat * 40)) * inBeat) *
          Math.exp(-inBeat * 18) *
          0.9
        : 0;
    // bass note per bar
    const bassFreq = notes[bar % notes.length];
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * 0.32;
    // pad chord (A minor-ish), stereo-detuned
    const padL =
      (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 261.63 * t)) * 0.06;
    const padR =
      (Math.sin(2 * Math.PI * 220.7 * t) + Math.sin(2 * Math.PI * 262.4 * t)) * 0.06;
    // hats on offbeats, stereo noise bursts
    const off = (t / beatSec) % 1;
    const hatEnv = off > 0.5 && off < 0.56 ? 0.16 : 0.015;
    const hatL = rand() * hatEnv;
    const hatR = rand() * hatEnv;
    left[i] = (kick + bass + padL + hatL) * gain;
    right[i] = (kick + bass + padR + hatR) * gain;
  }
  return { left, right, sampleRate: SR };
}

/** Centre-only harmonic "vocal" line with formant-ish harmonics, no low end. */
function makeVocalLeak(seconds = 16): BeatQcPcm {
  const n = Math.floor(SR * seconds);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const scale = [220, 246.94, 261.63, 293.66, 329.63, 293.66, 261.63, 246.94];
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f0 = scale[Math.floor(t / 0.5) % scale.length] * (1 + 0.006 * Math.sin(2 * Math.PI * 5.5 * t));
    let v = 0;
    for (let h = 1; h <= 8; h++) {
      const formant = Math.exp(-((h * f0 - 900) ** 2) / (2 * 500 ** 2)) + 0.4;
      v += (Math.sin(2 * Math.PI * f0 * h * t) * formant) / h;
    }
    const env = 0.55 + 0.2 * Math.sin(2 * Math.PI * 0.5 * t);
    left[i] = v * 0.22 * env;
    right[i] = left[i]; // dead centre
  }
  return { left, right, sampleRate: SR };
}

const good = makeBeat(100, 16);
// Shared reports (each analysis is ~1s of DSP; don't recompute per test).
const goodReport = analyzeBeatQc(good, { requestedBpm: 100, requestedDurationSec: 16, requestedKey: "A minor" });
const leakReport = analyzeBeatQc(makeVocalLeak(), {});
const silentReport = analyzeBeatQc(
  { left: new Float32Array(SR * 16), right: new Float32Array(SR * 16), sampleRate: SR },
  { requestedDurationSec: 16 }
);

test("good beat passes QC at requested tempo/duration", () => {
  const r = goodReport;
  console.log("  good:", JSON.stringify(r.metrics), r.flags);
  assert.equal(r.pass, true, JSON.stringify(r.flags));
  assert.ok(r.score >= 80, `score ${r.score}`);
});

test("clipped beat fails", () => {
  const clipped: BeatQcPcm = {
    left: Float32Array.from(good.left, (v) => Math.max(-1, Math.min(1, v * 4))),
    right: Float32Array.from(good.right, (v) => Math.max(-1, Math.min(1, v * 4))),
    sampleRate: SR,
  };
  const r = analyzeBeatQc(clipped, { requestedBpm: 100 });
  assert.equal(r.pass, false);
  assert.ok(r.flags.some((f) => f.code === "clipping" && f.severity === "fail"));
});

test("silent / near-silent beat fails", () => {
  const r = silentReport;
  assert.equal(r.pass, false);
  assert.ok(r.flags.some((f) => f.severity === "fail"));
});

test("beat with a long silent gap fails structure", () => {
  const gapped = makeBeat(100, 16);
  for (let i = SR * 6; i < SR * 11; i++) {
    gapped.left[i] = 0;
    gapped.right[i] = 0;
  }
  const r = analyzeBeatQc(gapped, {});
  assert.equal(r.pass, false, JSON.stringify(r.flags));
  assert.ok(r.flags.some((f) => f.code === "long_gap"));
});

test("short beat vs requested duration fails", () => {
  const r = analyzeBeatQc(makeBeat(100, 16), { requestedDurationSec: 60 });
  assert.equal(r.pass, false);
  assert.ok(r.flags.some((f) => f.code === "duration_short"));
});

test("vocal leakage heuristic flags centre vocal line, not the good beat", () => {
  const leak = leakReport;
  const clean = goodReport;
  console.log(`  vocalLeakage leak=${leak.metrics.vocalLeakage} good=${clean.metrics.vocalLeakage}`);
  assert.ok(leak.metrics.vocalLeakage > 0.6, `leak ${leak.metrics.vocalLeakage}`);
  assert.equal(leak.pass, false);
  assert.ok(leak.flags.some((f) => f.code === "vocal_leakage"));
  assert.ok(clean.metrics.vocalLeakage <= 0.4, `good ${clean.metrics.vocalLeakage}`);
});

test("tempo far from requested fails when estimate is confident", () => {
  const r = analyzeBeatQc(makeBeat(140, 16), { requestedBpm: 100 });
  console.log(
    `  tempo est=${r.metrics.estimatedBpm} conf=${r.metrics.tempoConfidence} dev=${r.metrics.tempoDeviationPct}`
  );
  // Estimator must at least see it is not 100 BPM (half/double folded).
  assert.ok(r.metrics.tempoDeviationPct !== null && r.metrics.tempoDeviationPct > 12);
  if (r.metrics.tempoConfidence >= 0.3) {
    assert.ok(r.flags.some((f) => f.code === "tempo_mismatch" && f.severity === "fail"));
  }
});

test("key far from requested fails when estimate is confident", () => {
  // Fixture beat is A minor (estimated with high confidence above).
  assert.equal(goodReport.metrics.estimatedKey, "A minor");
  const r = analyzeBeatQc(good, { requestedKey: "F# major" });
  assert.ok(
    r.flags.some((f) => f.code === "key_mismatch" && f.severity === "fail"),
    JSON.stringify(r.flags)
  );
  assert.equal(r.pass, false);
});

test("key parsing", () => {
  assert.deepEqual(parseRequestedKey("A minor"), { root: 9, mode: "minor" });
  assert.deepEqual(parseRequestedKey("F#"), { root: 6, mode: null });
  assert.deepEqual(parseRequestedKey("Eb major"), { root: 3, mode: "major" });
  assert.deepEqual(parseRequestedKey("C#m"), { root: 1, mode: "minor" });
  assert.equal(parseRequestedKey(""), null);
  assert.equal(parseRequestedKey(null), null);
  assert.equal(parseRequestedKey("banana"), null);
});

test("regeneration cap: max 1 extra generation, only on hard fail", () => {
  const failing = leakReport;
  const passing = goodReport;
  assert.equal(MAX_BEAT_QC_REGENERATIONS, 1);
  assert.equal(shouldRegenerateBeat({ report: failing, regenerationsUsed: 0, spendAllowed: true }), true);
  // Cap enforced even though it still fails.
  assert.equal(shouldRegenerateBeat({ report: failing, regenerationsUsed: 1, spendAllowed: true }), false);
  assert.equal(shouldRegenerateBeat({ report: failing, regenerationsUsed: 5, spendAllowed: true }), false);
  // Never spend on a pass, when spend is disallowed, or when QC could not run.
  assert.equal(shouldRegenerateBeat({ report: passing, regenerationsUsed: 0, spendAllowed: true }), false);
  assert.equal(shouldRegenerateBeat({ report: failing, regenerationsUsed: 0, spendAllowed: false }), false);
  assert.equal(shouldRegenerateBeat({ report: null, regenerationsUsed: 0, spendAllowed: true }), false);
});

test("candidate selection keeps the best, passing beats failing", () => {
  const failing = leakReport;
  const passing = goodReport;
  const worse = silentReport;
  assert.equal(selectBestBeatCandidate([{ qc: failing }, { qc: passing }]).chosenIndex, 1);
  assert.equal(selectBestBeatCandidate([{ qc: passing }, { qc: failing }]).chosenIndex, 0);
  // Both fail: higher score wins; tie keeps the first (no churn).
  const both = selectBestBeatCandidate([{ qc: worse }, { qc: failing }]);
  assert.equal(both.chosenIndex, failing.score > worse.score ? 1 : 0);
  assert.equal(selectBestBeatCandidate([{ qc: failing }, { qc: failing }]).chosenIndex, 0);
  assert.equal(selectBestBeatCandidate([{ qc: null }, { qc: passing }]).chosenIndex, 1);
});

test("regeneration hint names the defect and bans vocals", () => {
  const failing = analyzeBeatQc(makeBeat(140, 16), { requestedBpm: 100 });
  const hint = beatRegenerationHint(failing, { requestedBpm: 100 });
  assert.match(hint, /no vocals/i);
  if (failing.flags.some((f) => f.code === "tempo_mismatch")) assert.match(hint, /100 BPM/);
});

test("loop-extend: exact target length, bar-aligned, no silence tail", () => {
  const beat = makeBeat(100, 16); // 100 BPM bar = 2.4s; 4 bars = 9.6s
  const target = Math.floor(SR * 30);
  const out = loopExtendBeatPcm(beat, target, { bpm: 100 });
  assert.equal(out.looped, true);
  assert.equal(out.barAligned, true);
  assert.equal(out.pcm.left.length, target);
  assert.equal(out.pcm.right.length, target);
  assert.equal(out.loopLengthSamples, Math.round((240 / 100) * SR) * 4);
  assert.equal(out.loopStartSample % Math.round((240 / 100) * SR), 0, "loop starts on a bar");
  assert.ok(out.repeats >= 1);
  // Original audio untouched up to the crossfade into the first repeat.
  for (let i = 0; i < beat.left.length - out.crossfadeSamples; i += 997) {
    assert.equal(out.pcm.left[i], beat.left[i]);
  }
  // Extended region carries real energy (not silence padding).
  let sum = 0;
  for (let i = beat.left.length; i < target; i++) sum += out.pcm.left[i] ** 2;
  const extRmsDb = 20 * Math.log10(Math.sqrt(sum / (target - beat.left.length)));
  assert.ok(extRmsDb > -30, `extension RMS ${extRmsDb.toFixed(1)} dB`);
});

test("loop-extend without tempo: safe loop, exact length", () => {
  const beat = makeBeat(100, 16);
  const target = Math.floor(SR * 25.5);
  const out = loopExtendBeatPcm(beat, target, {});
  assert.equal(out.looped, true);
  assert.equal(out.barAligned, false);
  assert.equal(out.pcm.left.length, target);
  assert.ok(out.crossfadeSamples > 0);
  let peak = 0;
  for (let i = 0; i < target; i++) peak = Math.max(peak, Math.abs(out.pcm.left[i]));
  assert.ok(peak <= 1.05, `peak ${peak} (crossfade must not stack)`);
});

test("loop-extend is a no-op when vocals fit inside the beat", () => {
  const beat = makeBeat(100, 16);
  const out = loopExtendBeatPcm(beat, SR * 10, { bpm: 100 });
  assert.equal(out.looped, false);
  assert.equal(out.pcm.left.length, beat.left.length);
});

test("loop-extend handles a target barely past the end", () => {
  const beat = makeBeat(100, 16);
  const target = beat.left.length + 1000;
  const out = loopExtendBeatPcm(beat, target, { bpm: 100 });
  assert.equal(out.pcm.left.length, target);
  assert.equal(out.looped, true);
});

console.log(`\n${passed} beat-qc tests passed`);
