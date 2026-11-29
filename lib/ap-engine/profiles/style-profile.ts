/**
 * Style profiles — measurement targets built from reference songs the owner has rights to.
 * Profiles store numbers only (never audio). Used to score a render and to drive bounded,
 * background refinements. Passing a profile is NOT proof a mix sounds better: every change
 * driven by profiles must also be checked by blind listening before it's switched on by default.
 */
import { applyBiquadInPlace, rmsOf, stereoToMono } from "../dsp";
import { measureIntegratedLufs, truePeakDbtp } from "../master/lufs";
import type { PcmStereo } from "../types";

/** Tonal bands (Hz). Energy is reported relative to the full-band level, in dB. */
export const TONAL_BANDS = [
  { id: "sub", lo: 30, hi: 60 },
  { id: "low", lo: 60, hi: 200 },
  { id: "lowmid", lo: 200, hi: 500 },
  { id: "mid", lo: 500, hi: 2000 },
  { id: "presence", lo: 2000, hi: 6000 },
  { id: "air", lo: 6000, hi: 16000 },
] as const;
export type TonalBandId = (typeof TONAL_BANDS)[number]["id"];

export type StyleFeatures = {
  lufs: number;
  /** Peak-to-loudness ratio (true peak dBTP minus integrated LUFS). Low = heavily limited. */
  plr: number;
  /** Side/mid energy ratio in dB (stereo width). */
  widthDb: number;
  tonal: Record<TonalBandId, number>;
  /** Vocal stem loudness minus beat stem loudness (LU). Only when stems are available. */
  vocalToBeatLu?: number;
  /** Vocal presence (2–6 kHz) relative to the vocal's full band, dB. */
  vocalBrightnessDb?: number;
  /** Vocal sibilance (5–9 kHz) relative to the vocal's full band, dB. */
  vocalSibilanceDb?: number;
};

export type Range = { min: number; max: number; median: number };
export type StyleProfile = {
  id: string;
  genre: string;
  /** How many reference songs the ranges were built from. */
  sources: number;
  /** Free-text provenance (e.g. "owner's own releases"); never the audio itself. */
  provenance: string;
  createdAt: string;
  lufs: Range;
  plr: Range;
  widthDb: Range;
  tonal: Record<TonalBandId, Range>;
  vocalToBeatLu?: Range;
  vocalBrightnessDb?: Range;
  vocalSibilanceDb?: Range;
};

const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));

function bandRmsDb(mono: Float32Array, sr: number, lo: number, hi: number): number {
  const tmp = new Float32Array(mono);
  applyBiquadInPlace(tmp, "highpass", lo, sr, 0, 0.707);
  applyBiquadInPlace(tmp, "highpass", lo, sr, 0, 0.707);
  applyBiquadInPlace(tmp, "lowpass", hi, sr, 0, 0.707);
  applyBiquadInPlace(tmp, "lowpass", hi, sr, 0, 0.707);
  return db(rmsOf(tmp));
}

/** Analyse at most `maxSec` from the loudest part to keep it fast on long songs. */
function excerpt(pcm: PcmStereo, maxSec = 60): PcmStereo {
  const n = pcm.left.length;
  const len = Math.min(n, Math.floor(maxSec * pcm.sampleRate));
  if (len >= n) return pcm;
  const start = Math.floor((n - len) / 2);
  return {
    left: pcm.left.subarray(start, start + len),
    right: pcm.right.subarray(start, start + len),
    sampleRate: pcm.sampleRate,
  };
}

export function measureStyleFeatures(
  master: PcmStereo,
  stems?: { vocal?: PcmStereo | null; beat?: PcmStereo | null }
): StyleFeatures {
  const m = excerpt(master);
  const sr = m.sampleRate;
  const mono = stereoToMono(m);
  const full = db(rmsOf(mono));
  const tonal = {} as Record<TonalBandId, number>;
  for (const b of TONAL_BANDS) tonal[b.id] = round1(bandRmsDb(mono, sr, b.lo, b.hi) - full);
  const mid = new Float32Array(m.left.length);
  const side = new Float32Array(m.left.length);
  for (let i = 0; i < mid.length; i++) {
    mid[i] = (m.left[i] + m.right[i]) * 0.5;
    side[i] = (m.left[i] - m.right[i]) * 0.5;
  }
  const lufs = measureIntegratedLufs(m);
  const out: StyleFeatures = {
    lufs: round1(lufs),
    plr: round1(truePeakDbtp(m) - lufs),
    widthDb: round1(db(rmsOf(side)) - db(rmsOf(mid))),
    tonal,
  };
  if (stems?.vocal && stems?.beat) {
    const v = excerpt(stems.vocal);
    const b = excerpt(stems.beat);
    const vL = measureIntegratedLufs(v);
    const bL = measureIntegratedLufs(b);
    if (vL > -70 && bL > -70) out.vocalToBeatLu = round1(vL - bL);
    const vm = stereoToMono(v);
    const vFull = db(rmsOf(vm));
    if (vFull > -80) {
      out.vocalBrightnessDb = round1(bandRmsDb(vm, v.sampleRate, 2000, 6000) - vFull);
      out.vocalSibilanceDb = round1(bandRmsDb(vm, v.sampleRate, 5000, 9000) - vFull);
    }
  }
  return out;
}

function rangeOf(values: number[], pad: number): Range {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const median = v.length ? v[Math.floor(v.length / 2)] : 0;
  return { min: round1((v[0] ?? 0) - pad), max: round1((v[v.length - 1] ?? 0) + pad), median: round1(median) };
}

/** Build a profile from several reference songs. Ranges are padded: a style is a range, not one song. */
export function buildStyleProfile(opts: {
  id: string;
  genre: string;
  provenance: string;
  features: StyleFeatures[];
}): StyleProfile {
  const f = opts.features;
  if (f.length < 1) throw new Error("buildStyleProfile: need at least one reference");
  const tonal = {} as Record<TonalBandId, Range>;
  for (const b of TONAL_BANDS) tonal[b.id] = rangeOf(f.map((x) => x.tonal[b.id]), 1.5);
  const opt = (k: "vocalToBeatLu" | "vocalBrightnessDb" | "vocalSibilanceDb", pad: number) => {
    const vals = f.map((x) => x[k]).filter((x): x is number => typeof x === "number");
    return vals.length ? rangeOf(vals, pad) : undefined;
  };
  return {
    id: opts.id,
    genre: opts.genre,
    sources: f.length,
    provenance: opts.provenance,
    createdAt: new Date().toISOString(),
    lufs: rangeOf(f.map((x) => x.lufs), 1),
    plr: rangeOf(f.map((x) => x.plr), 1),
    widthDb: rangeOf(f.map((x) => x.widthDb), 2),
    tonal,
    vocalToBeatLu: opt("vocalToBeatLu", 1.5),
    vocalBrightnessDb: opt("vocalBrightnessDb", 1.5),
    vocalSibilanceDb: opt("vocalSibilanceDb", 1.5),
  };
}

export type ProfileDeviation = { key: string; value: number; min: number; max: number; offBy: number };
export type ProfileScore = {
  profileId: string;
  /** Sum of how far each measurement is outside its range (dB/LU). 0 = inside every range. */
  distance: number;
  deviations: ProfileDeviation[];
};

export function scoreAgainstProfile(features: StyleFeatures, profile: StyleProfile): ProfileScore {
  const dev: ProfileDeviation[] = [];
  const test = (key: string, value: number | undefined, r: Range | undefined) => {
    if (typeof value !== "number" || !r) return;
    const offBy = value < r.min ? value - r.min : value > r.max ? value - r.max : 0;
    if (offBy !== 0) dev.push({ key, value, min: r.min, max: r.max, offBy: round1(offBy) });
  };
  test("lufs", features.lufs, profile.lufs);
  test("plr", features.plr, profile.plr);
  test("widthDb", features.widthDb, profile.widthDb);
  for (const b of TONAL_BANDS) test(`tonal.${b.id}`, features.tonal[b.id], profile.tonal[b.id]);
  test("vocalToBeatLu", features.vocalToBeatLu, profile.vocalToBeatLu);
  test("vocalBrightnessDb", features.vocalBrightnessDb, profile.vocalBrightnessDb);
  test("vocalSibilanceDb", features.vocalSibilanceDb, profile.vocalSibilanceDb);
  return {
    profileId: profile.id,
    distance: round1(dev.reduce((s, d) => s + Math.abs(d.offBy), 0)),
    deviations: dev,
  };
}

function round1(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}
