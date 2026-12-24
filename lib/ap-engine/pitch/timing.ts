import type { PcmStereo } from "../types";
import type { VocalRole } from "../roles";
import { stereoToMono, monoToStereo, cloneStereo } from "../dsp";

/**
 * Support-layer timing alignment (round 2 rewrite).
 *
 * Before: the whole layer shifted by the delta between the single strongest
 * onset in the layer and the single strongest onset in the lead, gated by
 * tightness >= 0.2 — but decideVocalPolish gave doubles 0.12, adlibs 0.1
 * (and adlibs/leads were excluded here anyway), so timing correction was
 * dead code for every role. At tightness 1 it overshot a +25 ms double by
 * shifting -40 ms (strongest phrases need not correspond).
 *
 * Now: onset-envelope cross-correlation over lags of +/-60 ms. The shift is
 * applied only when the correlation peak is convincing (normalised peak
 * >= 0.35 and clearly above the median lag score), capped by tightness
 * (40 ms * tightness) and skipped below 4 ms. Doubles only: leads have no
 * beat-grid reference here, harmonies/backgrounds keep organic micro-timing,
 * adlibs are intentionally off-grid.
 */

function onsetStrength(mono: Float32Array, sampleRate: number, hop: number): Float32Array {
  const n = Math.ceil(mono.length / hop);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = i * hop;
    const b = Math.min(mono.length, a + hop);
    let s = 0;
    for (let j = a; j < b; j++) s += Math.abs(mono[j] || 0);
    env[i] = s / Math.max(1, b - a);
  }
  const str = new Float32Array(n);
  for (let i = 1; i < n; i++) str[i] = Math.max(0, env[i] - env[i - 1]);
  return str;
}

function delaySamples(pcm: PcmStereo, offset: number): PcmStereo {
  const n = pcm.left.length;
  const out = cloneStereo(pcm);
  const o = Math.round(offset);
  if (o === 0) return out;
  out.left.fill(0);
  out.right.fill(0);
  for (let i = 0; i < n; i++) {
    const src = i - o;
    if (src < 0 || src >= n) continue;
    out.left[i] = pcm.left[src] || 0;
    out.right[i] = pcm.right[src] || 0;
  }
  return out;
}

export type TimingAlignment = {
  /** Shift to apply to the layer, ms (negative = move earlier). */
  shiftMs: number;
  /** Normalised correlation at the chosen lag (0 when not applied). */
  confidence: number;
};

/**
 * Estimate the lag of `layer` relative to `leadReference` from onset
 * envelopes. Positive lagMs means the layer is late and should move earlier.
 */
export function estimateOnsetLagMs(
  layer: PcmStereo,
  leadReference: PcmStereo,
  maxLagMs = 60
): TimingAlignment {
  const sr = layer.sampleRate;
  if (!(sr > 0) || leadReference.sampleRate !== sr) return { shiftMs: 0, confidence: 0 };
  const hop = Math.max(1, Math.floor(sr * 0.005)); // 5 ms
  const a = onsetStrength(stereoToMono(layer), sr, hop);
  const b = onsetStrength(stereoToMono(leadReference), sr, hop);
  const n = Math.min(a.length, b.length);
  if (n < 40) return { shiftMs: 0, confidence: 0 };
  let ea = 0;
  let eb = 0;
  for (let i = 0; i < n; i++) {
    ea += a[i] * a[i];
    eb += b[i] * b[i];
  }
  if (ea < 1e-12 || eb < 1e-12) return { shiftMs: 0, confidence: 0 };
  const norm = Math.sqrt(ea * eb);
  const maxLag = Math.max(1, Math.floor(maxLagMs / 5));
  const scores: number[] = [];
  let bestLag = 0;
  let bestScore = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    // lag > 0: layer onsets occur `lag` hops after the lead's.
    let s = 0;
    const start = Math.max(0, lag);
    const end = Math.min(n, n + lag);
    for (let i = start; i < end; i++) s += a[i] * b[i - lag];
    const score = s / norm;
    scores.push(score);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  const sorted = [...scores].sort((x, y) => x - y);
  const median = sorted[Math.floor(sorted.length / 2)] || 0;
  // Confidence gate: a real alignment peak stands well above typical lags.
  if (bestScore < 0.35 || bestScore < median + 0.15) {
    return { shiftMs: 0, confidence: Math.max(0, bestScore) };
  }
  // Parabolic interpolation around the peak for sub-hop accuracy.
  const idx = bestLag + maxLag;
  const y0 = scores[idx - 1] ?? bestScore;
  const y1 = bestScore;
  const y2 = scores[idx + 1] ?? bestScore;
  const denom = y0 - 2 * y1 + y2;
  const frac = denom !== 0 ? Math.max(-1, Math.min(1, (0.5 * (y0 - y2)) / denom)) : 0;
  const lagMs = (bestLag + frac) * 5;
  return { shiftMs: -lagMs, confidence: bestScore };
}

export function polishTiming(opts: {
  layer: PcmStereo;
  leadReference: PcmStereo | null;
  role: VocalRole;
  tightness: number;
}): { pcm: PcmStereo; shiftMs: number } {
  const { layer, leadReference, role, tightness } = opts;
  // Doubles only (see header). Tightness scales the maximum shift.
  if (!leadReference || role !== "double" || tightness <= 0) {
    return { pcm: layer, shiftMs: 0 };
  }
  const est = estimateOnsetLagMs(layer, leadReference);
  if (est.shiftMs === 0) return { pcm: layer, shiftMs: 0 };
  const maxShiftMs = 40 * Math.min(1, tightness);
  const shiftMs = Math.max(-maxShiftMs, Math.min(maxShiftMs, est.shiftMs));
  if (Math.abs(shiftMs) < 4) return { pcm: layer, shiftMs: 0 };
  const shiftSamples = Math.round((shiftMs / 1000) * layer.sampleRate);
  return { pcm: delaySamples(layer, shiftSamples), shiftMs };
}

export function toMonoStereo(mono: Float32Array, sampleRate: number): PcmStereo {
  return monoToStereo(mono, sampleRate);
}
