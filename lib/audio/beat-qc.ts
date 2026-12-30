/**
 * Beat QC + candidate selection (Move 3, production-quality roadmap 2026-12-30).
 *
 * A generated beat used to be accepted on byte-size alone: a clipped, silent,
 * wrong-tempo or vocal-leaking Lyria candidate capped everything downstream.
 * This module measures a candidate beat deterministically (no provider calls,
 * no model) so the generation job can regenerate ONCE on a hard failure and
 * keep the better candidate, and so produce can loop-extend a beat instead
 * of padding silence when vocals run past its end.
 *
 * Hard failures are deliberately conservative — only clear defects trigger a
 * paid regeneration. Everything borderline is a warning that lowers the
 * score (used to pick between candidates) but never spends money by itself.
 */
import { analyzePcm } from "./beat-detect";
import { estimateKeyFromBeat } from "@/lib/ap-engine/fullness/key-detect";

export type BeatQcPcm = {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
};

export type BeatQcFlag = {
  code: string;
  severity: "fail" | "warn";
  detail: string;
};

export type BeatQcReport = {
  /** True when there are no hard failures. Warnings may still be present. */
  pass: boolean;
  /** 0–100, higher is better. Used only to choose between candidates. */
  score: number;
  flags: BeatQcFlag[];
  metrics: {
    durationSec: number;
    peakDb: number;
    clippedRatio: number;
    rmsDb: number;
    crestDb: number;
    silenceRatio: number;
    leadingSilenceSec: number;
    trailingSilenceSec: number;
    longestSilenceSec: number;
    activeSectionRatio: number;
    /** Energy share per band (0–1, sums to ~1). */
    bands: { sub: number; low: number; mid: number; presence: number; air: number };
    estimatedBpm: number | null;
    tempoConfidence: number;
    tempoDeviationPct: number | null;
    estimatedKey: string | null;
    keyConfidence: string | null;
    /** 0–1 heuristic likelihood of sung/rapped vocals in the "instrumental". */
    vocalLeakage: number;
  };
};

export type BeatQcExpectation = {
  requestedBpm?: number | null;
  requestedKey?: string | null;
  requestedDurationSec?: number | null;
};

/** Hard cap: at most ONE extra (paid) generation per beat job, ever. */
export const MAX_BEAT_QC_REGENERATIONS = 1;

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Parse "A minor", "F#", "Eb major", "Am", "C#m" → pitch class + mode. */
export function parseRequestedKey(
  key: string | null | undefined
): { root: number; mode: "major" | "minor" | null } | null {
  if (!key) return null;
  const m = String(key)
    .trim()
    .match(/^([A-Ga-g])([#b♯♭])?\s*(major|minor|maj|min|m)?(?![a-z])/i);
  if (!m) return null;
  const base: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  let root = base[m[1].toUpperCase()];
  if (root === undefined) return null;
  if (m[2] === "#" || m[2] === "♯") root += 1;
  if (m[2] === "b" || m[2] === "♭") root -= 1;
  root = ((root % 12) + 12) % 12;
  const modeRaw = (m[3] || "").toLowerCase();
  const mode =
    modeRaw === "minor" || modeRaw === "min" || modeRaw === "m"
      ? "minor"
      : modeRaw === "major" || modeRaw === "maj"
        ? "major"
        : null;
  return { root, mode };
}

/** Iterative radix-2 FFT magnitude-squared spectrum of one Hann window. */
function fftPower(input: Float32Array): Float32Array {
  const n = input.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, n - 1)));
    re[i] = (input[i] || 0) * hann;
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const nextWr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nextWr;
      }
    }
  }
  const power = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
  return power;
}

const BAND_EDGES: [keyof BeatQcReport["metrics"]["bands"], number, number][] = [
  ["sub", 20, 60],
  ["low", 60, 250],
  ["mid", 250, 2000],
  ["presence", 2000, 6000],
  ["air", 6000, 20000],
];

function bandShares(power: Float32Array, sampleRate: number, fftSize: number) {
  const shares = { sub: 0, low: 0, mid: 0, presence: 0, air: 0 };
  let total = 0;
  for (let bin = 1; bin < power.length; bin++) {
    const freq = (bin * sampleRate) / fftSize;
    if (freq < 20 || freq > 20000) continue;
    const p = power[bin];
    total += p;
    for (const [name, lo, hi] of BAND_EDGES) {
      if (freq >= lo && freq < hi) {
        shares[name] += p;
        break;
      }
    }
  }
  if (total > 0) {
    for (const k of Object.keys(shares) as (keyof typeof shares)[]) shares[k] /= total;
  }
  return { shares, total };
}

const db = (v: number) => (v <= 1e-9 ? -120 : 20 * Math.log10(v));
const round = (v: number, places = 3) => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};

/**
 * Measure one beat candidate. Pure and bounded: spectral analysis samples at
 * most 128 windows, so a 3-minute beat costs the same as a 30-second one.
 */
export function analyzeBeatQc(pcm: BeatQcPcm, expect: BeatQcExpectation = {}): BeatQcReport {
  const { left, right, sampleRate } = pcm;
  const frames = Math.min(left.length, right.length);
  const durationSec = sampleRate > 0 ? frames / sampleRate : 0;
  const flags: BeatQcFlag[] = [];
  const fail = (code: string, detail: string) => flags.push({ code, severity: "fail", detail });
  const warn = (code: string, detail: string) => flags.push({ code, severity: "warn", detail });

  // --- level / clipping / silence structure (100 ms windows) ---
  let peak = 0;
  let clipped = 0;
  let sumSq = 0;
  const winLen = Math.max(1, Math.floor(sampleRate * 0.1));
  const nWin = Math.max(1, Math.floor(frames / winLen));
  const winRmsDb = new Float32Array(nWin);
  for (let w = 0; w < nWin; w++) {
    let wSum = 0;
    const start = w * winLen;
    for (let i = start; i < start + winLen && i < frames; i++) {
      const l = left[i] || 0;
      const r = right[i] || 0;
      const al = Math.abs(l);
      const ar = Math.abs(r);
      if (al > peak) peak = al;
      if (ar > peak) peak = ar;
      if (al >= 0.999) clipped++;
      if (ar >= 0.999) clipped++;
      const mono = (l + r) / 2;
      wSum += mono * mono;
      sumSq += (l * l + r * r) / 2;
    }
    winRmsDb[w] = db(Math.sqrt(wSum / winLen));
  }
  const rms = frames > 0 ? Math.sqrt(sumSq / frames) : 0;
  const peakDb = db(peak);
  const rmsDb = db(rms);
  const clippedRatio = frames > 0 ? clipped / (frames * 2) : 0;

  const SILENCE_DB = -50;
  let silentWin = 0;
  let longestSilent = 0;
  let runSilent = 0;
  for (let w = 0; w < nWin; w++) {
    if (winRmsDb[w] < SILENCE_DB) {
      silentWin++;
      runSilent++;
      longestSilent = Math.max(longestSilent, runSilent);
    } else {
      runSilent = 0;
    }
  }
  let leadingWin = 0;
  while (leadingWin < nWin && winRmsDb[leadingWin] < SILENCE_DB) leadingWin++;
  let trailingWin = 0;
  while (trailingWin < nWin && winRmsDb[nWin - 1 - trailingWin] < SILENCE_DB) trailingWin++;
  const silenceRatio = silentWin / nWin;
  const leadingSilenceSec = leadingWin * 0.1;
  const trailingSilenceSec = trailingWin * 0.1;
  const longestSilenceSec = longestSilent * 0.1;

  // Structure: 8 equal sections, how many carry real energy.
  const sections = 8;
  let activeSections = 0;
  for (let s = 0; s < sections; s++) {
    const from = Math.floor((s * nWin) / sections);
    const to = Math.max(from + 1, Math.floor(((s + 1) * nWin) / sections));
    let acc = 0;
    for (let w = from; w < to; w++) acc += 10 ** (winRmsDb[w] / 10);
    const secDb = 10 * Math.log10(acc / Math.max(1, to - from) + 1e-12);
    if (secDb > -45) activeSections++;
  }
  const activeSectionRatio = activeSections / sections;

  // --- spectral balance + vocal-leakage heuristic (sampled FFT windows) ---
  const FFT = 4096;
  const maxWindows = 128;
  const bands = { sub: 0, low: 0, mid: 0, presence: 0, air: 0 };
  let bandWeight = 0;
  let vocalLikeWindows = 0;
  let analysedWindows = 0;
  if (frames >= FFT) {
    const step = Math.max(FFT, Math.floor((frames - FFT) / maxWindows));
    const center = new Float32Array(FFT);
    const side = new Float32Array(FFT);
    for (let start = 0; start + FFT <= frames; start += step) {
      let cEnergy = 0;
      let sEnergy = 0;
      for (let i = 0; i < FFT; i++) {
        const l = left[start + i] || 0;
        const r = right[start + i] || 0;
        center[i] = (l + r) / 2;
        side[i] = (l - r) / 2;
        cEnergy += center[i] * center[i];
        sEnergy += side[i] * side[i];
      }
      const winRms = Math.sqrt(cEnergy / FFT);
      if (db(winRms) < SILENCE_DB) continue;
      analysedWindows++;
      const { shares, total } = bandShares(fftPower(center), sampleRate, FFT);
      if (total > 0) {
        for (const k of Object.keys(bands) as (keyof typeof bands)[]) bands[k] += shares[k];
        bandWeight++;
      }
      // Vocal leakage heuristic: a sung/rapped line sits dead-centre, lives in
      // the 250 Hz–6 kHz formant region, and has little sub/low weight. A beat
      // with kick/808/bass and stereo hats/synths rarely matches all three at
      // once for most of the track. Heuristic only — strong match required.
      const centerDominance = cEnergy / Math.max(1e-12, cEnergy + sEnergy);
      const vocalBandShare = shares.mid + shares.presence;
      const lowShare = shares.sub + shares.low;
      // (Fundamental of a sung note sits in "low", so that band is capped
      // rather than excluded; a beat's kick/808/bass pushes it far higher.)
      if (centerDominance > 0.92 && vocalBandShare > 0.55 && lowShare < 0.4) {
        vocalLikeWindows++;
      }
    }
  }
  if (bandWeight > 0) {
    for (const k of Object.keys(bands) as (keyof typeof bands)[]) bands[k] /= bandWeight;
  }
  const vocalLeakage = analysedWindows > 0 ? vocalLikeWindows / analysedWindows : 0;

  // --- tempo vs requested (half/double-time accepted) ---
  let estimatedBpm: number | null = null;
  let tempoConfidence = 0;
  let tempoDeviationPct: number | null = null;
  try {
    const mono = new Float32Array(frames);
    for (let i = 0; i < frames; i++) mono[i] = ((left[i] || 0) + (right[i] || 0)) / 2;
    const tempo = analyzePcm(mono, sampleRate);
    if (tempo.confidence > 0) {
      estimatedBpm = tempo.bpm;
      tempoConfidence = tempo.confidence;
    }
  } catch {
    /* tempo is advisory */
  }
  const requestedBpm = Number(expect.requestedBpm) || 0;
  if (estimatedBpm && requestedBpm >= 40 && requestedBpm <= 220) {
    tempoDeviationPct = Math.min(
      ...[estimatedBpm, estimatedBpm * 2, estimatedBpm / 2].map(
        (b) => (Math.abs(b - requestedBpm) / requestedBpm) * 100
      )
    );
  }

  // --- key vs requested (only when the estimate is confident) ---
  let estimatedKey: string | null = null;
  let keyConfidence: string | null = null;
  let keyMismatch: "none" | "relative" | "mismatch" | null = null;
  const requestedKey = parseRequestedKey(expect.requestedKey);
  try {
    const est = estimateKeyFromBeat({ left, right, sampleRate });
    if (est.mode !== "unknown") {
      estimatedKey = `${NOTE_NAMES[est.root]} ${est.mode}`;
      keyConfidence = est.confidence;
      if (requestedKey && (est.confidence === "high" || est.confidence === "medium")) {
        const sameRoot = est.root === requestedKey.root;
        const sameMode = !requestedKey.mode || est.mode === requestedKey.mode;
        // Relative major/minor share a pitch set — not a defect worth paying to fix.
        const relativeRoot =
          requestedKey.mode === "minor"
            ? (requestedKey.root + 3) % 12
            : (requestedKey.root + 9) % 12;
        if (sameRoot && sameMode) keyMismatch = "none";
        else if (est.root === relativeRoot && requestedKey.mode && est.mode !== requestedKey.mode)
          keyMismatch = "relative";
        else keyMismatch = "mismatch";
      }
    }
  } catch {
    /* key is advisory */
  }

  // --- verdicts (hard fails = clear defects only) ---
  if (durationSec < 5) fail("too_short", `beat is only ${durationSec.toFixed(1)}s`);
  const requestedSec = Number(expect.requestedDurationSec) || 0;
  // Lyria duration is prompt-only, so only a drastically short result is a
  // paid-regeneration defect; moderately short is a warning (loop-extend in
  // produce covers vocals running past the end).
  if (requestedSec >= 15 && durationSec < requestedSec * 0.5) {
    fail(
      "duration_short",
      `got ${durationSec.toFixed(0)}s of ${requestedSec.toFixed(0)}s requested`
    );
  } else if (requestedSec >= 15 && durationSec < requestedSec * 0.7) {
    warn(
      "duration_short",
      `got ${durationSec.toFixed(0)}s of ${requestedSec.toFixed(0)}s requested`
    );
  }
  if (rmsDb < -32) fail("too_quiet", `RMS ${rmsDb.toFixed(1)} dBFS`);
  else if (rmsDb < -24) warn("quiet", `RMS ${rmsDb.toFixed(1)} dBFS`);
  if (clippedRatio > 0.001) {
    fail("clipping", `${(clippedRatio * 100).toFixed(2)}% of samples at full scale`);
  } else if (clippedRatio > 0.00005) {
    warn("near_clipping", `${(clippedRatio * 100).toFixed(3)}% of samples at full scale`);
  }
  if (silenceRatio > 0.3) fail("mostly_silence", `${Math.round(silenceRatio * 100)}% silent`);
  else if (silenceRatio > 0.15) warn("much_silence", `${Math.round(silenceRatio * 100)}% silent`);
  if (longestSilenceSec > 3 && durationSec > 10) {
    fail("long_gap", `${longestSilenceSec.toFixed(1)}s of silence inside the beat`);
  }
  if (leadingSilenceSec > 2) warn("leading_silence", `${leadingSilenceSec.toFixed(1)}s before audio starts`);
  if (activeSectionRatio < 0.5 && durationSec >= 15) {
    fail("sparse_structure", `only ${activeSections}/8 sections carry energy`);
  }
  if (bandWeight > 0 && rmsDb >= -32) {
    if (bands.sub + bands.low < 0.03) warn("no_low_end", "almost no sub/low energy");
    if (bands.presence + bands.air > 0.7) warn("harsh_balance", "energy concentrated in presence/air");
    if (bands.mid > 0.85) warn("mid_only", "energy concentrated in the mids");
  }
  if (vocalLeakage > 0.6) {
    fail("vocal_leakage", `${Math.round(vocalLeakage * 100)}% of windows look like centre vocals`);
  } else if (vocalLeakage > 0.4) {
    warn("possible_vocal_leakage", `${Math.round(vocalLeakage * 100)}% of windows look vocal-like`);
  }
  if (tempoDeviationPct !== null && tempoConfidence >= 0.3) {
    if (tempoDeviationPct > 12) {
      fail(
        "tempo_mismatch",
        `estimated ${estimatedBpm} BPM vs ${requestedBpm} requested (${tempoDeviationPct.toFixed(0)}% off)`
      );
    } else if (tempoDeviationPct > 7) {
      warn("tempo_off", `estimated ${estimatedBpm} BPM vs ${requestedBpm} requested`);
    }
  }
  if (keyMismatch === "mismatch" && keyConfidence === "high") {
    fail("key_mismatch", `estimated ${estimatedKey} vs ${expect.requestedKey} requested`);
  } else if (keyMismatch === "mismatch" || keyMismatch === "relative") {
    warn("key_off", `estimated ${estimatedKey} vs ${expect.requestedKey} requested`);
  }

  let score = 100;
  for (const f of flags) score -= f.severity === "fail" ? 30 : 8;
  score = Math.max(0, Math.min(100, score));

  return {
    pass: !flags.some((f) => f.severity === "fail"),
    score,
    flags,
    metrics: {
      durationSec: round(durationSec, 2),
      peakDb: round(peakDb, 2),
      clippedRatio: round(clippedRatio, 6),
      rmsDb: round(rmsDb, 2),
      crestDb: round(peakDb - rmsDb, 2),
      silenceRatio: round(silenceRatio),
      leadingSilenceSec: round(leadingSilenceSec, 1),
      trailingSilenceSec: round(trailingSilenceSec, 1),
      longestSilenceSec: round(longestSilenceSec, 1),
      activeSectionRatio: round(activeSectionRatio),
      bands: {
        sub: round(bands.sub),
        low: round(bands.low),
        mid: round(bands.mid),
        presence: round(bands.presence),
        air: round(bands.air),
      },
      estimatedBpm,
      tempoConfidence: round(tempoConfidence),
      tempoDeviationPct: tempoDeviationPct === null ? null : round(tempoDeviationPct, 1),
      estimatedKey,
      keyConfidence,
      vocalLeakage: round(vocalLeakage),
    },
  };
}

/**
 * Regeneration decision. The cap is absolute: one extra generation per job,
 * only on a hard QC failure, only when the caller allows spend at all
 * (kill switches / variant / layer jobs are the caller's gate). The user is
 * never charged for the retry — it happens inside the same job, so existing
 * quota, daily caps and credit metering see exactly one generation.
 */
export function shouldRegenerateBeat(opts: {
  report: BeatQcReport | null;
  regenerationsUsed: number;
  spendAllowed: boolean;
}): boolean {
  if (!opts.spendAllowed) return false;
  if (opts.regenerationsUsed >= MAX_BEAT_QC_REGENERATIONS) return false;
  if (!opts.report) return false; // QC could not run — never spend blind
  return !opts.report.pass;
}

/** Pick the better candidate: a passing beat always beats a failing one. */
export function selectBestBeatCandidate<T extends { qc: BeatQcReport | null }>(
  candidates: T[]
): { chosen: T; chosenIndex: number } {
  if (!candidates.length) throw new Error("selectBestBeatCandidate: no candidates");
  let best = 0;
  for (let i = 1; i < candidates.length; i++) {
    const a = candidates[best].qc;
    const b = candidates[i].qc;
    if (!b) continue;
    if (!a || (b.pass && !a.pass) || (b.pass === a.pass && b.score > a.score)) best = i;
  }
  return { chosen: candidates[best], chosenIndex: best };
}

/** Corrective prompt suffix for the single regeneration attempt. */
export function beatRegenerationHint(report: BeatQcReport, expect: BeatQcExpectation): string {
  const parts: string[] = [
    "Regeneration: the previous take failed quality control. Strictly instrumental — absolutely no vocals, singing, rapping, chanting or vocal chops.",
  ];
  const codes = new Set(report.flags.filter((f) => f.severity === "fail").map((f) => f.code));
  if (codes.has("tempo_mismatch") && expect.requestedBpm) {
    parts.push(`Hold exactly ${Math.round(expect.requestedBpm)} BPM from the first bar to the last.`);
  }
  if (codes.has("key_mismatch") && expect.requestedKey) {
    parts.push(`Stay in ${expect.requestedKey} for the whole beat.`);
  }
  if (codes.has("clipping")) parts.push("Leave headroom — no clipping or distortion on the master.");
  if (codes.has("mostly_silence") || codes.has("long_gap") || codes.has("sparse_structure")) {
    parts.push("Full arrangement from the first bar, no silent gaps or empty sections.");
  }
  if (codes.has("duration_short") && expect.requestedDurationSec) {
    parts.push(`Use the full ${Math.round(expect.requestedDurationSec)} seconds.`);
  }
  return parts.join(" ");
}

export type LoopExtendResult = {
  pcm: BeatQcPcm;
  looped: boolean;
  /** Sample offset in the original beat where the loop material starts. */
  loopStartSample: number;
  loopLengthSamples: number;
  crossfadeSamples: number;
  repeats: number;
  /** True when the loop length is a whole number of bars at the known tempo. */
  barAligned: boolean;
};

/**
 * Extend a beat to `targetSamples` by looping its strongest groove section
 * with equal-power crossfades, instead of padding silence under vocals that
 * run past the end. With a known tempo the loop is a whole number of bars
 * (4 preferred, then 2, then 1) starting on a bar boundary; without one it
 * falls back to the highest-energy ~8 s window with a longer crossfade.
 * Output length is always exactly `targetSamples` (when extending).
 */
export function loopExtendBeatPcm(
  beat: BeatQcPcm,
  targetSamples: number,
  opts: { bpm?: number | null } = {}
): LoopExtendResult {
  const { left, right, sampleRate } = beat;
  const beatLen = Math.min(left.length, right.length);
  const target = Math.max(0, Math.floor(targetSamples));
  if (beatLen === 0 || target <= beatLen) {
    return {
      pcm: {
        left: new Float32Array(left.subarray(0, Math.max(beatLen, 0))),
        right: new Float32Array(right.subarray(0, Math.max(beatLen, 0))),
        sampleRate,
      },
      looped: false,
      loopStartSample: 0,
      loopLengthSamples: beatLen,
      crossfadeSamples: 0,
      repeats: 0,
      barAligned: false,
    };
  }

  const bpm = Number(opts.bpm) || 0;
  let loopLen = 0;
  let barAligned = false;
  if (bpm >= 40 && bpm <= 220) {
    const barSamples = Math.round((240 / bpm) * sampleRate); // 4 beats per bar
    for (const bars of [4, 2, 1]) {
      if (barSamples * bars <= beatLen) {
        loopLen = barSamples * bars;
        barAligned = true;
        break;
      }
    }
  }
  if (!loopLen) {
    // Safe loop: ~8 s of groove (or the whole beat when shorter).
    loopLen = Math.min(beatLen, Math.max(Math.floor(sampleRate * 2), Math.floor(sampleRate * 8)));
    if (loopLen > beatLen) loopLen = beatLen;
  }

  // Highest-energy loop window; bar-aligned starts when tempo is known.
  // Prefer windows away from a possible intro: search from 1 loop-length in
  // when the beat is long enough to allow it, else anywhere.
  const step = barAligned
    ? Math.max(1, Math.round((240 / bpm) * sampleRate))
    : Math.max(1, Math.floor(sampleRate / 2));
  const searchFrom = beatLen >= loopLen * 2 ? loopLen : 0;
  let loopStart = searchFrom;
  let bestEnergy = -1;
  // Block prefix energy (1024-sample blocks) for O(1) window RMS without
  // allocating a per-sample Float64 array for a multi-minute beat.
  const BLOCK = 1024;
  const nBlocks = Math.ceil(beatLen / BLOCK);
  const prefix = new Float64Array(nBlocks + 1);
  for (let b = 0; b < nBlocks; b++) {
    let acc = 0;
    const from = b * BLOCK;
    const to = Math.min(beatLen, from + BLOCK);
    for (let i = from; i < to; i++) {
      const m = ((left[i] || 0) + (right[i] || 0)) / 2;
      acc += m * m;
    }
    prefix[b + 1] = prefix[b] + acc;
  }
  const windowEnergy = (s: number, len: number) => {
    const b0 = Math.floor(s / BLOCK);
    const b1 = Math.min(nBlocks, Math.ceil((s + len) / BLOCK));
    return prefix[b1] - prefix[b0];
  };
  for (let s = searchFrom; s + loopLen <= beatLen; s += step) {
    const energy = windowEnergy(s, loopLen);
    if (energy > bestEnergy) {
      bestEnergy = energy;
      loopStart = s;
    }
  }

  const crossfade = Math.min(
    Math.floor(sampleRate * (barAligned ? 0.05 : 0.25)),
    Math.floor(loopLen / 4)
  );
  const outL = new Float32Array(target);
  const outR = new Float32Array(target);
  outL.set(left.subarray(0, beatLen));
  outR.set(right.subarray(0, beatLen));

  let cursor = beatLen;
  let repeats = 0;
  while (cursor < target) {
    repeats++;
    const overlap = Math.min(crossfade, cursor, loopLen);
    const startPos = cursor - overlap;
    // Equal-power crossfade from the existing tail into the loop head.
    for (let i = 0; i < overlap; i++) {
      const t = overlap <= 1 ? 1 : i / (overlap - 1);
      const fadeOut = Math.cos((t * Math.PI) / 2);
      const fadeIn = Math.sin((t * Math.PI) / 2);
      outL[startPos + i] = outL[startPos + i] * fadeOut + (left[loopStart + i] || 0) * fadeIn;
      outR[startPos + i] = outR[startPos + i] * fadeOut + (right[loopStart + i] || 0) * fadeIn;
    }
    const copyFrom = loopStart + overlap;
    const copyLen = Math.min(loopLen - overlap, target - cursor);
    if (copyLen > 0) {
      outL.set(left.subarray(copyFrom, copyFrom + copyLen), cursor);
      outR.set(right.subarray(copyFrom, copyFrom + copyLen), cursor);
      cursor += copyLen;
    } else {
      break; // loop shorter than its own crossfade — cannot progress
    }
  }

  return {
    pcm: { left: outL, right: outR, sampleRate },
    looped: true,
    loopStartSample: loopStart,
    loopLengthSamples: loopLen,
    crossfadeSamples: crossfade,
    repeats,
    barAligned,
  };
}
