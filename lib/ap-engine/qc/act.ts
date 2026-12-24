/**
 * QC that acts (AP_QC_ACT=0 disables): measure vocal-to-beat balance over
 * vocal-active regions, pre-master clipping and master true peak; when something is
 * out of range, pick ONE gain change (beat or vocal bus, max ±4 dB) so the caller can
 * re-sum the already-processed buses and re-master exactly once.
 */
import type { PcmStereo } from "../types";
import { measureIntegratedLufs, truePeakDbtp } from "../master/lufs";
import { TRUE_PEAK_MAX_DBTP, VOCAL_TO_BEAT_LU } from "./checks";

export const QC_ACT_MAX_GAIN_DB = 4;
/** Pre-master clipping: more than 0.1% of samples at |x| >= 0.999. */
export const QC_CLIP_RATIO_MAX = 0.001;
export const QC_CLIP_THRESHOLD = 0.999;
/** Aim this far inside the balance window when correcting. */
const QC_BALANCE_MARGIN_LU = 1.5;
const QC_HEADROOM_STEP_DB = 1.5;

export function qcActEnabled(): boolean {
  return process.env.AP_QC_ACT !== "0";
}

export type QcActState = {
  /** Vocal bus LUFS minus beat LUFS over vocal-active regions (null = unmeasurable). */
  balanceLu: number | null;
  /** Fraction of pre-master mix samples at |x| >= 0.999. */
  mixClipRatio: number;
  loudnessLufs: number;
  truePeakDb: number;
};

export type QcActDecision = {
  action: "none" | "beat_gain" | "vocal_gain";
  /** Gain change in dB applied to the chosen bus (|gainDb| <= 4). */
  gainDb: number;
  reasons: string[];
};

export function clipRatio(pcm: PcmStereo, threshold = QC_CLIP_THRESHOLD): number {
  const n = Math.min(pcm.left.length, pcm.right.length);
  if (n === 0) return 0;
  let c = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(pcm.left[i] || 0) >= threshold) c++;
    if (Math.abs(pcm.right[i] || 0) >= threshold) c++;
  }
  return c / (2 * n);
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

/**
 * Build the QC state. LUFS scale linearly with gain, so a bus gain change is applied
 * analytically (no extra copy of the buses is needed to measure "after").
 */
export function measureQcState(opts: {
  vocalLufs: number;
  beatActiveLufs: number;
  vocalGainDb?: number;
  beatGainDb?: number;
  preMixClipRatio: number;
  master: PcmStereo;
}): QcActState {
  const v = opts.vocalLufs + (opts.vocalGainDb || 0);
  const b = opts.beatActiveLufs + (opts.beatGainDb || 0);
  const balanceLu =
    Number.isFinite(v) && Number.isFinite(b) && opts.vocalLufs > -60 && opts.beatActiveLufs > -60
      ? round1(v - b)
      : null;
  return {
    balanceLu,
    mixClipRatio: Math.round(opts.preMixClipRatio * 1e6) / 1e6,
    loudnessLufs: round1(measureIntegratedLufs(opts.master)),
    truePeakDb: round1(truePeakDbtp(opts.master)),
  };
}

/** Pure decision helper: at most ONE action, |gainDb| <= 4. */
export function decideQcAction(s: QcActState): QcActDecision {
  const reasons: string[] = [];
  const clamp = (db: number) => Math.max(-QC_ACT_MAX_GAIN_DB, Math.min(QC_ACT_MAX_GAIN_DB, db));
  const bal = s.balanceLu;
  if (bal !== null && Number.isFinite(bal) && bal < VOCAL_TO_BEAT_LU.min) {
    reasons.push("vocal_buried");
    // Lower the beat (raising the vocal would eat headroom).
    const delta = VOCAL_TO_BEAT_LU.min + QC_BALANCE_MARGIN_LU - bal;
    return { action: "beat_gain", gainDb: round1(clamp(-delta)), reasons };
  }
  if (bal !== null && Number.isFinite(bal) && bal > VOCAL_TO_BEAT_LU.max) {
    reasons.push("vocal_too_loud");
    const delta = bal - (VOCAL_TO_BEAT_LU.max - QC_BALANCE_MARGIN_LU);
    return { action: "vocal_gain", gainDb: round1(clamp(-delta)), reasons };
  }
  const clipping = s.mixClipRatio > QC_CLIP_RATIO_MAX;
  const tpOver = Number.isFinite(s.truePeakDb) && s.truePeakDb > TRUE_PEAK_MAX_DBTP;
  if (clipping || tpOver) {
    if (clipping) reasons.push("mix_clipping");
    if (tpOver) reasons.push("true_peak_over");
    // Pull back the bus that keeps the balance inside the window.
    const vocalSide = bal !== null && bal - QC_HEADROOM_STEP_DB >= VOCAL_TO_BEAT_LU.min && bal + QC_HEADROOM_STEP_DB > VOCAL_TO_BEAT_LU.max;
    return {
      action: vocalSide ? "vocal_gain" : "beat_gain",
      gainDb: round1(clamp(-QC_HEADROOM_STEP_DB)),
      reasons,
    };
  }
  return { action: "none", gainDb: 0, reasons };
}

export type QualitySummary = {
  balance_lu: number | null;
  clipping: boolean;
  loudness_lufs: number;
  true_peak_db: number;
  action: string;
  warnings: string[];
};

/** Compact artist-facing summary for job output_data.quality. */
export function buildQualitySummary(opts: {
  state: QcActState | null;
  decision: QcActDecision | null;
  applied: boolean;
  loudnessLufs: number;
  truePeakDb: number;
  warnings?: string[];
}): QualitySummary {
  const s = opts.state;
  const d = opts.decision;
  const warnings: string[] = [];
  if (s?.balanceLu != null) {
    if (s.balanceLu < VOCAL_TO_BEAT_LU.min) warnings.push("vocal_buried");
    if (s.balanceLu > VOCAL_TO_BEAT_LU.max) warnings.push("vocal_too_loud");
  }
  if (s && s.mixClipRatio > QC_CLIP_RATIO_MAX) warnings.push("mix_clipping");
  if (Number.isFinite(opts.truePeakDb) && opts.truePeakDb > TRUE_PEAK_MAX_DBTP) warnings.push("true_peak_over");
  for (const w of opts.warnings || []) if (!warnings.includes(w) && warnings.length < 8) warnings.push(w);
  const action =
    d && d.action !== "none"
      ? `${opts.applied ? "" : "skipped:"}${d.action}${d.gainDb >= 0 ? "+" : ""}${d.gainDb}dB`
      : "none";
  return {
    balance_lu: s ? s.balanceLu : null,
    clipping: s ? s.mixClipRatio > QC_CLIP_RATIO_MAX : false,
    loudness_lufs: round1(opts.loudnessLufs),
    true_peak_db: round1(opts.truePeakDb),
    action,
    warnings,
  };
}

/**
 * Badness score for a QC state (lower = better). Round 2: the re-master was
 * accepted whenever it was merely finite and the right length, so a fix that
 * landed balance but pushed loudness/true-peak/clipping backwards shipped
 * anyway. Balance outside the window, clipping, true-peak over and loudness
 * distance from target all count; balance inside the window is free.
 */
export function qcStateScore(s: QcActState, targetLufs: number): number {
  let score = 0;
  if (s.balanceLu !== null && Number.isFinite(s.balanceLu)) {
    if (s.balanceLu < VOCAL_TO_BEAT_LU.min) score += (VOCAL_TO_BEAT_LU.min - s.balanceLu) * 2;
    if (s.balanceLu > VOCAL_TO_BEAT_LU.max) score += (s.balanceLu - VOCAL_TO_BEAT_LU.max) * 2;
  }
  if (s.mixClipRatio > QC_CLIP_RATIO_MAX) score += 2 + s.mixClipRatio * 100;
  if (Number.isFinite(s.truePeakDb) && s.truePeakDb > TRUE_PEAK_MAX_DBTP) {
    score += (s.truePeakDb - TRUE_PEAK_MAX_DBTP) * 3;
  }
  if (Number.isFinite(s.loudnessLufs) && Number.isFinite(targetLufs)) {
    score += Math.abs(s.loudnessLufs - targetLufs) * 0.5;
  }
  return Math.round(score * 1000) / 1000;
}

/** Accept the QC re-master only when it measurably improves the score. */
export function isQcImprovement(
  before: QcActState,
  after: QcActState,
  targetLufs: number
): boolean {
  if (!Number.isFinite(after.loudnessLufs) || after.loudnessLufs <= -60) return false;
  return qcStateScore(after, targetLufs) < qcStateScore(before, targetLufs) - 0.05;
}
