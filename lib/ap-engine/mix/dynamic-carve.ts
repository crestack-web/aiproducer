/**
 * Vocal-keyed dynamic EQ on the beat ("beat makes room for the vocal").
 *
 *  - Presence band ~2.8 kHz (Q ~1.2): dips up to -3 dB (-4 dB inside choruses)
 *  - Mid band ~1.05 kHz (Q ~0.9): dips up to -1.4 dB (-1.7 dB inside choruses).
 *    Round 2: the 600-1800 Hz formant/intelligibility region had no carve at
 *    all (measured -0.35 dB at 1050 Hz from the neighbouring bands' skirts),
 *    so dense beats masked exactly where a phone vocal carries its words.
 *  - Low-mid band ~320 Hz (Q ~1.0): dips up to -1.5 dB
 * Both driven by the lead vocal envelope (attack ~10 ms, release ~150 ms).
 *
 * Implementation: y = x - (1 - G(t)) * BP(x), where BP is an RBJ constant 0 dB-peak
 * band-pass. With G = 1 the output is exactly the input, so the beat is untouched
 * whenever the vocal is silent. O(n), one band copy per channel per band.
 */
import type { PcmStereo } from "../types";

export type DynamicCarveOptions = {
  presenceHz?: number;
  presenceQ?: number;
  presenceMaxDb?: number;
  chorusPresenceMaxDb?: number;
  lowMidHz?: number;
  lowMidQ?: number;
  lowMidMaxDb?: number;
  midHz?: number;
  midQ?: number;
  midMaxDb?: number;
  chorusMidMaxDb?: number;
  attackMs?: number;
  releaseMs?: number;
  /** Sample ranges (beat timeline) treated as chorus — deeper presence dip. */
  chorusRanges?: { start: number; end: number }[];
};

export type DynamicCarveReport = {
  applied: boolean;
  maxPresenceDipDb: number;
  maxLowMidDipDb: number;
  maxMidDipDb: number;
  skippedReason?: string;
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** RBJ band-pass (constant 0 dB peak gain), in place. */
export function bandpassInPlace(buf: Float32Array, freq: number, sampleRate: number, q: number): void {
  const f = clamp(freq, 20, sampleRate * 0.45);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.1, q));
  const a0 = 1 + alpha;
  const b0 = alpha / a0;
  const b2 = -alpha / a0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] || 0;
    const y = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    buf[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
}

/**
 * Apply the vocal-keyed dynamic carve to `beat` in place.
 * `vocalKey` is a per-sample amplitude signal of the lead vocal on the beat timeline
 * (e.g. |L|+|R| of the lead layers); it is smoothed here.
 */
export function applyDynamicVocalCarve(
  beat: PcmStereo,
  vocalKey: Float32Array,
  opts: DynamicCarveOptions = {}
): DynamicCarveReport {
  const sr = beat.sampleRate;
  const n = Math.min(beat.left.length, beat.right.length, vocalKey.length);
  const report: DynamicCarveReport = { applied: false, maxPresenceDipDb: 0, maxLowMidDipDb: 0, maxMidDipDb: 0 };
  if (n < 16 || !(sr > 0)) {
    report.skippedReason = "too_short";
    return report;
  }
  const presenceHz = opts.presenceHz ?? 2800;
  const presenceQ = opts.presenceQ ?? 1.2;
  const presenceMaxDb = clamp(opts.presenceMaxDb ?? 3, 0, 4);
  const chorusMaxDb = clamp(opts.chorusPresenceMaxDb ?? 4, 0, 4);
  const lowMidHz = opts.lowMidHz ?? 320;
  const lowMidQ = opts.lowMidQ ?? 1.0;
  const lowMidMaxDb = clamp(opts.lowMidMaxDb ?? 1.5, 0, 1.5);
  const midHz = opts.midHz ?? 1050;
  const midQ = opts.midQ ?? 0.9;
  const midMaxDb = clamp(opts.midMaxDb ?? 1.4, 0, 2);
  const chorusMidMaxDb = clamp(opts.chorusMidMaxDb ?? 1.7, 0, 2.2);
  const atk = Math.exp(-1 / ((clamp(opts.attackMs ?? 10, 0.5, 200) / 1000) * sr));
  const rel = Math.exp(-1 / ((clamp(opts.releaseMs ?? 150, 5, 2000) / 1000) * sr));

  // Smoothed key envelope
  const env = new Float32Array(n);
  let e = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(vocalKey[i] || 0);
    e = a > e ? atk * e + (1 - atk) * a : rel * e + (1 - rel) * a;
    env[i] = e;
    if (e > peak) peak = e;
  }
  if (peak < 1e-5) {
    report.skippedReason = "silent_key";
    return report;
  }
  // Reference = power mean of the envelope where the vocal is clearly present
  const floor = Math.max(1e-5, peak * 0.01);
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    const v = env[i] || 0;
    if (v > floor) {
      sum += v * v;
      cnt++;
    }
  }
  if (cnt === 0) {
    report.skippedReason = "silent_key";
    return report;
  }
  const refDb = 10 * Math.log10(sum / cnt);
  const startDb = refDb - 18; // dip starts 18 dB under the typical sung level
  const fullDb = refDb - 6; // full depth 6 dB under it

  // amount 0..1 per sample (reuse env buffer)
  for (let i = 0; i < n; i++) {
    const v = env[i] || 0;
    const vDb = v > 1e-9 ? 20 * Math.log10(v) : -180;
    env[i] = clamp((vDb - startDb) / (fullDb - startDb), 0, 1);
  }

  // Per-sample presence depth (chorus deeper)
  const chorus = new Uint8Array(n);
  for (const r of opts.chorusRanges || []) {
    const s0 = clamp(Math.floor(r.start), 0, n);
    const s1 = clamp(Math.floor(r.end), 0, n);
    for (let i = s0; i < s1; i++) chorus[i] = 1;
  }

  for (const ch of [beat.left, beat.right]) {
    const pres = new Float32Array(ch.subarray(0, n));
    bandpassInPlace(pres, presenceHz, sr, presenceQ);
    const low = lowMidMaxDb > 0.05 ? new Float32Array(ch.subarray(0, n)) : null;
    if (low) bandpassInPlace(low, lowMidHz, sr, lowMidQ);
    const mid = midMaxDb > 0.05 ? new Float32Array(ch.subarray(0, n)) : null;
    if (mid) bandpassInPlace(mid, midHz, sr, midQ);
    for (let i = 0; i < n; i++) {
      const amt = env[i] || 0;
      if (amt <= 0) continue;
      const pDb = amt * (chorus[i] ? chorusMaxDb : presenceMaxDb);
      const gp = Math.pow(10, -pDb / 20);
      let y = (ch[i] || 0) - (1 - gp) * (pres[i] || 0);
      if (pDb > report.maxPresenceDipDb) report.maxPresenceDipDb = pDb;
      if (low) {
        const lDb = amt * lowMidMaxDb;
        const gl = Math.pow(10, -lDb / 20);
        y -= (1 - gl) * (low[i] || 0);
        if (lDb > report.maxLowMidDipDb) report.maxLowMidDipDb = lDb;
      }
      if (mid) {
        const mDb = amt * (chorus[i] ? chorusMidMaxDb : midMaxDb);
        const gm = Math.pow(10, -mDb / 20);
        y -= (1 - gm) * (mid[i] || 0);
        if (mDb > report.maxMidDipDb) report.maxMidDipDb = mDb;
      }
      ch[i] = y;
    }
  }
  report.applied = report.maxPresenceDipDb > 0.05;
  report.maxPresenceDipDb = Math.round(report.maxPresenceDipDb * 100) / 100;
  report.maxLowMidDipDb = Math.round(report.maxLowMidDipDb * 100) / 100;
  report.maxMidDipDb = Math.round(report.maxMidDipDb * 100) / 100;
  return report;
}
