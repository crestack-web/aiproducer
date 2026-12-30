/**
 * Lead-to-grid timing (Move 2, production-quality roadmap 2026-12-30).
 *
 * A lead recorded 40–80 ms late against the beat (phone latency, reaction
 * time) stayed late: only doubles aligned to the lead, never the lead to
 * the beat. This module fixes that in the fast produce path:
 *
 *   1. Estimate the beat's eighth-note grid from its own transients
 *      (onset-envelope comb search; project BPM prior refined ±2.5%,
 *      phase measured, never assumed). A BPM number alone is not enough —
 *      without transient evidence the grid confidence stays low.
 *   2. Measure phrase onsets (lead onset envelope, phrase regions from
 *      analyzeVocalPhrases) against the nearest eighth-note grid point.
 *      Eighth notes, not quarters: phrases legitimately start on offbeats.
 *      Offsets beyond ±110 ms are treated as syncopation/other subdivisions
 *      and excluded, never "corrected".
 *   3. Correct the CONSISTENT offset first (median across phrases): a lead
 *      sitting a consistent 60 ms late is latency, so it moves earlier —
 *      but only toward a small laid-back residual, not onto the grid line.
 *      A consistent +12…~+36 ms (genre-dependent) is intentional laid-back
 *      feel and is preserved untouched.
 *   4. Then nudge individual outlier phrases (deviation ≥32 ms from the
 *      take's own median feel) by at most ±35 ms with micro-crossfades.
 *      No whole-song time-stretch, no syllable quantization.
 *
 * Everything is confidence-gated: weak grid, too few phrases, inconsistent
 * offsets, or tempo drift ⇒ exact no-op (input PCM returned unchanged).
 * Shifts are capped (global −75…+50 ms) and head/tail-guarded so a shift
 * can never truncate the first attack. The global shift is realized inside
 * the lead PCM (placement/startMs unchanged), so the existing doubles
 * alignment — which aligns doubles to the processed lead reference — keeps
 * doubles glued to the corrected lead with no changes to that path.
 *
 * Kill switch: AP_LEAD_GRID=0 (checked by the caller via leadGridEnabled).
 * Default on is safe only because of the confidence gate above.
 *
 * CPU: onset envelopes are O(n) at a 5 ms hop; the comb search is ~0.5M
 * envelope lookups worst case. No FFT, no allocation proportional to
 * anything but duration. Beat analysis is capped at 240 s.
 */
import { cloneStereo, stereoToMono } from "../dsp";
import type { PcmStereo } from "../types";
import { analyzeVocalPhrases, type PhraseRegion } from "../edit/phrase-detect";

const HOP_MS = 5;
const MAX_BEAT_ANALYSIS_SEC = 240;
/** Offsets past this are syncopation / another subdivision, not lateness. */
const MAX_USABLE_OFFSET_MS = 110;
const GLOBAL_SHIFT_MIN_MS = -75;
const GLOBAL_SHIFT_MAX_MS = 50;
const PHRASE_NUDGE_CAP_MS = 35;
const PHRASE_NUDGE_MIN_DEVIATION_MS = 32;
const MIN_INLIERS = 3;
const INLIER_BAND_MS = 18;

export function leadGridEnabled(): boolean {
  return process.env.AP_LEAD_GRID !== "0";
}

export type BeatGridEstimate = {
  bpm: number;
  bpmSource: "prior_refined" | "estimated" | "none";
  /** Phase of the eighth-note grid, ms from beat start, in [0, eighthMs). */
  phaseMs: number;
  eighthMs: number;
  /** 0..1 — transient evidence for this grid (prominence + coverage). */
  confidence: number;
  /** Phase drift between beat halves, ms (null when not measurable). */
  driftMs: number | null;
  notes: string[];
};

export type LeadGridReport = {
  applied: boolean;
  reason: string;
  bpmUsed: number | null;
  bpmSource: BeatGridEstimate["bpmSource"];
  gridPhaseMs: number | null;
  gridConfidence: number;
  confidence: number;
  phraseCount: number;
  sampleCount: number;
  inlierCount: number;
  medianOffsetMs: number | null;
  globalShiftMs: number;
  residualMedianMs: number | null;
  phraseNudges: { phraseIndex: number; offsetMs: number; shiftMs: number }[];
  notes: string[];
};

type Envelope = { flux: Float32Array; energy: Float32Array; hopMs: number };

/**
 * Onset envelope at a 5 ms hop: log-energy flux plus a high-frequency
 * (first-difference) flux term so consonants / hats register, not just
 * loudness swells. Flux is capped so one huge transient cannot dominate.
 */
function onsetEnvelope(pcm: PcmStereo, maxSec?: number): Envelope {
  const sr = pcm.sampleRate;
  const mono = stereoToMono(pcm);
  const limit = maxSec ? Math.min(mono.length, Math.floor(maxSec * sr)) : mono.length;
  const hop = Math.max(1, Math.floor((HOP_MS / 1000) * sr));
  const n = Math.max(0, Math.floor(limit / hop));
  const energy = new Float32Array(n);
  const flux = new Float32Array(n);
  let prevE = 0;
  let prevHf = 0;
  let prevX = 0;
  for (let i = 0; i < n; i++) {
    const a = i * hop;
    const b = Math.min(limit, a + hop);
    let s = 0;
    let shf = 0;
    for (let j = a; j < b; j++) {
      const x = mono[j] || 0;
      s += x * x;
      const d = x - prevX;
      shf += d * d;
      prevX = x;
    }
    const m = Math.max(1, b - a);
    const e = Math.sqrt(s / m);
    const hf = Math.sqrt(shf / m);
    energy[i] = e;
    if (i > 0) {
      const f =
        Math.max(0, Math.log(e + 1e-4) - Math.log(prevE + 1e-4)) +
        0.6 * Math.max(0, Math.log(hf + 1e-4) - Math.log(prevHf + 1e-4));
      flux[i] = Math.min(3, f);
    }
    prevE = e;
    prevHf = hf;
  }
  // True hop duration: at 44.1 kHz the hop is 220 samples = 4.989 ms, and
  // pretending it is 5.000 ms drifts the grid ~50 ms over a song.
  return { flux, energy, hopMs: (hop / sr) * 1000 };
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

/** Mean onset flux at eighth-note positions for a candidate grid. */
function combScore(
  flux: Float32Array,
  hopMs: number,
  eighthMs: number,
  phaseMs: number,
  fromMs = 0,
  toMs = Infinity
): { score: number; coverage: number; positions: number } {
  const durMs = flux.length * hopMs;
  const end = Math.min(durMs, toMs);
  let sum = 0;
  let hits = 0;
  let positions = 0;
  // First grid point >= fromMs.
  let t = phaseMs;
  if (t < fromMs) t += Math.ceil((fromMs - t) / eighthMs) * eighthMs;
  for (; t < end; t += eighthMs) {
    const idx = Math.round(t / hopMs);
    const v = idx >= 0 && idx < flux.length ? flux[idx] || 0 : 0;
    sum += v;
    if (v >= 0.6) hits++;
    positions++;
  }
  if (!positions) return { score: 0, coverage: 0, positions: 0 };
  return { score: sum / positions, coverage: hits / positions, positions };
}

function bestPhase(
  flux: Float32Array,
  hopMs: number,
  eighthMs: number,
  fromMs = 0,
  toMs = Infinity
): { phaseMs: number; score: number; coverage: number; prominence: number } {
  const scores: number[] = [];
  let bestPhaseMs = 0;
  let bestScore = -1;
  let bestCoverage = 0;
  for (let phase = 0; phase < eighthMs; phase += HOP_MS) {
    const r = combScore(flux, hopMs, eighthMs, phase, fromMs, toMs);
    scores.push(r.score);
    if (r.score > bestScore) {
      bestScore = r.score;
      bestPhaseMs = phase;
      bestCoverage = r.coverage;
    }
  }
  const med = median(scores);
  const prominence = bestScore / Math.max(0.02, med);
  return { phaseMs: bestPhaseMs, score: bestScore, coverage: bestCoverage, prominence };
}

/**
 * Estimate the beat grid. With a BPM prior, tempo is refined ±2.5% and the
 * phase is measured from transients. Without one, tempo is searched and
 * the result is trusted less (caller gates harder via confidence).
 */
export function estimateBeatGrid(
  beat: PcmStereo,
  bpmPrior: number | null | undefined
): BeatGridEstimate {
  const notes: string[] = [];
  const env = onsetEnvelope(beat, MAX_BEAT_ANALYSIS_SEC);
  const durMs = env.flux.length * env.hopMs;
  if (durMs < 4000) {
    return {
      bpm: bpmPrior && bpmPrior > 0 ? bpmPrior : 0,
      bpmSource: "none",
      phaseMs: 0,
      eighthMs: 0,
      confidence: 0,
      driftMs: null,
      notes: ["beat_too_short"],
    };
  }

  const prior =
    typeof bpmPrior === "number" && Number.isFinite(bpmPrior) && bpmPrior >= 55 && bpmPrior <= 190
      ? bpmPrior
      : null;

  let bpm = 0;
  let bpmSource: BeatGridEstimate["bpmSource"] = "none";
  let phase: ReturnType<typeof bestPhase> | null = null;

  if (prior) {
    // Refine tempo around the prior: requested/project tempo and the
    // generated beat's actual tempo routinely differ by ~1%.
    let best: { bpm: number; phase: ReturnType<typeof bestPhase>; adj: number } | null = null;
    for (let f = 0.975; f <= 1.0251; f += 0.0025) {
      const cand = prior * f;
      const p = bestPhase(env.flux, env.hopMs, 30000 / cand);
      // Prefer the prior unless another tempo combs clearly better:
      // envelope noise otherwise "refines" a correct tempo into drift.
      const adj = p.score * (1 - 4 * Math.abs(f - 1));
      if (!best || adj > best.adj) best = { bpm: cand, phase: p, adj };
    }
    bpm = best!.bpm;
    phase = best!.phase;
    bpmSource = "prior_refined";
    if (Math.abs(bpm - prior) / prior > 0.004) {
      notes.push(`bpm_refined:${prior.toFixed(1)}->${bpm.toFixed(1)}`);
    }
  } else {
    let best: { bpm: number; phase: ReturnType<typeof bestPhase>; adj: number } | null = null;
    for (let cand = 72; cand <= 164; cand += 2) {
      const p = bestPhase(env.flux, env.hopMs, 30000 / cand);
      // Slight preference for the common vocal range on near-ties
      // (octave ambiguity: double/half tempo grids also comb well).
      const adj = p.score * (cand >= 82 && cand <= 145 ? 1.04 : 1);
      if (!best || adj > best.adj) best = { bpm: cand, phase: p, adj };
    }
    // Fine refine around the coarse winner.
    const coarse = best!.bpm;
    for (let f = 0.98; f <= 1.0201; f += 0.0025) {
      const cand = coarse * f;
      const p = bestPhase(env.flux, env.hopMs, 30000 / cand);
      if (p.score > best!.phase.score) best = { bpm: cand, phase: p, adj: p.score };
    }
    bpm = best!.bpm;
    phase = best!.phase;
    bpmSource = "estimated";
    notes.push(`bpm_estimated:${bpm.toFixed(1)}`);
  }

  const eighthMs = 30000 / bpm;
  // Confidence from transient evidence only: how much better the best
  // phase combs than a typical phase, and how many grid points actually
  // carry an onset. A pad/ambient beat scores near zero on both.
  const prominenceNorm = clamp01((phase!.prominence - 1) / 1.1);
  const strengthNorm = clamp01(phase!.score / 0.85);
  let confidence =
    (0.42 * prominenceNorm + 0.33 * clamp01(phase!.coverage / 0.75) + 0.25 * strengthNorm) *
    // Absolute-strength gate: a pad's tiny periodic flux can comb with
    // high prominence; without real transients there is no grid to trust.
    clamp01((phase!.score - 0.18) / 0.35);
  if (bpmSource === "estimated") confidence *= 0.82;
  // Transient-sparsity gate: real drums are brief flux spikes (a few % of
  // frames); a beating pad / tremolo chord has high flux everywhere and
  // can comb spuriously despite having no grid to align to.
  let hot = 0;
  for (let i = 0; i < env.flux.length; i++) if ((env.flux[i] || 0) >= 0.6) hot++;
  const duty = env.flux.length ? hot / env.flux.length : 1;
  if (duty > 0.06) {
    confidence *= clamp01(1 - (duty - 0.06) / 0.12);
    notes.push(`flux_duty:${duty.toFixed(3)}`);
  }

  // Tempo drift: phase in each half (fixed tempo). Only trusted when both
  // halves comb clearly; a drifting generated beat makes a single grid a lie.
  let driftMs: number | null = null;
  const half = durMs / 2;
  if (half > 12000) {
    const a = bestPhase(env.flux, env.hopMs, eighthMs, 0, half);
    const b = bestPhase(env.flux, env.hopMs, eighthMs, half, durMs);
    if (a.prominence > 1.35 && b.prominence > 1.35) {
      let d = Math.abs(a.phaseMs - b.phaseMs) % eighthMs;
      if (d > eighthMs / 2) d = eighthMs - d;
      driftMs = d;
      if (d > 30) {
        confidence *= Math.max(0.35, 1 - (d - 30) / 60);
        notes.push(`tempo_drift:${d.toFixed(0)}ms`);
      }
    }
  }

  return {
    bpm,
    bpmSource,
    phaseMs: phase!.phaseMs,
    eighthMs,
    confidence: clamp01(confidence),
    driftMs,
    notes,
  };
}

type OnsetSample = {
  /** Song-timeline onset, ms. */
  songMs: number;
  /** Offset vs nearest eighth grid point, ms (+ = late). */
  offsetMs: number;
  attack: number;
  phraseIndex: number | null;
};

function gridOffsetMs(songMs: number, grid: BeatGridEstimate): number {
  const e = grid.eighthMs;
  let r = (songMs - grid.phaseMs) % e;
  if (r < 0) r += e;
  if (r > e / 2) r -= e;
  return r;
}

/** Refine a phrase's musical onset from the lead onset envelope. */
function phraseOnsetMs(
  env: Envelope,
  phrase: PhraseRegion,
  sampleRate: number
): { onsetMs: number; attack: number } {
  const startMs = (phrase.startSample / sampleRate) * 1000;
  const from = Math.max(0, Math.floor((startMs - 30) / env.hopMs));
  const to = Math.min(env.flux.length - 1, Math.ceil((startMs + 220) / env.hopMs));
  let peakIdx = from;
  let peak = 0;
  for (let i = from; i <= to; i++) {
    if ((env.flux[i] || 0) > peak) {
      peak = env.flux[i] || 0;
      peakIdx = i;
    }
  }
  // Walk back from the flux peak to where the attack begins (30% of peak),
  // so a soft vowel ramp is not measured as "late" by its own rise time.
  let idx = peakIdx;
  while (idx > from && (env.flux[idx - 1] || 0) > peak * 0.3) idx--;
  return { onsetMs: idx * env.hopMs, attack: peak };
}

/**
 * Extra phrase-like onset samples for continuous takes where phrase
 * detection merges everything into one region: strong onsets preceded by
 * a real energy dip (a breath/pause), at least 650 ms apart. Used only
 * for the consistent-offset estimate, never for nudges.
 */
function augmentOnsetSamples(
  env: Envelope,
  existingMs: number[],
  startMs: number,
  grid: BeatGridEstimate
): OnsetSample[] {
  const out: OnsetSample[] = [];
  const minSepFrames = Math.floor(650 / HOP_MS);
  let lastIdx = -minSepFrames;
  for (let i = 2; i < env.flux.length - 10 && out.length < 32; i++) {
    const f = env.flux[i] || 0;
    if (f < 0.95 || f < (env.flux[i - 1] || 0) || f < (env.flux[i + 1] || 0)) continue;
    if (i - lastIdx < minSepFrames) continue;
    const tMs = i * env.hopMs;
    if (existingMs.some((m) => Math.abs(m - tMs) < 300)) continue;
    // Energy dip before, energy present after.
    let preMin = Infinity;
    for (let j = Math.max(0, i - 36); j < i - 4; j++) preMin = Math.min(preMin, env.energy[j] || 0);
    let post = 0;
    for (let j = i; j < Math.min(env.energy.length, i + 12); j++) {
      post = Math.max(post, env.energy[j] || 0);
    }
    if (!(post > 0.02) || preMin > post * 0.38) continue;
    lastIdx = i;
    const songMs = startMs + tMs;
    out.push({
      songMs,
      offsetMs: gridOffsetMs(songMs, grid),
      attack: f,
      phraseIndex: null,
    });
  }
  return out;
}

function genreFeel(genre: string | null | undefined): {
  laidBackMaxMs: number;
  residualTargetMs: number;
} {
  const g = (genre || "").toLowerCase();
  if (g.includes("rnb") || g.includes("r&b") || g.includes("soul") || g.includes("ballad") || g.includes("gospel")) {
    return { laidBackMaxMs: 42, residualTargetMs: 16 };
  }
  if (g.includes("trap") || g.includes("hip") || g.includes("rap") || g.includes("drill")) {
    return { laidBackMaxMs: 32, residualTargetMs: 10 };
  }
  if (g.includes("afro") || g.includes("amapiano")) {
    return { laidBackMaxMs: 36, residualTargetMs: 14 };
  }
  return { laidBackMaxMs: 36, residualTargetMs: 12 };
}

/** Whole-layer sample shift (no stretch). Positive = later. */
function shiftPcm(pcm: PcmStereo, shiftMs: number): PcmStereo {
  const shift = Math.round((shiftMs / 1000) * pcm.sampleRate);
  if (shift === 0) return pcm;
  const out: PcmStereo = {
    left: new Float32Array(pcm.left.length),
    right: new Float32Array(pcm.right.length),
    sampleRate: pcm.sampleRate,
  };
  for (let i = 0; i < pcm.left.length; i++) {
    const d = i + shift;
    if (d < 0 || d >= out.left.length) continue;
    out.left[d] = pcm.left[i] || 0;
    out.right[d] = pcm.right[i] || 0;
  }
  return out;
}

/**
 * Move phrase regions by their nudge with raised-cosine micro-crossfades.
 * Regions are pre-bounded to the silence gaps around each phrase, so a
 * nudge can never overlap a neighbouring phrase.
 */
function applyPhraseNudges(
  pcm: PcmStereo,
  moves: { regionStart: number; regionEnd: number; shiftMs: number }[]
): PcmStereo {
  if (!moves.length) return pcm;
  const sr = pcm.sampleRate;
  const fade = Math.max(16, Math.floor(0.012 * sr));
  const out = cloneStereo(pcm);
  const srcL = pcm.left;
  const srcR = pcm.right;
  for (const mv of moves) {
    const shift = Math.round((mv.shiftMs / 1000) * sr);
    const len = mv.regionEnd - mv.regionStart;
    if (len < fade * 2 || shift === 0) continue;
    const windowAt = (i: number): number => {
      if (i < fade) return 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
      if (i > len - fade) return 0.5 - 0.5 * Math.cos((Math.PI * (len - i)) / fade);
      return 1;
    };
    // Fade the original region out, then paste the shifted copy in.
    for (let i = 0; i < len; i++) {
      const idx = mv.regionStart + i;
      if (idx < 0 || idx >= out.left.length) continue;
      const keep = 1 - windowAt(i);
      out.left[idx] = (out.left[idx] || 0) * keep;
      out.right[idx] = (out.right[idx] || 0) * keep;
    }
    for (let i = 0; i < len; i++) {
      const s = mv.regionStart + i;
      const d = s + shift;
      if (s < 0 || s >= srcL.length || d < 0 || d >= out.left.length) continue;
      const w = windowAt(i);
      out.left[d] = (out.left[d] || 0) + (srcL[s] || 0) * w;
      out.right[d] = (out.right[d] || 0) + (srcR[s] || 0) * w;
    }
  }
  return out;
}

function noOp(
  lead: PcmStereo,
  grid: BeatGridEstimate,
  reason: string,
  partial: Partial<LeadGridReport> = {}
): { pcm: PcmStereo; report: LeadGridReport } {
  return {
    pcm: lead,
    report: {
      applied: false,
      reason,
      bpmUsed: grid.bpm > 0 ? Number(grid.bpm.toFixed(2)) : null,
      bpmSource: grid.bpmSource,
      gridPhaseMs: grid.eighthMs > 0 ? grid.phaseMs : null,
      gridConfidence: Number(grid.confidence.toFixed(3)),
      confidence: 0,
      phraseCount: 0,
      sampleCount: 0,
      inlierCount: 0,
      medianOffsetMs: null,
      globalShiftMs: 0,
      residualMedianMs: null,
      phraseNudges: [],
      notes: [...grid.notes],
      ...partial,
    },
  };
}

/**
 * Align one lead layer to the beat grid. `startMs` is the layer's song
 * placement; the returned PCM keeps the same length and placement (the
 * shift lives inside the PCM — see module header for why).
 */
export function alignLeadToGrid(opts: {
  lead: PcmStereo;
  grid: BeatGridEstimate;
  startMs: number;
  genre?: string | null;
}): { pcm: PcmStereo; report: LeadGridReport } {
  const { lead, grid } = opts;
  const startMs = Math.max(0, Number(opts.startMs) || 0);
  const sr = lead.sampleRate;
  if (!(sr > 0) || lead.left.length < sr) return noOp(lead, grid, "lead_too_short");
  if (grid.eighthMs <= 0 || grid.confidence < 0.55) {
    return noOp(lead, grid, "low_grid_confidence");
  }
  if (grid.driftMs !== null && grid.driftMs > 45) {
    return noOp(lead, grid, "tempo_drift");
  }

  const phrases = analyzeVocalPhrases(lead).phrases.filter(
    (p) => p.endSample - p.startSample >= Math.floor(0.15 * sr)
  );
  const env = onsetEnvelope(lead);
  const samples: OnsetSample[] = [];
  const phraseOnsets: { onsetMs: number; attack: number }[] = [];
  phrases.forEach((ph, i) => {
    const o = phraseOnsetMs(env, ph, sr);
    phraseOnsets.push(o);
    const songMs = startMs + o.onsetMs;
    samples.push({
      songMs,
      offsetMs: gridOffsetMs(songMs, grid),
      attack: o.attack,
      phraseIndex: i,
    });
  });
  if (samples.length < 6) {
    samples.push(
      ...augmentOnsetSamples(env, phraseOnsets.map((o) => o.onsetMs), startMs, grid)
    );
  }

  const usable = samples.filter(
    (s) => Math.abs(s.offsetMs) <= MAX_USABLE_OFFSET_MS && s.attack >= 0.5
  );
  const base: Partial<LeadGridReport> = {
    phraseCount: phrases.length,
    sampleCount: usable.length,
  };
  if (usable.length < MIN_INLIERS) {
    return noOp(lead, grid, "too_few_phrase_onsets", base);
  }

  const med = median(usable.map((s) => s.offsetMs));
  const inliers = usable.filter((s) => Math.abs(s.offsetMs - med) <= INLIER_BAND_MS);
  const inlierFrac = inliers.length / usable.length;
  const mad = median(usable.map((s) => Math.abs(s.offsetMs - med)));
  const sampleConf =
    0.45 * clamp01(inliers.length / 6) + 0.4 * inlierFrac + 0.15 * clamp01(1 - mad / 24);
  const confidence = clamp01(0.55 * grid.confidence + 0.45 * sampleConf);
  base.inlierCount = inliers.length;
  base.medianOffsetMs = Number(med.toFixed(1));
  base.confidence = Number(confidence.toFixed(3));

  if (inliers.length < MIN_INLIERS || inlierFrac < 0.5) {
    return noOp(lead, grid, "inconsistent_offsets", base);
  }
  if (confidence < 0.6) {
    return noOp(lead, grid, "low_confidence", base);
  }

  const feel = genreFeel(opts.genre);
  const notes = [...grid.notes];
  let globalShiftMs = 0;
  let reason = "on_grid";
  if (Math.abs(med) <= 12) {
    reason = "on_grid";
  } else if (med > 12 && med <= feel.laidBackMaxMs) {
    reason = "laid_back_preserved";
  } else if (med > feel.laidBackMaxMs) {
    globalShiftMs = Math.max(GLOBAL_SHIFT_MIN_MS, -(med - feel.residualTargetMs));
    reason = "consistent_late_corrected";
  } else if (med >= -22) {
    reason = "ahead_preserved";
  } else {
    globalShiftMs = Math.min(GLOBAL_SHIFT_MAX_MS, -(med + 8));
    reason = "consistent_early_corrected";
  }

  // Head/tail guard: an earlier shift truncates the layer head, a later
  // shift truncates the tail. Never cut into the first/last phrase.
  if (globalShiftMs < 0 && phrases.length) {
    const firstOnsetMs = phraseOnsets[0]!.onsetMs;
    const maxEarlier = Math.max(0, firstOnsetMs - 10);
    if (-globalShiftMs > maxEarlier) {
      globalShiftMs = -maxEarlier;
      notes.push("head_guard_capped");
    }
  }
  if (globalShiftMs > 0 && phrases.length) {
    const lastEndMs = (phrases[phrases.length - 1]!.endSample / sr) * 1000;
    const tailMs = (lead.left.length / sr) * 1000 - lastEndMs;
    const maxLater = Math.max(0, tailMs - 30);
    if (globalShiftMs > maxLater) {
      globalShiftMs = maxLater;
      notes.push("tail_guard_capped");
    }
  }
  if (Math.abs(globalShiftMs) < 8) globalShiftMs = 0;
  const residualMedianMs = med + globalShiftMs;

  // Phrase nudges: outliers vs the take's own feel (residual median),
  // never vs the grid line — laid-back phrasing stays laid-back.
  type Move = { regionStart: number; regionEnd: number; shiftMs: number };
  const moves: Move[] = [];
  const nudges: LeadGridReport["phraseNudges"] = [];
  const phraseSamples = usable.filter((s) => s.phraseIndex !== null);
  const candidates = phraseSamples.filter((s) => {
    const deviation = s.offsetMs + globalShiftMs - residualMedianMs;
    return Math.abs(deviation) >= PHRASE_NUDGE_MIN_DEVIATION_MS && s.attack >= 0.7;
  });
  if (candidates.length > Math.max(2, phraseSamples.length * 0.6)) {
    notes.push("nudges_skipped_too_many_outliers");
  } else {
    for (const s of candidates.slice(0, 24)) {
      const i = s.phraseIndex!;
      const ph = phrases[i]!;
      const deviation = s.offsetMs + globalShiftMs - residualMedianMs;
      let shiftMs = Math.max(
        -PHRASE_NUDGE_CAP_MS,
        Math.min(PHRASE_NUDGE_CAP_MS, -deviation * 0.7)
      );
      // Region bounded by the silence gaps around the phrase (in the
      // globally-shifted timeline).
      const gShiftSamples = Math.round((globalShiftMs / 1000) * sr);
      const prevEnd = i > 0 ? phrases[i - 1]!.endSample : 0;
      const nextStart = i + 1 < phrases.length ? phrases[i + 1]!.startSample : lead.left.length;
      const regionStart = Math.max(
        Math.floor((prevEnd + ph.startSample) / 2),
        ph.startSample - Math.floor(0.05 * sr)
      );
      const regionEnd = Math.min(
        Math.floor((ph.endSample + nextStart) / 2),
        ph.endSample + Math.floor(0.07 * sr)
      );
      // Keep the moved region inside its gap and inside the buffer.
      const gapLoMs = ((prevEnd + 0.04 * sr - regionStart) / sr) * 1000;
      const gapHiMs = ((nextStart - 0.04 * sr - regionEnd) / sr) * 1000;
      shiftMs = Math.max(gapLoMs, Math.min(gapHiMs, shiftMs));
      if (regionStart + gShiftSamples + (shiftMs / 1000) * sr < 0) continue;
      if (Math.abs(shiftMs) < 8) continue;
      moves.push({
        regionStart: regionStart + gShiftSamples,
        regionEnd: regionEnd + gShiftSamples,
        shiftMs,
      });
      nudges.push({
        phraseIndex: i,
        offsetMs: Number(s.offsetMs.toFixed(1)),
        shiftMs: Number(shiftMs.toFixed(1)),
      });
    }
  }

  if (globalShiftMs === 0 && !moves.length) {
    return noOp(lead, grid, reason, {
      ...base,
      residualMedianMs: Number(residualMedianMs.toFixed(1)),
      notes,
    });
  }

  let pcm = globalShiftMs !== 0 ? shiftPcm(lead, globalShiftMs) : lead;
  pcm = applyPhraseNudges(pcm, moves);

  return {
    pcm,
    report: {
      applied: true,
      reason,
      bpmUsed: Number(grid.bpm.toFixed(2)),
      bpmSource: grid.bpmSource,
      gridPhaseMs: grid.phaseMs,
      gridConfidence: Number(grid.confidence.toFixed(3)),
      confidence: Number(confidence.toFixed(3)),
      phraseCount: phrases.length,
      sampleCount: usable.length,
      inlierCount: inliers.length,
      medianOffsetMs: Number(med.toFixed(1)),
      globalShiftMs: Number(globalShiftMs.toFixed(1)),
      residualMedianMs: Number(residualMedianMs.toFixed(1)),
      phraseNudges: nudges,
      notes,
    },
  };
}
