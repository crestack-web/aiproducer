/**
 * Adaptive phone-vocal tone (roadmap move 4, 2026-12-30).
 *
 * The fast produce path used to stack fixed presence/air boosts — role EQ,
 * then vibe EQ, then the chorus section ride, then master presence/air —
 * with the de-esser running *before* the vibe boost, so sibilance the
 * de-esser had just tamed was re-lifted. Genre profiles existed but never
 * changed vocal tone in this path.
 *
 * This module measures the take that actually arrived (active-frame average
 * spectrum), then plans a bounded correction:
 *  - boxy 200–400 Hz resonance excess → cut at the measured peak, ≤2.5 dB
 *  - harsh 2–5 kHz excess → cut at the measured peak, ≤2.5 dB
 *  - dull presence (harsh band well under target) → gentle boost, ≤1.2 dB,
 *    only when the genre preset asks for forward presence
 * Targets and total presence/air budgets come from the genre profile's
 * per-role presence/warmth, so trap/pop leads may sit brighter than
 * ballad/R&B leads instead of every genre receiving identical treatment.
 *
 * `boundedBoostDb` is the stack guard: given what earlier stages already
 * added and a reserve for downstream stages (section ride + master), it
 * clamps the next boost so the *total* stays inside the genre budget.
 * User Console EQ/air is never bounded here — artist intent wins; the
 * caller instead runs a light final de-ess check after those boosts.
 *
 * Kill switch: AP_ADAPTIVE_TONE=0 (caller restores the legacy order).
 */
import { applyEqStereo } from "../dsp";
import type { EqBand, PcmStereo } from "../types";
import type { VocalRole } from "../roles";
import { resolveGenreProfile } from "../profiles/genre-profiles";

export const ADAPTIVE_TONE_MAX_CUT_DB = 2.5;
export const ADAPTIVE_TONE_MAX_BOOST_DB = 1.2;

export function adaptiveToneEnabled(): boolean {
  return process.env.AP_ADAPTIVE_TONE !== "0";
}

export type GenreTonePreset = {
  genreId: string;
  /** Total presence (2–5 kHz) boost budget across role+vibe+ride+master. */
  presenceBudgetDb: number;
  /** Total air-shelf (>9.5 kHz) boost budget across the same stack. */
  airBudgetDb: number;
  /** Target boxy-band level relative to the 400–800 Hz reference, dB. */
  boxyTargetDb: number;
  /** Target harsh-band level relative to the 800–2000 Hz reference, dB. */
  harshTargetDb: number;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Genre preset from the existing profile's per-role presence/warmth.
 * Lead presenceDb runs 1.8 (ballad) … 3.8 (trap); warmthDb 0.2 … 2.0.
 * Support roles keep a smaller budget so stacks stay behind the lead.
 */
export function genreTonePreset(
  genre: string | null | undefined,
  role: VocalRole
): GenreTonePreset {
  const profile = resolveGenreProfile(genre ?? null);
  const t = profile.roles[role] ?? profile.roles.lead;
  const leadLike = role === "lead" || role === "intro" || role === "outro";
  const roleScale = leadLike ? 1 : role === "adlib" ? 0.8 : role === "unknown" ? 0.6 : 0.55;
  return {
    genreId: profile.id,
    // Trap lead ≈ 3.2 dB total, ballad lead ≈ 2.0 dB, R&B lead ≈ 2.4 dB.
    presenceBudgetDb: clamp((2.0 + (t.presenceDb - 1.8) * 0.6) * roleScale, 0.8, 3.4),
    airBudgetDb: clamp((2.4 + (t.presenceDb - 1.8) * 0.45 - Math.max(0, t.warmthDb - 1) * 0.3) * roleScale, 0.8, 3.6),
    // Calibrated against a plain harmonic vocal spectrum (boxy ≈ +5.5 dB,
    // harsh ≈ −15.6 dB before role EQ): targets sit above healthy takes so
    // only real resonance excess is cut. Warmer genres tolerate more body;
    // forward genres tolerate a hotter 2–5 kHz band.
    boxyTargetDb: clamp(6 + t.warmthDb * 1.2, 6, 8.6),
    harshTargetDb: clamp(-14 + t.presenceDb * 1.45, -11.5, -8),
  };
}

/**
 * Clamp a requested boost so already-applied + this + downstream reserve
 * stays within budget. Never turns a boost into a cut; returns ≥0 when the
 * request was positive (0 = budget already spent by earlier stages).
 */
export function boundedBoostDb(opts: {
  requestedDb: number;
  alreadyDb: number;
  reserveDb?: number;
  budgetDb: number;
}): number {
  const { requestedDb, alreadyDb, budgetDb } = opts;
  if (!Number.isFinite(requestedDb) || requestedDb <= 0) return requestedDb;
  const headroom = budgetDb - alreadyDb - (opts.reserveDb ?? 0);
  return clamp(Math.min(requestedDb, headroom), 0, requestedDb);
}

export type ToneMeasurement = {
  activeSec: number;
  /** Band level relative to its reference band, dB. */
  boxyDb: number;
  harshDb: number;
  sibilanceDb: number;
  /** Measured resonance peak frequencies (Hz) inside each band. */
  boxyPeakHz: number;
  harshPeakHz: number;
};

const FFT_SIZE = 4096;

/** Iterative radix-2 FFT power spectrum of one Hann-windowed frame. */
function framePower(mono: Float32Array, start: number, out: Float64Array): void {
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));
    re[i] = (mono[start + i] || 0) * w;
  }
  for (let i = 1, j = 0; i < FFT_SIZE; i++) {
    let bit = FFT_SIZE >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= FFT_SIZE; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < FFT_SIZE; i += len) {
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
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  for (let i = 0; i < FFT_SIZE / 2; i++) out[i] += re[i] * re[i] + im[i] * im[i];
}

/**
 * Average spectrum over active frames only (silence/room tone between
 * phrases must not dilute the measurement), capped at ~240 frames spread
 * across the take so long layers stay cheap on the worker.
 * Returns null when there is too little active audio to judge (<0.4 s).
 */
export function measureVocalTone(pcm: PcmStereo): ToneMeasurement | null {
  const sr = pcm.sampleRate || 48000;
  const n = Math.min(pcm.left.length, pcm.right.length);
  if (n < FFT_SIZE * 2) return null;
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.5 * ((pcm.left[i] || 0) + (pcm.right[i] || 0));

  const hop = FFT_SIZE / 2;
  const starts: number[] = [];
  let maxRms = 0;
  const rmsByStart: number[] = [];
  for (let s = 0; s + FFT_SIZE <= n; s += hop) {
    let acc = 0;
    for (let i = s; i < s + FFT_SIZE; i += 4) acc += mono[i] * mono[i];
    const rms = Math.sqrt(acc / (FFT_SIZE / 4));
    starts.push(s);
    rmsByStart.push(rms);
    if (rms > maxRms) maxRms = rms;
  }
  if (maxRms < 1e-4) return null;
  const gate = Math.max(maxRms * 0.12, Math.pow(10, -48 / 20));
  const active = starts.filter((_, i) => rmsByStart[i] > gate);
  const activeSec = (active.length * hop) / sr;
  if (activeSec < 0.4) return null;

  const stride = Math.max(1, Math.floor(active.length / 240));
  const power = new Float64Array(FFT_SIZE / 2);
  let frames = 0;
  for (let i = 0; i < active.length; i += stride) {
    framePower(mono, active[i], power);
    frames++;
  }
  if (!frames) return null;

  const binHz = sr / FFT_SIZE;
  const bandDb = (lo: number, hi: number): number => {
    let acc = 0;
    let bins = 0;
    const a = Math.max(1, Math.floor(lo / binHz));
    const b = Math.min(power.length - 1, Math.ceil(hi / binHz));
    for (let i = a; i <= b; i++) {
      acc += power[i];
      bins++;
    }
    return 10 * Math.log10(acc / Math.max(1, bins) + 1e-20);
  };
  const peakHz = (lo: number, hi: number): number => {
    const a = Math.max(1, Math.floor(lo / binHz));
    const b = Math.min(power.length - 2, Math.ceil(hi / binHz));
    let best = a;
    let bestVal = -1;
    for (let i = a; i <= b; i++) {
      // 3-bin smoothing so a single harmonic spike doesn't pick the notch.
      const v = power[i - 1] + power[i] * 2 + power[i + 1];
      if (v > bestVal) {
        bestVal = v;
        best = i;
      }
    }
    return Math.round(best * binHz);
  };

  return {
    activeSec,
    boxyDb: bandDb(200, 400) - bandDb(400, 800),
    harshDb: bandDb(2000, 5000) - bandDb(800, 2000),
    sibilanceDb: bandDb(5000, 9500) - bandDb(800, 2000),
    boxyPeakHz: peakHz(200, 400),
    harshPeakHz: peakHz(2000, 5000),
  };
}

export type AdaptiveTonePlan = {
  bands: EqBand[];
  measurement: ToneMeasurement | null;
  preset: GenreTonePreset;
  /** Net presence change this plan makes (negative = cut), for budgeting. */
  presenceDeltaDb: number;
  notes: string[];
};

/**
 * Plan the correction. Dead-zone ±1 dB around target so a healthy take is
 * left alone; correction strength is half the excess, hard-capped, so one
 * measurement can never gut the voice.
 */
export function planAdaptiveTone(
  pcm: PcmStereo,
  opts: { role: VocalRole; genre?: string | null }
): AdaptiveTonePlan {
  const preset = genreTonePreset(opts.genre, opts.role);
  const measurement = measureVocalTone(pcm);
  const plan: AdaptiveTonePlan = {
    bands: [],
    measurement,
    preset,
    presenceDeltaDb: 0,
    notes: [`genre:${preset.genreId}`],
  };
  if (!measurement) {
    plan.notes.push("adaptive_tone_skipped:too_little_active_audio");
    return plan;
  }
  const m = measurement;

  const boxyExcess = m.boxyDb - preset.boxyTargetDb;
  // A peak at the band's low edge is the sung fundamental, not room/box
  // resonance (typically 250–400 Hz) — never notch the fundamental.
  if (boxyExcess > 1 && m.boxyPeakHz >= 225) {
    const cut = clamp(boxyExcess * 0.5, 0.4, ADAPTIVE_TONE_MAX_CUT_DB);
    plan.bands.push({ type: "peak", freq: clamp(m.boxyPeakHz, 230, 400), gainDb: -cut, q: 1.1 });
    plan.notes.push(`boxy_cut:-${cut.toFixed(1)}db@${clamp(m.boxyPeakHz, 230, 400)}hz`);
  } else if (boxyExcess < -4 && preset.boxyTargetDb > 7.5) {
    // Thin phone take in a warmth-forward genre: a little body back.
    const boost = clamp((-boxyExcess - 4) * 0.25, 0.3, 1.0);
    plan.bands.push({ type: "peak", freq: 260, gainDb: boost, q: 0.9 });
    plan.notes.push(`body_boost:+${boost.toFixed(1)}db@260hz`);
  }

  const harshExcess = m.harshDb - preset.harshTargetDb;
  if (harshExcess > 1) {
    const cut = clamp(harshExcess * 0.5, 0.4, ADAPTIVE_TONE_MAX_CUT_DB);
    plan.bands.push({ type: "peak", freq: clamp(m.harshPeakHz, 2000, 5000), gainDb: -cut, q: 1.2 });
    plan.presenceDeltaDb -= cut;
    plan.notes.push(`harsh_cut:-${cut.toFixed(1)}db@${clamp(m.harshPeakHz, 2000, 5000)}hz`);
  } else if (harshExcess < -8) {
    // Dull take: presence help, but only inside the genre budget — the
    // caller passes role/vibe spend via boundedBoostDb for later stages;
    // here the boost itself is capped well under any lead budget.
    const boost = clamp((-harshExcess - 8) * 0.25, 0.3, ADAPTIVE_TONE_MAX_BOOST_DB);
    plan.bands.push({ type: "peak", freq: 3200, gainDb: boost, q: 1.0 });
    plan.presenceDeltaDb += boost;
    plan.notes.push(`presence_boost:+${boost.toFixed(1)}db@3200hz`);
  }

  if (!plan.bands.length) plan.notes.push("adaptive_tone:within_target");
  plan.notes.push(
    `measured:boxy=${m.boxyDb.toFixed(1)} harsh=${m.harshDb.toFixed(1)} sib=${m.sibilanceDb.toFixed(1)} active=${m.activeSec.toFixed(1)}s`
  );
  return plan;
}

/** Measure, plan and apply in place. Returns the plan for diagnostics/budgeting. */
export function applyAdaptiveTone(
  pcm: PcmStereo,
  opts: { role: VocalRole; genre?: string | null }
): AdaptiveTonePlan {
  const plan = planAdaptiveTone(pcm, opts);
  if (plan.bands.length) applyEqStereo(pcm, plan.bands);
  return plan;
}
