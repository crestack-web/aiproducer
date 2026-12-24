/**
 * Lead vocal dynamics: short-term ride -> serial compression (fast + slow) -> parallel crush.
 *
 * Replaces the single static lead compressor so quiet words no longer drop under the beat.
 * Pure TypeScript, O(n). Callers must wrap processLeadDynamics in try/catch and fall
 * back to the previous single-compressor path on error.
 */
import {
  applyGainStereo,
  cloneStereo,
  compressStereo,
  dbToGain,
  saturateInPlace,
} from "../dsp";
import type { PcmStereo } from "../types";

export type LeadDynamicsReport = {
  applied: boolean;
  rideApplied: boolean;
  rideMinDb: number;
  rideMaxDb: number;
  rideRangeDb: number;
  fastThresholdDb: number | null;
  slowThresholdDb: number | null;
  parallelMix: number;
  notes: string[];
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Mono RMS level (dBFS) over active 50 ms blocks only (blocks above gateDb).
 * Returns -120 when nothing is active.
 */
export function activeLevelDb(pcm: PcmStereo, gateDb = -45): number {
  const sr = pcm.sampleRate || 48000;
  const n = Math.min(pcm.left.length, pcm.right.length);
  const block = Math.max(64, Math.floor(sr * 0.05));
  const gate = dbToGain(gateDb);
  const gateSq = gate * gate;
  let sum = 0;
  let count = 0;
  for (let s = 0; s < n; s += block) {
    const e = Math.min(n, s + block);
    let bs = 0;
    for (let i = s; i < e; i++) {
      const m = 0.5 * ((pcm.left[i] || 0) + (pcm.right[i] || 0));
      bs += m * m;
    }
    const len = e - s;
    if (len > 0 && bs / len > gateSq) {
      sum += bs;
      count += len;
    }
  }
  if (count === 0 || sum <= 0) return -120;
  return 10 * Math.log10(sum / count);
}

function peakSafety(pcm: PcmStereo, ceiling = 0.98): void {
  let peak = 0;
  const n = Math.min(pcm.left.length, pcm.right.length);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(pcm.left[i] || 0);
    const b = Math.abs(pcm.right[i] || 0);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  if (peak > ceiling) applyGainStereo(pcm, (ceiling - 0.03) / peak);
}

/**
 * Short-term vocal ride: moves ~300 ms windows toward the take's active level
 * (max +/- maxDb), only where the voice is active, with smooth symmetric ramps.
 * Returns a NEW buffer (input untouched).
 */
export function rideVocalShortTerm(
  pcm: PcmStereo,
  opts?: { windowMs?: number; maxDb?: number; rampMs?: number; strength?: number }
): { pcm: PcmStereo; applied: boolean; minDb: number; maxDb: number } {
  const out = cloneStereo(pcm);
  const sr = out.sampleRate || 48000;
  const n = Math.min(out.left.length, out.right.length);
  const windowMs = clamp(opts?.windowMs ?? 300, 50, 2000);
  const maxDb = clamp(opts?.maxDb ?? 6, 0, 12);
  const rampMs = clamp(opts?.rampMs ?? 80, 10, 500);
  const strength = clamp(opts?.strength ?? 0.8, 0, 1);
  if (n < sr * 0.5 || maxDb <= 0 || strength <= 0) {
    return { pcm: out, applied: false, minDb: 0, maxDb: 0 };
  }

  const hop = Math.max(1, Math.round(sr * 0.01)); // 10 ms frames
  const nF = Math.ceil(n / hop);
  // Prefix sums of per-frame energy (Float64 for precision on long takes)
  const prefix = new Float64Array(nF + 1);
  const frameLen = new Float64Array(nF + 1);
  for (let f = 0; f < nF; f++) {
    const fa = f * hop;
    const fb = Math.min(n, fa + hop);
    let e = 0;
    for (let i = fa; i < fb; i++) {
      const m = 0.5 * ((out.left[i] || 0) + (out.right[i] || 0));
      e += m * m;
    }
    prefix[f + 1] = prefix[f] + e;
    frameLen[f + 1] = frameLen[f] + (fb - fa);
  }

  const targetDb = activeLevelDb(out, -50);
  if (targetDb <= -100) return { pcm: out, applied: false, minDb: 0, maxDb: 0 };
  const activeFloorDb = Math.max(-50, targetDb - 20);

  const half = Math.max(1, Math.round(windowMs / 10 / 2));
  const gainDb = new Float32Array(nF);
  const active = new Uint8Array(nF);
  for (let f = 0; f < nF; f++) {
    const lo = Math.max(0, f - half);
    const hi = Math.min(nF, f + half + 1);
    const e = prefix[hi] - prefix[lo];
    const len = Math.max(1, frameLen[hi] - frameLen[lo]);
    const ms = e / len;
    const winDb = ms > 1e-14 ? 10 * Math.log10(ms) : -140;
    if (winDb > activeFloorDb) {
      active[f] = 1;
      gainDb[f] = clamp(strength * (targetDb - winDb), -maxDb, maxDb);
    } else {
      gainDb[f] = 0;
    }
  }

  // Symmetric (forward + backward) one-pole smoothing in dB => ramps ~rampMs, no pre-echo lag
  const a = Math.exp(-(hop / sr) / (rampMs / 1000));
  let s = 0;
  for (let f = 0; f < nF; f++) {
    s = a * s + (1 - a) * gainDb[f];
    gainDb[f] = s;
  }
  s = 0;
  for (let f = nF - 1; f >= 0; f--) {
    s = a * s + (1 - a) * gainDb[f];
    gainDb[f] = s;
  }

  let minDb = 0;
  let maxSeen = 0;
  for (let f = 0; f < nF; f++) {
    if (!active[f]) continue;
    const g = gainDb[f];
    if (g < minDb) minDb = g;
    if (g > maxSeen) maxSeen = g;
  }

  const lin = new Float32Array(nF);
  for (let f = 0; f < nF; f++) lin[f] = dbToGain(gainDb[f]);
  for (let i = 0; i < n; i++) {
    const pos = i / hop - 0.5;
    const f0 = clamp(Math.floor(pos), 0, nF - 1);
    const f1 = Math.min(nF - 1, f0 + 1);
    const frac = clamp(pos - f0, 0, 1);
    const g = lin[f0] * (1 - frac) + lin[f1] * frac;
    out.left[i] = (out.left[i] || 0) * g;
    out.right[i] = (out.right[i] || 0) * g;
  }
  peakSafety(out);
  const applied = maxSeen - minDb > 0.2;
  return { pcm: out, applied, minDb, maxDb: maxSeen };
}

/**
 * Serial compression: fast stage (~4:1, 3 ms / 60 ms, ~2-4 dB GR) then slow stage
 * (~2:1, 20 ms / 200 ms, ~1-2 dB GR). Thresholds track the take's active level so the
 * gain reduction lands in range regardless of input level. In place.
 */
export function serialLeadCompression(pcm: PcmStereo): { fastThresholdDb: number; slowThresholdDb: number } | null {
  const lvl = activeLevelDb(pcm);
  if (lvl <= -60) return null;
  // Detector is PEAK (dsp.ts envelopeFollow), lvl is active RMS. Thresholds at
  // RMS+3 put sustained peaks ~12 dB over a 4:1 fast stage = ~9 dB GR (design
  // said 2-4), flattening consonants and pumping room tone. Crest-aware
  // thresholds + gentler ratio/release land GR in the designed range.
  const fastThresholdDb = lvl + 7;
  compressStereo(pcm, {
    thresholdDb: fastThresholdDb,
    ratio: 3,
    attackMs: 5,
    releaseMs: 90,
    makeupDb: 1,
  });
  const lvl2 = activeLevelDb(pcm);
  const slowThresholdDb = lvl2 + 3;
  compressStereo(pcm, {
    thresholdDb: slowThresholdDb,
    ratio: 1.8,
    attackMs: 25,
    releaseMs: 220,
    makeupDb: 0.5,
  });
  return { fastThresholdDb, slowThresholdDb };
}

/**
 * Parallel crush: blend `mix` (default 18%) of a heavily compressed (8:1, fast)
 * + lightly saturated copy, level-matched to the dry. In place.
 */
export function parallelLeadCrush(pcm: PcmStereo, mix = 0.18): number {
  const m = clamp(mix, 0, 0.3);
  if (m < 0.02) return 0;
  const lvl = activeLevelDb(pcm);
  if (lvl <= -60) return 0;
  const wet = cloneStereo(pcm);
  compressStereo(wet, {
    thresholdDb: lvl - 6,
    ratio: 8,
    attackMs: 1,
    releaseMs: 50,
    makeupDb: 0,
  });
  saturateInPlace(wet.left, 0.15);
  saturateInPlace(wet.right, 0.15);
  const lvlW = activeLevelDb(wet);
  if (lvlW > -100) applyGainStereo(wet, dbToGain(clamp(lvl - lvlW, -12, 12)));
  const n = Math.min(pcm.left.length, pcm.right.length, wet.left.length, wet.right.length);
  // True crossfade (was dry + wet*m: +level and +noise floor on every lead).
  for (let i = 0; i < n; i++) {
    pcm.left[i] = (pcm.left[i] || 0) * (1 - m) + (wet.left[i] || 0) * m;
    pcm.right[i] = (pcm.right[i] || 0) * (1 - m) + (wet.right[i] || 0) * m;
  }
  peakSafety(pcm);
  return m;
}

/**
 * Full lead chain: ride -> fast comp -> slow comp -> parallel crush.
 * Returns a NEW buffer; throws on unexpected errors (caller falls back).
 */
export function processLeadDynamics(
  pcm: PcmStereo,
  opts?: { parallel?: boolean }
): { pcm: PcmStereo; report: LeadDynamicsReport } {
  const notes: string[] = [];
  const ride = rideVocalShortTerm(pcm, { windowMs: 300, maxDb: 6, rampMs: 80, strength: 0.8 });
  const out = ride.pcm;
  notes.push(
    ride.applied
      ? `ride:${ride.minDb.toFixed(1)}..+${ride.maxDb.toFixed(1)}dB`
      : "ride:skipped"
  );
  const comp = serialLeadCompression(out);
  notes.push(comp ? "serial_comp:4:1+2:1" : "serial_comp:skipped_silent");
  const par = opts?.parallel === false ? 0 : parallelLeadCrush(out, 0.18);
  notes.push(
    par > 0
      ? `parallel:${Math.round(par * 100)}%`
      : opts?.parallel === false
        ? "parallel:skipped_console"
        : "parallel:skipped"
  );
  for (let i = 0; i < out.left.length; i++) {
    if (!Number.isFinite(out.left[i]) || !Number.isFinite(out.right[i])) {
      throw new Error("lead dynamics produced non-finite samples");
    }
  }
  return {
    pcm: out,
    report: {
      applied: true,
      rideApplied: ride.applied,
      rideMinDb: Math.round(ride.minDb * 10) / 10,
      rideMaxDb: Math.round(ride.maxDb * 10) / 10,
      rideRangeDb: Math.round((ride.maxDb - ride.minDb) * 10) / 10,
      fastThresholdDb: comp ? Math.round(comp.fastThresholdDb * 10) / 10 : null,
      slowThresholdDb: comp ? Math.round(comp.slowThresholdDb * 10) / 10 : null,
      parallelMix: par,
      notes,
    },
  };
}
