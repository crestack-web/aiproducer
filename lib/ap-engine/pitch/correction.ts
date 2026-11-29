import type { DetectedNote, NotePitchDecision, PitchFrame } from "./types";

function buildCorrectionRatio(
  notes: DetectedNote[],
  decisions: NotePitchDecision[],
  sampleRate: number,
  length: number
): Float32Array {
  const ratio = new Float32Array(length);
  ratio.fill(1);
  for (let n = 0; n < notes.length; n++) {
    const d = decisions[n];
    if (!d || d.skip || Math.abs(d.correctionCents) < 1.5) continue;
    const note = notes[n];
    const start = Math.max(0, Math.floor(note.startTime * sampleRate));
    const end = Math.min(length, Math.floor(note.endTime * sampleRate));
    if (end <= start) continue;
    const appliedRatio = Math.pow(2, d.correctionCents / 1200);
    const rClamped = Math.max(0.85, Math.min(1.18, appliedRatio));
    const fade = Math.max(1, Math.floor(0.02 * sampleRate));
    for (let i = start; i < end; i++) {
      let env = 1;
      if (i - start < fade) env = (i - start) / fade;
      else if (end - i < fade) env = (end - i) / fade;
      ratio[i] = 1 + (rClamped - 1) * env;
    }
  }
  const smoothed = new Float32Array(length);
  const win = Math.max(1, Math.floor(0.012 * sampleRate));
  for (let i = 0; i < length; i++) {
    let s = 0,
      c = 0;
    for (let j = -win; j <= win; j++) {
      const k = i + j;
      if (k < 0 || k >= length) continue;
      s += ratio[k];
      c++;
    }
    smoothed[i] = c ? s / c : 1;
  }
  return smoothed;
}

function lerp(buf: Float32Array, pos: number): number {
  if (pos <= 0) return buf[0] || 0;
  if (pos >= buf.length - 1) return buf[buf.length - 1] || 0;
  const i = Math.floor(pos);
  const f = pos - i;
  return (buf[i] || 0) * (1 - f) + (buf[i + 1] || 0) * f;
}

/** Linear-interpolated read; out-of-range reads are silent. */
function at(buf: Float32Array, pos: number): number {
  if (pos < 0 || pos > buf.length - 1) return 0;
  const i = Math.floor(pos);
  const f = pos - i;
  return (buf[i] || 0) * (1 - f) + (buf[i + 1] || 0) * f;
}

/**
 * WSOLA time-stretch of `x` to exactly `outLen` samples (pitch unchanged).
 * Frames of ~30 ms are overlap-added at 50% with a Hann window; each frame's
 * read position is nudged (±tol) to the best waveform match with the natural
 * continuation of the previous frame, so periodic voices stay phase-coherent.
 */
function wsolaStretch(x: Float32Array, outLen: number, sampleRate: number): Float32Array {
  const N = Math.max(256, Math.round(0.03 * sampleRate) & ~1);
  const Hs = N / 2;
  const tol = Math.round(0.008 * sampleRate);
  const out = new Float32Array(outLen + N);
  const norm = new Float32Array(outLen + N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const scale = x.length / Math.max(1, outLen);
  const ref = new Float32Array((N >> 2) + 1);
  let prevIn = 0;
  for (let k = 0; k * Hs < outLen; k++) {
    const outPos = k * Hs;
    const nominal = outPos * scale;
    let best = Math.round(nominal);
    if (k > 0) {
      const natural = prevIn + Hs;
      let bestScore = -Infinity;
      const lo = Math.max(0, Math.round(nominal) - tol);
      const hi = Math.min(Math.max(0, x.length - N), Math.round(nominal) + tol);
      // Integer positions: read the arrays directly (same scores as at(), much faster).
      const xl = x.length;
      for (let i = 0; i < N; i += 4) {
        const q = natural + i;
        ref[i >> 2] = q >= 0 && q < xl ? x[q] : 0;
      }
      for (let c = lo; c <= hi; c += 2) {
        let sc = 0;
        for (let j = 0, r = 0; j < N; j += 4, r++) {
          const q = c + j;
          if (q < xl) sc += ref[r] * x[q];
        }
        if (sc > bestScore) { bestScore = sc; best = c; }
      }
    }
    for (let j = 0; j < N; j++) {
      out[outPos + j] += at(x, best + j) * win[j];
      norm[outPos + j] += win[j];
    }
    prevIn = best;
  }
  const res = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) res[i] = norm[i] > 1e-3 ? out[i] / norm[i] : 0;
  return res;
}

/** Shift pitch by `ratio` keeping length: resample (pitch+duration) then WSOLA back. */
export function pitchShiftSegment(x: Float32Array, ratio: number, sampleRate: number): Float32Array {
  if (Math.abs(ratio - 1) < 1e-4) return new Float32Array(x);
  const rsLen = Math.max(2, Math.round(x.length / ratio));
  const rs = new Float32Array(rsLen);
  for (let i = 0; i < rsLen; i++) rs[i] = at(x, i * ratio);
  return wsolaStretch(rs, x.length, sampleRate);
}

/**
 * Apply per-note pitch correction. Each corrected note is shifted as a whole
 * (vibrato and expression move with it) and crossfaded back into the take; gaps
 * and untouched notes are bit-for-bit original.
 *
 * (The previous grain loop re-read every grain around its own position, which
 * left the fundamental where it was — corrections were computed but inaudible.)
 */
export function applyPitchCorrection(
  mono: Float32Array,
  sampleRate: number,
  _frames: PitchFrame[],
  notes: DetectedNote[],
  decisions: NotePitchDecision[]
): { out: Float32Array; correctedSamples: number; maxAbsCents: number; meanAbsCents: number } {
  const out = new Float32Array(mono);
  let maxAbsCents = 0, sumAbsCents = 0, correctedSamples = 0;
  const pad = Math.round(0.03 * sampleRate);
  const fade = Math.max(1, Math.round(0.02 * sampleRate));
  for (let n = 0; n < notes.length; n++) {
    const d = decisions[n];
    if (!d || d.skip || Math.abs(d.correctionCents) < 1.5) continue;
    const note = notes[n];
    const ratio = Math.max(0.85, Math.min(1.18, Math.pow(2, d.correctionCents / 1200)));
    const cents = Math.abs(1200 * Math.log2(ratio));
    const s0 = Math.max(0, Math.floor(note.startTime * sampleRate) - pad);
    const s1 = Math.min(mono.length, Math.floor(note.endTime * sampleRate) + pad);
    if (s1 - s0 < fade * 3) continue;
    const shifted = pitchShiftSegment(mono.subarray(s0, s1), ratio, sampleRate);
    for (let i = s0; i < s1; i++) {
      const k = i - s0;
      let g = 1;
      if (k < fade) g = k / fade;
      else if (s1 - 1 - i < fade) g = (s1 - 1 - i) / fade;
      out[i] = out[i] * (1 - g) + shifted[k] * g;
    }
    correctedSamples += s1 - s0;
    maxAbsCents = Math.max(maxAbsCents, cents);
    sumAbsCents += cents * (s1 - s0);
  }
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0.98) {
    const g = 0.95 / peak;
    for (let i = 0; i < out.length; i++) out[i] *= g;
  }
  return {
    out,
    correctedSamples: Math.min(correctedSamples, mono.length),
    maxAbsCents,
    meanAbsCents: correctedSamples ? sumAbsCents / correctedSamples : 0,
  };
}
