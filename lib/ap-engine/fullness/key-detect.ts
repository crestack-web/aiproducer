/**
 * Lightweight key/chroma estimate from instrumental PCM.
 * Not a full chord tracker — enough to gate harmony generation.
 */
import { stereoToMono, rmsOf } from "../dsp";
import type { PcmStereo } from "../types";

export type KeyEstimate = {
  /** Pitch class 0–11 (C=0) */
  root: number;
  mode: "major" | "minor" | "unknown";
  confidence: "high" | "medium" | "low" | "none";
  notes: string[];
};

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/**
 * Chroma via Hann-windowed Goertzel filters at exact pitch-class centres
 * (octaves 2-5, lower octaves weighted more so the bass root counts).
 * Round 2 rewrite: the previous stepped correlator sampled every
 * sr/freq/8-th sample but timed it as i/sr, correlating at the wrong
 * frequency entirely — a C-major pad estimated as F# minor with zero
 * margin, and even after the time-base fix the unwindowed rectangular
 * correlation leaked across all pitch classes. Goertzel recurrence is
 * O(1) per sample with no per-sample trig.
 */
function chromaVector(mono: Float32Array, sr: number): Float32Array {
  const chroma = new Float32Array(12);
  const win = Math.min(mono.length, Math.floor(sr * 0.5));
  if (win < 1024) return chroma;
  const hops = 8;
  const octWeights: [number, number][] = [
    [2, 1],
    [3, 0.85],
    [4, 0.65],
    [5, 0.45],
  ];
  for (let h = 0; h < hops; h++) {
    const start = Math.floor(((mono.length - win) * h) / Math.max(1, hops - 1));
    for (let pc = 0; pc < 12; pc++) {
      for (const [oct, weight] of octWeights) {
        const freq = 440 * Math.pow(2, (pc - 9) / 12 + (oct - 4)); // A4=440, pc 9 = A
        if (freq < 55 || freq > sr * 0.4) continue;
        const w = (2 * Math.PI * freq) / sr;
        const coeff = 2 * Math.cos(w);
        let s1 = 0;
        let s2 = 0;
        for (let i = 0; i < win; i++) {
          const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (win - 1)));
          const x = (mono[start + i] || 0) * hann;
          const s0 = x + coeff * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
        chroma[pc] += (Math.sqrt(power) / win) * weight;
      }
    }
  }
  let max = 1e-9;
  for (let i = 0; i < 12; i++) max = Math.max(max, chroma[i]);
  for (let i = 0; i < 12; i++) chroma[i] /= max;
  return chroma;
}

// Krumhansl-Schmuckler key profiles. The old binary in/out-of-scale
// templates made relative major/minor score EXACTLY equal (identical pitch
// sets), so the margin was always 0 and confidence could never rise above
// "none" — the estimate was unusable as a gate even when the root was right.
const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function profileCorrelation(chroma: Float32Array, profile: number[], root: number): number {
  let mc = 0;
  let mp = 0;
  for (let i = 0; i < 12; i++) {
    mc += chroma[i];
    mp += profile[i];
  }
  mc /= 12;
  mp /= 12;
  let num = 0;
  let dc = 0;
  let dp = 0;
  for (let i = 0; i < 12; i++) {
    const c = chroma[i] - mc;
    const pr = profile[(i - root + 12) % 12] - mp;
    num += c * pr;
    dc += c * c;
    dp += pr * pr;
  }
  if (dc < 1e-12 || dp < 1e-12) return 0;
  return num / Math.sqrt(dc * dp);
}

export function estimateKeyFromBeat(beat: PcmStereo): KeyEstimate {
  const mono = stereoToMono(beat);
  if (rmsOf(mono) < 1e-5) {
    return { root: 0, mode: "unknown", confidence: "none", notes: ["silent_beat"] };
  }
  const chroma = chromaVector(mono, beat.sampleRate);
  let best = { root: 0, mode: "major" as "major" | "minor", score: -2 };
  const scores: number[] = [];
  for (let r = 0; r < 12; r++) {
    const maj = profileCorrelation(chroma, KS_MAJOR, r);
    const min = profileCorrelation(chroma, KS_MINOR, r);
    scores.push(maj, min);
    if (maj > best.score) best = { root: r, mode: "major", score: maj };
    if (min > best.score) best = { root: r, mode: "minor", score: min };
  }
  scores.sort((a, b) => b - a);
  const margin = scores[0] - (scores[1] || 0);
  let confidence: KeyEstimate["confidence"] = "low";
  if (best.score > 0.75 && margin > 0.08) confidence = "high";
  else if (best.score > 0.6 && margin > 0.03) confidence = "medium";
  else if (best.score < 0.45) confidence = "none";

  return {
    root: best.root,
    mode: best.mode,
    confidence,
    notes: [`key:${NOTE_NAMES[best.root]} ${best.mode}`, `margin:${margin.toFixed(2)}`],
  };
}
