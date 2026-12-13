/**
 * Commercial loudness mastering: genre loudness targets, a lookahead true-peak
 * limiter and an iterate-to-target loop measured in real BS.1770 LUFS.
 *
 * Pure TS, no I/O — safe to unit test (scripts/test-mastering-loudness.mts).
 *
 * Why: the previous chain capped the target at -9.5 LUFS (typically landed around
 * -10 to -10.5), limited with a 2 ms sample-peak limiter and then scaled the WHOLE
 * master down whenever an inter-sample peak exceeded the ceiling. Finished songs
 * read quieter than commercial releases.
 */
import type { PcmStereo } from "../types";
import { applyGainStereo, cloneStereo, dbToGain } from "../dsp";
import { measureIntegratedLufs, truePeakLinear } from "./lufs";
import { apEnvFlagEnabled } from "./env";

export const MASTER_CEILING_DBTP = -1.0;
export const DEFAULT_MASTER_TARGET_LUFS = -9.5;
/** Old typical rule-based target (agent targetFromStyle with default style) — test reference. */
export const LEGACY_MASTER_TARGET_LUFS = -10.5;
/** Default cap on limiter gain reduction for typical (p95) transient peaks (legacy, AP_LOUDNESS_V2=0). */
export const DEFAULT_MAX_LIMITER_GR_DB = 6;
/** Default GR cap with AP_LOUDNESS_V2 (env AP_MASTER_MAX_LIMIT_GR_DB still overrides). */
export const DEFAULT_MAX_LIMITER_GR_DB_V2 = 10;
/**
 * Default integrated master target with AP_LOUDNESS_V2 (env AP_MASTER_TARGET_LUFS overrides;
 * AP_LOUDNESS_V2=0 restores the genre table: R&B -10, pop/afro -9, acoustic -11, default -9.5).
 */
export const LOUD_MASTER_TARGET_LUFS = -8.0;

/**
 * AP_LOUDNESS_V2=0 restores: 6 dB GR cap, fixed 80 ms limiter release, no soft clipper,
 * mix-bus limiter and the duplicate post-agent true-peak passes in fast-produce.
 */
export function loudnessV2Enabled(): boolean {
  return apEnvFlagEnabled("AP_LOUDNESS_V2");
}

/** Soft clipper only runs when the loudness stage needs more than this much gain. */
export const SOFT_CLIP_MIN_GAIN_DB = 4;
/** Knee start as a fraction of the reference (−6 dB): everything below is untouched. */
const SOFT_CLIP_KNEE = 0.5;
/** Output ceiling headroom above the knee, as a fraction of the reference (tanh asymptote ≈ 0.96·ref). */
const SOFT_CLIP_RANGE = 0.46;

/**
 * Gentle tanh soft clipper, stereo, in place. Reference = max(full scale, signal peak):
 * samples below 0.5·ref pass bit-exact; above it the curve bends smoothly (slope 1 at the
 * knee) toward ≈0.96·ref, so the highest peak drops ≈1.25 dB. A −12 dBFS signal is untouched.
 * Returns the peak reduction in dB.
 */
export function softClipStereo(pcm: PcmStereo): number {
  const n = Math.min(pcm.left.length, pcm.right.length);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(pcm.left[i] || 0);
    const b = Math.abs(pcm.right[i] || 0);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  if (!(peak > 0)) return 0;
  const ref = Math.max(1, peak);
  const knee = SOFT_CLIP_KNEE * ref;
  const range = SOFT_CLIP_RANGE * ref;
  if (peak <= knee) return 0;
  const shape = (x: number): number => {
    const a = Math.abs(x);
    if (a <= knee) return x;
    const y = knee + range * Math.tanh((a - knee) / range);
    return x < 0 ? -y : y;
  };
  let outPeak = 0;
  for (let i = 0; i < n; i++) {
    const l = shape(pcm.left[i] || 0);
    const r = shape(pcm.right[i] || 0);
    pcm.left[i] = l;
    pcm.right[i] = r;
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > outPeak) outPeak = al;
    if (ar > outPeak) outPeak = ar;
  }
  return outPeak > 0 ? 20 * Math.log10(peak / outPeak) : 0;
}

/** Ordered: first matching group wins. Values are integrated LUFS at -1 dBTP. */
const GENRE_TARGETS: ReadonlyArray<{ keys: readonly string[]; lufs: number }> = [
  {
    keys: ["acoustic", "ballad", "jazz", "folk", "classical", "lofi", "lo-fi", "ambient", "worship"],
    lufs: -11,
  },
  { keys: ["r&b", "rnb", "r and b", "soul", "gospel"], lufs: -10 },
  {
    keys: [
      "afro",
      "amapiano",
      "pop",
      "hip",
      "rap",
      "trap",
      "drill",
      "dancehall",
      "edm",
      "house",
      "dance",
      "reggaeton",
      "electronic",
      "highlife",
      "street",
    ],
    lufs: -9,
  },
];

function envNumber(name: string): number | null {
  try {
    const raw = typeof process !== "undefined" && process.env ? process.env[name] : undefined;
    if (raw == null || String(raw).trim() === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/** Genre base target (no nudges). Env AP_MASTER_TARGET_LUFS overrides everything. */
export function genreTargetLufs(genre?: string | null): number {
  const env = envNumber("AP_MASTER_TARGET_LUFS");
  if (env != null) return Math.max(-16, Math.min(-6, env));
  if (loudnessV2Enabled()) return LOUD_MASTER_TARGET_LUFS;
  const g = String(genre ?? "").toLowerCase();
  if (!g.trim()) return DEFAULT_MASTER_TARGET_LUFS;
  for (const group of GENRE_TARGETS) {
    if (group.keys.some((k) => g.includes(k))) return group.lufs;
  }
  return DEFAULT_MASTER_TARGET_LUFS;
}

/**
 * Final master target: genre base + small, bounded vibe/mood/style nudges.
 * Nudges never move the target more than -1.5 / +1.0 LU from the genre base.
 */
export function resolveMasterTargetLufs(opts: {
  genre?: string | null;
  mood?: string | null;
  style?: number | null;
  nudgeDb?: number | null;
}): number {
  const base = genreTargetLufs(opts.genre);
  if (envNumber("AP_MASTER_TARGET_LUFS") != null) return base;
  // AP_LOUDNESS_V2: the loud default target is used as-is (no genre/vibe nudges).
  if (loudnessV2Enabled()) return base;
  let nudge = 0;
  const m = String(opts.mood ?? "").toLowerCase();
  if (m.includes("spacious") || m.includes("soft") || m.includes("dynamic")) nudge -= 1;
  if (typeof opts.style === "number" && Number.isFinite(opts.style) && opts.style < 0.33) nudge -= 0.5;
  if (typeof opts.nudgeDb === "number" && Number.isFinite(opts.nudgeDb)) nudge += opts.nudgeDb;
  nudge = Math.max(-1.5, Math.min(1.0, nudge));
  return Math.max(-13, Math.min(-7.5, base + nudge));
}

// ---------------------------------------------------------------------------
// Lookahead true-peak limiter
// ---------------------------------------------------------------------------

/** Catmull-Rom weights at t = 0.25 / 0.5 / 0.75 (inter-sample peak estimate, 4x). */
const CR_T = [0.25, 0.5, 0.75];
const CR_W: number[][] = CR_T.map((t) => {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    0.5 * (-t + 2 * t2 - t3),
    0.5 * (2 - 5 * t2 + 3 * t3),
    0.5 * (t + 4 * t2 - 3 * t3),
    0.5 * (-t2 + t3),
  ];
});

/** Per-frame peak of |L|,|R| including interpolated points around each sample. */
function interSamplePeaks(pcm: PcmStereo, n: number): Float32Array {
  const out = new Float32Array(n);
  const chans: Float32Array[] = [pcm.left, pcm.right];
  for (const x of chans) {
    for (let i = 0; i < n; i++) {
      const x0 = x[i] || 0;
      const a0 = Math.abs(x0);
      if (a0 > (out[i] || 0)) out[i] = a0;
      if (i + 1 >= n) continue;
      const xm1 = i > 0 ? x[i - 1] || 0 : x0;
      const x1 = x[i + 1] || 0;
      const x2 = i + 2 < n ? x[i + 2] || 0 : x1;
      let p = 0;
      for (let k = 0; k < 3; k++) {
        const w = CR_W[k]!;
        const v = Math.abs(w[0]! * xm1 + w[1]! * x0 + w[2]! * x1 + w[3]! * x2);
        if (v > p) p = v;
      }
      if (p > (out[i] || 0)) out[i] = p;
      if (p > (out[i + 1] || 0)) out[i + 1] = p;
    }
  }
  return out;
}

export type LimiterOptions = {
  /** Lookahead in ms (default 3). Gain reduction ramps in over this window before a peak. */
  lookaheadMs?: number;
  /** Release time constant in ms (default 80). Ignored when programRelease is true. */
  releaseMs?: number;
  /**
   * Program-dependent (dual) release: 40 ms after brief peaks, sliding up to 200 ms
   * the longer gain reduction has been held (full slow after ~300 ms of GR).
   */
  programRelease?: boolean;
};

/**
 * One lookahead limiter pass (stereo-linked). Returns the max gain reduction in dB.
 * Gain curve: sliding minimum of the required gain over the lookahead window,
 * exponential release, then a box smoother of the same length — every smoothed
 * value is <= the requirement at that sample, so no estimated peak exceeds the ceiling.
 */
function lookaheadLimitPass(pcm: PcmStereo, ceilingDb: number, opts?: LimiterOptions): number {
  const n = Math.min(pcm.left.length, pcm.right.length);
  if (!n) return 0;
  const sr = pcm.sampleRate || 48000;
  const ceil = dbToGain(ceilingDb);
  const lookMs = Math.max(0.5, Math.min(10, opts?.lookaheadMs ?? 3));
  const relMs = Math.max(10, Math.min(500, opts?.releaseMs ?? 80));
  const L = Math.max(1, Math.round((lookMs / 1000) * sr));

  const peaks = interSamplePeaks(pcm, n);
  const req = new Float32Array(n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const a = peaks[i] || 0;
    const r = a > ceil ? ceil / a : 1;
    req[i] = r;
    if (r < 1) any = true;
  }
  if (!any) return 0;

  // Sliding minimum over [i, i + L] (monotonic deque)
  const gmin = new Float32Array(n);
  const dq = new Int32Array(n + 1);
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let i = 0; i < n; i++) {
    const hi = Math.min(n - 1, i + L);
    while (next <= hi) {
      const rv = req[next] || 0;
      while (tail > head && (req[dq[tail - 1] || 0] || 0) >= rv) tail--;
      dq[tail++] = next++;
    }
    while (head < tail && (dq[head] || 0) < i) head++;
    gmin[i] = req[dq[head] || 0] || 0;
  }

  // Instant down, smooth exponential release (env <= gmin at every sample)
  const rel = Math.exp(-1 / ((relMs / 1000) * sr));
  const dual = opts?.programRelease === true;
  const relFast = Math.exp(-1 / (0.04 * sr));
  const relSlow = Math.exp(-1 / (0.2 * sr));
  const holdFull = Math.max(1, 0.3 * sr);
  let held = 0;
  let env = 1;
  for (let i = 0; i < n; i++) {
    const g = gmin[i] || 0;
    if (g < env) {
      env = g;
    } else {
      // Release coefficient: fixed, or interpolated fast→slow by how long GR was held.
      // Either way env rises toward g and never above it, so the ceiling is kept.
      const r = dual ? relFast + (relSlow - relFast) * Math.min(1, held / holdFull) : rel;
      env = r * env + (1 - r) * g;
    }
    if (dual) held = env < 0.995 ? held + 1 : Math.max(0, held - 4);
    gmin[i] = env;
  }

  // Box smoothing over L samples (window (i-L, i] — all values <= req[i])
  let acc = 0;
  let minG = 1;
  for (let i = 0; i < n; i++) {
    acc += gmin[i] || 0;
    if (i >= L) acc -= gmin[i - L] || 0;
    const g = Math.min(1, acc / Math.min(i + 1, L));
    if (g < minG) minG = g;
    pcm.left[i] = (pcm.left[i] || 0) * g;
    pcm.right[i] = (pcm.right[i] || 0) * g;
  }
  // Numerical safety on sample peaks only (should be a no-op)
  for (let i = 0; i < n; i++) {
    const l = pcm.left[i] || 0;
    const r = pcm.right[i] || 0;
    if (l > ceil) pcm.left[i] = ceil;
    else if (l < -ceil) pcm.left[i] = -ceil;
    if (r > ceil) pcm.right[i] = ceil;
    else if (r < -ceil) pcm.right[i] = -ceil;
  }
  return minG < 1 ? -20 * Math.log10(Math.max(1e-9, minG)) : 0;
}

export type TruePeakLimitResult = {
  maxGrDb: number;
  truePeakDb: number;
  passes: number;
  /** Static trim applied as a last resort (dB, <= 0). 0 in normal operation. */
  residualTrimDb: number;
};

/**
 * Lookahead true-peak limiter to `ceilingDb` dBTP. Verified with the 4x-oversampled
 * BS.1770 true-peak meter; if a residual over remains, the limiter re-runs with a
 * slightly lower internal ceiling (max 3 passes) instead of scaling the whole song down.
 */
export function truePeakLimitLookahead(
  pcm: PcmStereo,
  ceilingDb = MASTER_CEILING_DBTP,
  opts?: LimiterOptions
): TruePeakLimitResult {
  const ceil = dbToGain(ceilingDb);
  let work = ceilingDb - 0.05;
  let maxGr = 0;
  let passes = 0;
  let tp = truePeakLinear(pcm);
  for (let k = 0; k < 3; k++) {
    if (tp <= ceil * 1.0006) break;
    maxGr = Math.max(maxGr, lookaheadLimitPass(pcm, work, opts));
    passes++;
    tp = truePeakLinear(pcm);
    if (tp > ceil * 1.0006) {
      const overDb = 20 * Math.log10(tp / ceil);
      work -= overDb + 0.05;
    }
  }
  let residualTrimDb = 0;
  if (tp > ceil && tp > 1e-9) {
    const g = ceil / tp;
    applyGainStereo(pcm, g);
    residualTrimDb = 20 * Math.log10(g);
    tp = ceil;
  }
  return {
    maxGrDb: maxGr,
    truePeakDb: tp > 1e-12 ? 20 * Math.log10(tp) : -120,
    passes,
    residualTrimDb,
  };
}

// ---------------------------------------------------------------------------
// Iterate-to-target loudness
// ---------------------------------------------------------------------------

/** p95 of 50 ms block sample peaks (dBFS) over active blocks — "typical transient peak". */
function typicalPeakDb(pcm: PcmStereo): number {
  const n = Math.min(pcm.left.length, pcm.right.length);
  const sr = pcm.sampleRate || 48000;
  const block = Math.max(64, Math.round(sr * 0.05));
  const peaks: number[] = [];
  for (let s = 0; s < n; s += block) {
    const e = Math.min(n, s + block);
    let p = 0;
    for (let i = s; i < e; i++) {
      const a = Math.max(Math.abs(pcm.left[i] || 0), Math.abs(pcm.right[i] || 0));
      if (a > p) p = a;
    }
    if (p > 0.001) peaks.push(p);
  }
  if (!peaks.length) return -120;
  peaks.sort((a, b) => a - b);
  const p95 = peaks[Math.min(peaks.length - 1, Math.floor(peaks.length * 0.95))] || 0;
  // +0.3 dB allowance for inter-sample overs
  return p95 > 1e-9 ? 20 * Math.log10(p95) + 0.3 : -120;
}

export type MasterLoudnessReport = {
  targetLufs: number;
  ceilingDbTp: number;
  beforeLufs: number;
  afterLufs: number;
  truePeakDb: number;
  gainDb: number;
  limiterMaxGrDb: number;
  /** Estimated limiter GR on typical (p95) transient peaks. */
  limiterTypicalGrDb: number;
  passes: number;
  /** True when the target was not reached because it needed more than the GR cap. */
  cappedByLimiter: boolean;
  maxLimiterGrDb: number;
  residualTrimDb: number;
  withinToleranceLu: boolean;
};

/**
 * Gain toward target → lookahead true-peak limit → re-measure → adjust (max `maxPasses`).
 * Always processes from the unlimited source so passes never stack limiting.
 * Mutates `pcm` in place with the final result.
 */
export function masterToLoudnessTarget(
  pcm: PcmStereo,
  targetLufs: number,
  ceilingDb = MASTER_CEILING_DBTP,
  opts?: {
    maxPasses?: number;
    toleranceLu?: number;
    maxLimiterGrDb?: number;
    /** Soft clipper before the limiter when gain > 4 dB (default: loudnessV2Enabled()). */
    softClip?: boolean;
  } & LimiterOptions
): MasterLoudnessReport {
  const target = Number.isFinite(targetLufs) ? Math.max(-16, Math.min(-6, targetLufs)) : DEFAULT_MASTER_TARGET_LUFS;
  const ceiling = Math.min(-0.1, Number.isFinite(ceilingDb) ? ceilingDb : MASTER_CEILING_DBTP);
  const maxPasses = Math.max(1, Math.min(4, opts?.maxPasses ?? 3));
  const tol = Math.max(0.1, opts?.toleranceLu ?? 0.5);
  const v2 = loudnessV2Enabled();
  const envGr = envNumber("AP_MASTER_MAX_LIMIT_GR_DB");
  const defaultGr = v2 ? DEFAULT_MAX_LIMITER_GR_DB_V2 : DEFAULT_MAX_LIMITER_GR_DB;
  const maxGr = Math.max(1, Math.min(12, opts?.maxLimiterGrDb ?? envGr ?? defaultGr));
  const limiterOpts: LimiterOptions = {
    lookaheadMs: opts?.lookaheadMs,
    releaseMs: opts?.releaseMs,
    programRelease: opts?.programRelease ?? v2,
  };
  const softClip = opts?.softClip ?? v2;

  const src = cloneStereo(pcm);
  const beforeLufs = measureIntegratedLufs(src);
  const report: MasterLoudnessReport = {
    targetLufs: target,
    ceilingDbTp: ceiling,
    beforeLufs,
    afterLufs: beforeLufs,
    truePeakDb: -120,
    gainDb: 0,
    limiterMaxGrDb: 0,
    limiterTypicalGrDb: 0,
    passes: 0,
    cappedByLimiter: false,
    maxLimiterGrDb: maxGr,
    residualTrimDb: 0,
    withinToleranceLu: false,
  };

  if (beforeLufs <= -69) {
    // Silence / near-silence: only enforce the ceiling.
    const lim = truePeakLimitLookahead(pcm, ceiling, limiterOpts);
    report.truePeakDb = lim.truePeakDb;
    report.limiterMaxGrDb = lim.maxGrDb;
    report.afterLufs = measureIntegratedLufs(pcm);
    return report;
  }

  const typPeakDb = typicalPeakDb(src);
  const maxGainDb = ceiling + maxGr - typPeakDb;
  let gainDb = Math.max(-12, Math.min(24, target - beforeLufs));
  if (gainDb > maxGainDb) {
    gainDb = maxGainDb;
    report.cappedByLimiter = true;
  }

  let best: PcmStereo | null = null;
  for (let pass = 0; pass < maxPasses; pass++) {
    const work = cloneStereo(src);
    applyGainStereo(work, dbToGain(gainDb));
    if (softClip && gainDb > SOFT_CLIP_MIN_GAIN_DB) softClipStereo(work);
    const lim = truePeakLimitLookahead(work, ceiling, limiterOpts);
    const after = measureIntegratedLufs(work);
    best = work;
    report.passes = pass + 1;
    report.gainDb = gainDb;
    report.afterLufs = after;
    report.truePeakDb = lim.truePeakDb;
    report.limiterMaxGrDb = lim.maxGrDb;
    report.residualTrimDb = lim.residualTrimDb;
    report.limiterTypicalGrDb = Math.max(0, typPeakDb + gainDb - ceiling);

    const err = target - after;
    if (Math.abs(err) <= tol) break;
    if (err > 0 && gainDb >= maxGainDb - 1e-6) {
      report.cappedByLimiter = true;
      break;
    }
    // Limiting eats part of each boost, so push a little further when under target.
    let nextGain = gainDb + (err > 0 ? err * 1.15 : err);
    nextGain = Math.max(-12, Math.min(24, nextGain));
    if (nextGain > maxGainDb) {
      nextGain = maxGainDb;
      report.cappedByLimiter = true;
    }
    if (Math.abs(nextGain - gainDb) < 0.05) break;
    gainDb = nextGain;
  }

  if (best) {
    pcm.left.set(best.left.subarray(0, pcm.left.length));
    pcm.right.set(best.right.subarray(0, pcm.right.length));
  }
  report.withinToleranceLu = Math.abs(target - report.afterLufs) <= 0.7;
  if (report.cappedByLimiter && !report.withinToleranceLu && typeof console !== "undefined") {
    console.warn(
      "[ap-master] loudness target capped by limiter GR limit",
      JSON.stringify({
        target,
        after: Number(report.afterLufs.toFixed(2)),
        maxGr,
        typicalPeakDb: Number(typPeakDb.toFixed(2)),
      })
    );
  }
  return report;
}

/** Flat, JSON-friendly diagnostics for jobs.output_data. */
export function masterLoudnessDiagnostics(r: MasterLoudnessReport): Record<string, number | boolean> {
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    master_lufs_integrated: r2(r.afterLufs),
    master_true_peak_db: r2(r.truePeakDb),
    master_target_lufs: r2(r.targetLufs),
    master_gain_db: r2(r.gainDb),
    master_input_lufs: r2(r.beforeLufs),
    limiter_max_gr_db: r2(r.limiterMaxGrDb),
    limiter_typical_gr_db: r2(r.limiterTypicalGrDb),
    limiter_gr_cap_db: r2(r.maxLimiterGrDb),
    master_loudness_capped: r.cappedByLimiter,
    master_loudness_passes: r.passes,
    master_within_tolerance: r.withinToleranceLu,
  };
}
