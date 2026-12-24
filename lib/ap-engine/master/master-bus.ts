/**
 * Shared master bus — the single source of truth for turning a finished
 * stereo mix into a mastered song, used by BOTH the Produce path
 * (lib/ap-engine/jobs/fast-produce.ts) and the Console export bounce
 * (lib/client/session-master.ts).
 *
 * Before this module the two call sites diverged: Produce ran trailing
 * dead-air trim → mix-bus glue → peak-safety trim → mastering agent with
 * the project genre → final true-peak safety → clamp → 24-bit WAV, while
 * Console export ran only the agent, with no genre (every export mastered
 * to the R&B −10 LUFS default), a "loud" mood Produce never passes, and a
 * 16-bit encode. Export is a user mix (their levels/pan/FX/automation are
 * respected — this bus never remixes, it only masters the stereo sum).
 *
 * Pure TS + DSP, browser-safe (env reads go through apEnvFlagEnabled).
 */
import {
  applyGainStereo,
  cloneStereo,
  compressStereo,
  dbToGain,
  limitStereo,
  peakOf,
} from "../dsp";
import type { CompressorParams, MasterDecision, PcmStereo } from "../types";
import { runMasteringAgent, type MasterAgentResult } from "./agent-core";
import { apEnvFlagEnabled } from "./env";
import { truePeakLimit } from "./loudness";
import { loudnessV2Enabled, resolveMasterTargetLufs } from "./master-loudness";

export const MASTER_CEILING_DB = -1.0;

/** AP_GLUE_V2=0 restores the -14 dB / 1.2-2.2:1 / 10-60 ms mix glue. */
export function glueV2Enabled(): boolean {
  return apEnvFlagEnabled("AP_GLUE_V2");
}

/**
 * Mix-bus glue settings (pre-master). Detector HPF 130 Hz + no makeup:
 * full-band peak detection let kick/sub duck the vocal on every beat;
 * makeup just pushed peaks into the limiter.
 */
export function mixGlueParams(vibe: {
  busCompressionRatio: number;
  busAttackMs: number;
}): CompressorParams {
  if (glueV2Enabled()) {
    return {
      thresholdDb: -10,
      ratio: Math.max(1.2, Math.min(1.5, vibe.busCompressionRatio)),
      attackMs: Math.max(30, Math.min(60, vibe.busAttackMs)),
      releaseMs: 220,
      makeupDb: 0,
      detectorHighPassHz: 130,
    };
  }
  return {
    thresholdDb: -14,
    ratio: Math.max(1.2, Math.min(2.2, vibe.busCompressionRatio)),
    attackMs: Math.max(10, Math.min(60, vibe.busAttackMs)),
    releaseMs: 180,
    makeupDb: 0.6,
    detectorHighPassHz: 130,
  };
}

/**
 * Mix-bus peak safety. AP_LOUDNESS_V2: a clean static trim so the peak sits
 * at -1.5 dBFS (no limiting) when it is above -1 dBFS. Legacy:
 * limitStereo(-1.0). Returns the trim in dB (0 when nothing was done; NaN
 * when the legacy limiter ran).
 */
export function mixBusPeakSafety(mix: PcmStereo): number {
  const pk = Math.max(peakOf(mix.left), peakOf(mix.right), 1e-9);
  if (pk <= dbToGain(-1.0)) return 0;
  if (loudnessV2Enabled()) {
    const g = dbToGain(-1.5) / pk;
    applyGainStereo(mix, g);
    return 20 * Math.log10(g);
  }
  limitStereo(mix, -1.0);
  return Number.NaN;
}

/** Clamp any numerical overshoot to ±1 before encode. */
export function clampUnit(pcm: PcmStereo): void {
  for (let i = 0; i < pcm.left.length; i++) {
    if (pcm.left[i]! > 1) pcm.left[i] = 1;
    if (pcm.left[i]! < -1) pcm.left[i] = -1;
    if (pcm.right[i]! > 1) pcm.right[i] = 1;
    if (pcm.right[i]! < -1) pcm.right[i] = -1;
  }
}

/**
 * Post-agent true-peak safety. AP_LOUDNESS_V2: ONE truePeakLimit(-1) (the
 * agent already limited; this is a no-op unless something overshot).
 * Legacy: -1 then -1.2 if hot.
 */
export function finalTruePeakSafety(master: PcmStereo, ceilingDb: number): void {
  truePeakLimit(master, ceilingDb, 0.35);
  if (loudnessV2Enabled()) return;
  if (Math.max(peakOf(master.left), peakOf(master.right), 1e-9) > dbToGain(-0.8)) {
    truePeakLimit(master, -1.2, 0.2);
  }
}

/**
 * Trailing dead-air trim: keep up to the last 50 ms block above -58 dBFS
 * plus a 1 s ring-out, only when that saves over a second and keeps over
 * two seconds. Conservative threshold keeps quiet musical outros intact.
 * Returns the (possibly sliced) PCM and how much was trimmed; the input
 * arrays are never mutated.
 */
export function trimTrailingDeadAir(pcm: PcmStereo): {
  pcm: PcmStereo;
  trimmedMs: number;
} {
  if (!apEnvFlagEnabled("AP_TRAILING_TRIM")) return { pcm, trimmedMs: 0 };
  const sampleRate = pcm.sampleRate;
  const n = Math.min(pcm.left.length, pcm.right.length);
  const block = Math.max(64, Math.floor(sampleRate * 0.05));
  const thrSq = Math.pow(10, -58 / 10);
  let lastActive = -1;
  for (let s0 = n - block; s0 >= 0; s0 -= block) {
    let acc = 0;
    for (let i = s0; i < s0 + block; i++) {
      const m = 0.5 * ((pcm.left[i] || 0) + (pcm.right[i] || 0));
      acc += m * m;
    }
    if (acc / block > thrSq) {
      lastActive = s0 + block;
      break;
    }
  }
  if (lastActive <= 0) return { pcm, trimmedMs: 0 };
  const keep = Math.min(n, lastActive + Math.floor(sampleRate * 1.0));
  if (n - keep <= sampleRate * 1.0 || keep <= sampleRate * 2) {
    return { pcm, trimmedMs: 0 };
  }
  return {
    pcm: {
      left: pcm.left.slice(0, keep),
      right: pcm.right.slice(0, keep),
      sampleRate,
    },
    trimmedMs: Math.round(((n - keep) / sampleRate) * 1000),
  };
}

export type MasterBusOptions = {
  genre?: string | null;
  bpm?: number | null;
  /** Vibe loudness nudge (Produce); omitted/0 for Console export. */
  targetNudgeDb?: number | null;
  /** Explicit integrated LUFS target override. */
  targetLufs?: number | null;
  vocalSit?: "forward" | "blend";
  platform?: "streaming" | "social" | "both";
  /**
   * Pre-master mix glue. Produce passes its vibe values; Console export
   * uses the mid defaults. `false` skips glue (peak safety still runs).
   */
  preBusGlue?: { busCompressionRatio: number; busAttackMs: number } | false;
  /** Trim trailing dead air before mastering (default true). */
  trailingTrim?: boolean;
};

export type MasterBusResult = {
  pcm: PcmStereo;
  targetLufs: number;
  agent: MasterAgentResult;
  trailingTrimMs: number;
  mixTrimDb: number;
  steps: string[];
};

/**
 * Master a finished stereo mix exactly the way Produce does:
 * trailing trim → mix glue → peak-safety trim → mastering agent (genre
 * LUFS target, -1.0 dBTP ceiling, mono low end, bounded air, edge fades)
 * → final true-peak safety → clamp. Input PCM is never mutated.
 */
export function applyMasterBus(
  mix: PcmStereo,
  opts: MasterBusOptions = {}
): MasterBusResult {
  let work = cloneStereo(mix);
  let trailingTrimMs = 0;
  if (opts.trailingTrim !== false) {
    const trimmed = trimTrailingDeadAir(work);
    work = trimmed.pcm;
    trailingTrimMs = trimmed.trimmedMs;
  }

  const steps: string[] = [];
  if (trailingTrimMs > 0) steps.push(`trailing trim ${trailingTrimMs}ms`);

  if (opts.preBusGlue !== false) {
    const glue = opts.preBusGlue ?? { busCompressionRatio: 1.35, busAttackMs: 45 };
    compressStereo(work, mixGlueParams(glue));
    steps.push("mix-bus glue");
  }
  const mixTrimDb = mixBusPeakSafety(work);

  const targetLufs =
    typeof opts.targetLufs === "number" && Number.isFinite(opts.targetLufs)
      ? opts.targetLufs
      : resolveMasterTargetLufs({
          genre: opts.genre ?? null,
          nudgeDb: opts.targetNudgeDb || 0,
        });

  const decision: MasterDecision = {
    eq: [],
    compressor: null,
    limiterCeilingDb: MASTER_CEILING_DB,
    targetLufs,
    makeupDb: 0,
    truePeakMarginDb: 0.35,
  };
  // No mood: Produce never passes one to the agent (style base 0.75).
  // Session export used to force mood "loud" (style 0.85) — more
  // presence/air/glue than the same song produced.
  const agent = runMasteringAgent(work, decision, {
    genre: opts.genre ?? null,
    vocalSit: opts.vocalSit ?? "forward",
    platform: opts.platform ?? "both",
    bpm: opts.bpm ?? null,
    targetLufs,
  });
  const master = agent.pcm;
  finalTruePeakSafety(master, MASTER_CEILING_DB);
  clampUnit(master);

  return {
    pcm: master,
    targetLufs: agent.context.targetLufs,
    agent,
    trailingTrimMs,
    mixTrimDb,
    steps: [...steps, ...agent.steps],
  };
}
