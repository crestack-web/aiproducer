import { applyGainStereo, dbToGain, peakOf, rmsOf, stereoToMono } from "../dsp";
import type { PcmStereo } from "../types";
import { measureIntegratedLufs, truePeakLinear } from "./lufs";
import {
  DEFAULT_MASTER_TARGET_LUFS,
  masterToLoudnessTarget,
  truePeakLimitLookahead,
  type MasterLoudnessReport,
} from "./master-loudness";

/**
 * Integrated loudness in LUFS (ITU-R BS.1770-4, gated).
 * Name kept for existing callers; this is now a real LUFS measurement, not an RMS proxy.
 */
export function estimateLoudnessProxyDb(pcm: PcmStereo): number {
  return measureIntegratedLufs(pcm);
}

function truePeakApprox(pcm: PcmStereo): number {
  return truePeakLinear(pcm);
}

/**
 * True-peak limiter: inter-sample-aware lookahead limiter (3 ms lookahead, 80 ms
 * release) verified with the 4x-oversampled meter. Previously a 2 ms sample-peak
 * limiter followed by scaling the WHOLE song down on any inter-sample over.
 * `marginDb` is kept for call compatibility (the new limiter targets the ceiling exactly).
 */
export function truePeakLimit(pcm: PcmStereo, ceilingDb = -1, marginDb = 0.5): void {
  void marginDb;
  truePeakLimitLookahead(pcm, ceilingDb);
}

/**
 * Single-pass RMS normalize with peak headroom guard.
 * Allows up to ±18 dB so quiet mixes can reach streaming levels.
 */
export function normalizeRmsProxy(pcm: PcmStereo, targetRmsDb = -14): void {
  const mono = stereoToMono(pcm);
  const r = rmsOf(mono);
  if (r < 1e-9) return;
  const currentDb = 20 * Math.log10(r);
  let delta = targetRmsDb - currentDb;
  const peak = Math.max(peakOf(pcm.left), peakOf(pcm.right), truePeakApprox(pcm));
  if (peak > 1e-9) {
    // Leave ~1.2 dB for the limiter to work, not 0.95 hard stop
    const headroomDb = 20 * Math.log10(0.88 / peak);
    if (delta > headroomDb && headroomDb > 0) {
      // Take available headroom; limiter pass will catch peaks after iterative boost
      delta = Math.min(delta, Math.max(headroomDb, 6));
    }
  }
  const g = dbToGain(Math.max(-12, Math.min(18, delta)));
  applyGainStereo(pcm, g);
}

export type LoudnessNormalizeResult = {
  beforeDb: number;
  afterDb: number;
  targetDb: number;
  passes: number;
  totalGainDb: number;
  /** Full mastering-loudness report (target, true peak, limiter GR, capping). */
  report?: MasterLoudnessReport;
};

/**
 * Multi-pass: boost toward target → true-peak limit → remeasure.
 * Designed so a −21 LUFS-ish mix can reach ~−12 to −14 without clipping.
 *
 * targetLufs is the profile streaming target. We map it to an RMS proxy
 * a bit hotter than the LUFS number (music crest) so measured platforms
 * land near the intended integrated range.
 */
export function normalizeToStreamingTarget(
  pcm: PcmStereo,
  targetLufs: number,
  ceilingDb = -1.0,
  marginDb = 0.35
): LoudnessNormalizeResult {
  // Measured in real LUFS (BS.1770-4). Commercial range: -14 (very dynamic) to -7.5.
  void marginDb;
  const target = Math.max(
    -14,
    Math.min(-7.5, Number.isFinite(targetLufs) ? targetLufs : DEFAULT_MASTER_TARGET_LUFS)
  );
  const report = masterToLoudnessTarget(pcm, target, ceilingDb);
  return {
    beforeDb: report.beforeLufs,
    afterDb: report.afterLufs,
    targetDb: target,
    passes: report.passes,
    totalGainDb: report.gainDb,
    report,
  };
}
