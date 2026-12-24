import { peakOf, rmsOf, stereoToMono, limitStereo, cloneStereo } from "../dsp";
import type { PcmStereo, QcAdjustCode, QcIssue, QcResult } from "../types";
import { countClippedSamples, measureIntegratedLufs, truePeakDbtp } from "../master/lufs";

/** Issues that mean the render is unusable — fail the job. */
const FATAL_ISSUES: QcIssue[] = ["SILENT_OUTPUT", "INVALID_DURATION", "BROKEN_RENDER"];

/**
 * Run QC on master (and optional mix).
 * Level/peak problems are warnings after soft limiting — only silence / broken / too-short fail hard.
 * Phone + bedroom takes often sit outside studio-ideal RMS; failing those blocked Produce.
 */
/**
 * Vocal-to-beat loudness window (LU, vocal stem minus beat stem as summed).
 * Below the window the vocal gets buried; above it the vocal sits on top of the track.
 * Deliberately wide on the low side: genres differ, and this is a safety rail, not a style target.
 * AP_MIX_BALANCE_V2 (default on) caps the top at +3 LU (was +6): a vocal more than 3 LU
 * over the beat sits on top of the track; QC act then pulls the vocal bus to ~+1.5 LU.
 */
export const VOCAL_TO_BEAT_LU = { min: -1, max: process.env.AP_MIX_BALANCE_V2 === "0" ? 6 : 4.5 };
/** AP_LOUDNESS_V2 (default on) masters to -8 LUFS, so the "too hot" bound is -6.5 (legacy -8). */
export const LOUDNESS_LUFS = { min: -14.5, max: -7.5 };
export const TRUE_PEAK_MAX_DBTP = -0.9;

export function runQc(
  master: PcmStereo,
  mix?: PcmStereo,
  stems?: { vocal?: PcmStereo | null; beat?: PcmStereo | null }
): QcResult {
  const issues: QcIssue[] = [];
  const adjust: QcAdjustCode[] = [];
  const warnings: string[] = [];
  const mono = stereoToMono(master);
  const durationMs = Math.round((mono.length / master.sampleRate) * 1000);
  // Per-channel peak: mono average hid one-channel clipping (L=1.0,R=0.2 -> 0.6).
  const peak = Math.max(peakOf(master.left), peakOf(master.right));
  const rms = rmsOf(mono);

  if (durationMs < 300) issues.push("INVALID_DURATION");
  if (peak < 0.001 && rms < 0.0005) issues.push("SILENT_OUTPUT");
  if (!Number.isFinite(peak) || !Number.isFinite(rms)) issues.push("BROKEN_RENDER");

  if (peak >= 0.999) {
    issues.push("CLIPPING");
    warnings.push("clipping_detected");
  } else if (peak > 0.98) {
    issues.push("EXCESSIVE_PEAK");
    warnings.push("near_clip");
  }

  if (rms < 0.012 && peak < 0.1) {
    issues.push("VOCAL_TOO_QUIET");
    warnings.push("low_level");
  }
  if (rms > 0.42) {
    issues.push("VOCAL_TOO_LOUD");
    warnings.push("high_rms");
  }

  // Streaming delivery checks (BS.1770 loudness, oversampled true peak, clipped samples)
  const lufs = measureIntegratedLufs(master);
  const tpDb = truePeakDbtp(master);
  const clipped = countClippedSamples(master);
  if (lufs > LOUDNESS_LUFS.max) {
    warnings.push("loudness_too_hot");
    adjust.push("LOUDNESS_TOO_HOT");
  }
  if (lufs < LOUDNESS_LUFS.min) {
    warnings.push("loudness_too_quiet");
    adjust.push("LOUDNESS_TOO_QUIET");
  }
  if (tpDb > TRUE_PEAK_MAX_DBTP) {
    warnings.push("true_peak_over");
    adjust.push("TRUE_PEAK_OVER");
  }
  if (clipped > 0) {
    warnings.push("clipped_samples");
    adjust.push("CLIPPING");
  }
  const radioReady =
    lufs <= LOUDNESS_LUFS.max && lufs >= LOUDNESS_LUFS.min && tpDb <= TRUE_PEAK_MAX_DBTP && clipped === 0;

  // Vocal vs beat, measured on the separate stems as they were summed (not the master's RMS).
  let vocalToBeatLu: number | undefined;
  if (stems?.vocal && stems?.beat) {
    const vL = measureIntegratedLufs(stems.vocal);
    const bL = measureIntegratedLufs(stems.beat);
    if (Number.isFinite(vL) && Number.isFinite(bL) && vL > -70 && bL > -70) {
      vocalToBeatLu = Math.round((vL - bL) * 10) / 10;
      if (vocalToBeatLu < VOCAL_TO_BEAT_LU.min) {
        warnings.push("vocal_buried");
        adjust.push("VOCAL_TOO_QUIET");
      } else if (vocalToBeatLu > VOCAL_TO_BEAT_LU.max) {
        warnings.push("vocal_too_loud");
        adjust.push("VOCAL_TOO_LOUD");
      }
    }
  }

  // Vocal vs beat dominance is not measurable from the summed master alone.
  // Set below from the vocal/beat stems when available (was the master RMS, which measured nothing).
  let vocalDominance: number | undefined = mix ? undefined : undefined;

  const fatal = issues.some((i) => FATAL_ISSUES.includes(i));
  const softIssues = issues.filter((i) => !FATAL_ISSUES.includes(i));
  for (const i of softIssues) {
    if (!warnings.includes(i.toLowerCase())) warnings.push(`qc_${i.toLowerCase()}`);
  }

  return {
    passed: !fatal,
    issues: fatal ? issues.filter((i) => FATAL_ISSUES.includes(i)) : [],
    warnings: [
      ...warnings,
      ...(!fatal && softIssues.length ? softIssues.map((i) => `soft_${i}`) : []),
    ],
    metrics: { peak, rms, durationMs, vocalDominance: vocalToBeatLu ?? vocalDominance, lufs, truePeakDbtp: tpDb, clippedSamples: clipped, vocalToBeatLu },
    radioReady,
    adjust: fatal ? [] : Array.from(new Set(adjust)),
  };
}

/**
 * Final safety pass before QC: gentle limit if peak is hot so CLIPPING is rare.
 */
export function safetyLimitMaster(master: PcmStereo, ceilingDb = -1): PcmStereo {
  const out = cloneStereo(master);
  const mono = stereoToMono(out);
  const peak = peakOf(mono);
  if (peak > 0.95) {
    limitStereo(out, ceilingDb);
  }
  return out;
}
