/**
 * Produce "final four" checks (pure, no network):
 *   1. windowed-sinc resampler accuracy + anti-aliasing
 *   2. phrase-aware comping only switches at quiet points
 *   3. gentle pitch: stable take skipped, stereo preserved
 *   4. QC-act decision helper: one bounded action
 * Run: npm run test:produce-final-four
 */
import assert from "node:assert/strict";
import { resampleSinc } from "../lib/ap-engine/ingestion/resample-sinc";
import { planPhraseComp, stitchBestPhrases } from "../lib/ap-engine/production/comping";
import { polishVocalLayer } from "../lib/ap-engine/pitch";
import { decideQcAction, QC_ACT_MAX_GAIN_DB } from "../lib/ap-engine/qc/act";
import type { PcmStereo } from "../lib/ap-engine/types";

let failures = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.error(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function sine(freq: number, sr: number, seconds: number, amp = 0.5): Float32Array {
  const n = Math.round(sr * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sr);
  return out;
}

function rms(x: Float32Array, a = 0, b = x.length): number {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, b - a));
}

// ---------------------------------------------------------------- 1. resampler
check("resampler 48k->44.1k keeps a 1 kHz sine within 0.2 dB", () => {
  const x = sine(1000, 48000, 1, 0.5);
  const y = resampleSinc(x, 48000, 44100);
  assert.equal(y.length, Math.floor(x.length * (44100 / 48000)));
  const m = Math.floor(y.length * 0.1);
  const ratio = rms(y, m, y.length - m) / rms(x, Math.floor(x.length * 0.1), x.length - Math.floor(x.length * 0.1));
  const db = 20 * Math.log10(ratio);
  assert.ok(Math.abs(db) <= 0.2, `level change ${db.toFixed(3)} dB`);
});

check("resampler 48k->32k attenuates a 21 kHz tone by >= 40 dB", () => {
  const x = sine(21000, 48000, 1, 0.5);
  const y = resampleSinc(x, 48000, 32000);
  const m = Math.floor(y.length * 0.1);
  const att = 20 * Math.log10(rms(y, m, y.length - m) / rms(x) + 1e-12);
  assert.ok(att <= -40, `attenuation only ${att.toFixed(1)} dB`);
});

// ---------------------------------------------------------------- 2. comping
function phraseTake(sr: number, opts: { shiftMs: number; noisyPhrase: number; gain: number }): PcmStereo {
  // 4 phrases of 0.9 s separated by 0.35 s gaps, starting at 0.3 s.
  const n = Math.round(sr * 5.6);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const shift = Math.round((opts.shiftMs / 1000) * sr);
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff - 0.5;
  };
  for (let p = 0; p < 4; p++) {
    const start = Math.round((0.3 + p * 1.25) * sr) + shift;
    const len = Math.round(0.9 * sr);
    for (let i = 0; i < len; i++) {
      const j = start + i;
      if (j < 0 || j >= n) continue;
      const env = Math.min(1, i / (0.02 * sr), (len - i) / (0.02 * sr));
      let v = 0.3 * env * Math.sin((2 * Math.PI * (220 + 40 * p) * i) / sr);
      // Unstable phrase: amplitude flutter + noise bursts
      if (p === opts.noisyPhrase) v *= 0.5 + 0.5 * Math.abs(Math.sin((2 * Math.PI * 9 * i) / sr)) + 0.6 * rnd();
      left[j] = v * opts.gain;
      right[j] = v * opts.gain * 0.9;
    }
  }
  return { left, right, sampleRate: sr };
}

check("comping never switches where the reference envelope is above -30 dBFS", () => {
  const sr = 44100;
  const a = phraseTake(sr, { shiftMs: 0, noisyPhrase: 1, gain: 1 });
  const b = phraseTake(sr, { shiftMs: 25, noisyPhrase: 2, gain: 0.7 });
  const plan = planPhraseComp([a, b], 450);
  const half = Math.floor(plan.fadeSamples / 2);
  const quiet = Math.pow(10, -30 / 20);
  for (const s of plan.boundaries) {
    const l = rms(a.left, Math.max(0, s - half), Math.min(a.left.length, s + half));
    assert.ok(l < quiet, `boundary at ${(s / sr).toFixed(3)} s has ref level ${(20 * Math.log10(l + 1e-12)).toFixed(1)} dBFS`);
  }
  assert.ok(plan.switchPoints.every((s) => plan.boundaries.includes(s)), "switch outside a boundary");
  assert.ok(Math.abs(plan.lagsSamples[1] - Math.round(0.025 * sr)) <= Math.round(0.006 * sr), `lag ${plan.lagsSamples[1]}`);
  const out = stitchBestPhrases([a, b], 450);
  assert.equal(out.pcm.left.length, plan.n);
  assert.ok(out.switches >= 0);
});

// ---------------------------------------------------------------- 3. pitch
function stereoSine(freq: number, sr: number, seconds: number, rightGain: number): PcmStereo {
  const m = sine(freq, sr, seconds, 0.4);
  const right = new Float32Array(m.length);
  for (let i = 0; i < m.length; i++) right[i] = m[i] * rightGain;
  return { left: m, right, sampleRate: sr };
}

function differs(p: PcmStereo): boolean {
  let d = 0;
  for (let i = 0; i < p.left.length; i++) d += Math.abs((p.left[i] || 0) - (p.right[i] || 0));
  return d / Math.max(1, p.left.length) > 1e-4;
}

check("gentle pitch skips a stable sine (pitch_skipped_stable)", () => {
  const res = polishVocalLayer({ pcm: stereoSine(220, 44100, 2.5, 0.6), role: "lead", genre: null });
  assert.ok(res.decision.notes.includes("pitch_skipped_stable"), `notes: ${res.decision.notes.join(",")}`);
  assert.equal(res.applied, false);
  assert.ok(differs(res.pcm), "stereo collapsed");
});

check("gentle pitch keeps stereo on a detuned take", () => {
  // ~+47 cents above A3
  const res = polishVocalLayer({ pcm: stereoSine(226, 44100, 2.5, 0.6), role: "lead", genre: null });
  assert.ok(differs(res.pcm), "L == R after pitch polish");
  assert.ok((res.qc.maxCorrectionCents || 0) <= 40 * 1.5 + 1, `max correction ${res.qc.maxCorrectionCents}`);
});

// ---------------------------------------------------------------- 4. QC act
check("QC balance outside range -> exactly one action, |gain| <= 4 dB", () => {
  const buried = decideQcAction({ balanceLu: -9, mixClipRatio: 0, loudnessLufs: -10, truePeakDb: -1.2 });
  assert.equal(buried.action, "beat_gain");
  assert.ok(buried.gainDb < 0 && Math.abs(buried.gainDb) <= QC_ACT_MAX_GAIN_DB, `gain ${buried.gainDb}`);

  const loud = decideQcAction({ balanceLu: 8, mixClipRatio: 0, loudnessLufs: -10, truePeakDb: -1.2 });
  assert.equal(loud.action, "vocal_gain");
  assert.ok(loud.gainDb < 0 && Math.abs(loud.gainDb) <= QC_ACT_MAX_GAIN_DB, `gain ${loud.gainDb}`);

  const fine = decideQcAction({ balanceLu: 2, mixClipRatio: 0, loudnessLufs: -10, truePeakDb: -1.2 });
  assert.equal(fine.action, "none");
  assert.equal(fine.gainDb, 0);

  const clip = decideQcAction({ balanceLu: 2, mixClipRatio: 0.01, loudnessLufs: -10, truePeakDb: -1.2 });
  assert.notEqual(clip.action, "none");
  assert.ok(Math.abs(clip.gainDb) <= QC_ACT_MAX_GAIN_DB);
});

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall produce final-four checks passed");
