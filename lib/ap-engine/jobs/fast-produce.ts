import { applyVocalBandDip } from "../mix/balance";
/**
 * Fast produce path (STOPGAP) — timeline assembly + light polish for Vercel time limits.
 *
 * WHY THIS EXISTS (git: f0915f2): full runApArrangement timed out / stalled on Vercel,
 * so Produce was switched to this path by default. Full engine remains via AP_FULL_ENGINE=1.
 *
 * This file is intentionally a temporary quality floor, not the long-term mixer:
 * - Mild musical duck (not rectangular -10 dB gates)
 * - Light HPF + soft gate before any gain boost (noise not scaled up raw)
 * - Conservatively staged gain so peaks stay under 1.0 into the mix bus
 *
 * engineVersion / meta path: "ap-fast-stopgap-2"
 */
import { downloadStorageOrUrl } from "@/lib/audio/roex-assets";
import {
  encodeStereoWav,
  cloneStereo,
  dbToGain,
  applyGainStereo,
  peakOf,
  rmsOf,
  compressStereo,
  applyEqStereo,
  highPassInPlace,
  gateInPlace,
} from "@/lib/ap-engine/dsp";
import { normalizeToInternalPcm } from "@/lib/ap-engine/ingestion/normalize";
import type { PcmStereo } from "@/lib/ap-engine/types";
import {
  normalizeToStreamingTarget,
  truePeakLimit,
  estimateLoudnessProxyDb,
} from "@/lib/ap-engine/master/loudness";
import { runMasteringAgent } from "@/lib/ap-engine/master/agent";
import {
  resolveMasterTargetLufs,
  masterLoudnessDiagnostics,
  loudnessV2Enabled,
  type MasterLoudnessReport,
} from "@/lib/ap-engine/master/master-loudness";
import { measureIntegratedLufs, truePeakDbtp } from "@/lib/ap-engine/master/lufs";
import {
  clampUnit,
  finalTruePeakSafety,
  glueV2Enabled,
  mixBusPeakSafety,
  mixGlueParams,
  trimTrailingDeadAir,
} from "@/lib/ap-engine/master/master-bus";
import {
  applyConsoleFxWithAutomation,
  applyConsoleTrackFx as applyConsoleTrackFxShared,
  type ConsoleTrackFx,
} from "@/lib/audio/console-fx-offline";
import { resolveMasterContext } from "@/lib/ap-engine/master/context";
import { resolveVibeDeltas, applyVibeSectionRide } from "@/lib/ap-engine/vibe";
import type { MasterDecision } from "@/lib/ap-engine/types";
import { analyzePerformance, decideVocalSpace, applyVocalSpace } from "@/lib/ap-engine/space";
import {
  buildArrangementPlan,
  applySectionAutomation,
  type ArrangementPlan,
} from "@/lib/ap-engine/arrangement";
import { resolveGenreProfile } from "@/lib/ap-engine/profiles/genre-profiles";
import {
  resolveLayerRole,
  envelopeIdenticalToLead,
  DEFAULT_ROLE_GAIN_DB,
  DEFAULT_ROLE_WIDTH,
  DEFAULT_ROLE_PAN,
  type VocalRole,
} from "@/lib/ap-engine/roles";
import { applyWidth } from "@/lib/ap-engine/mix/width";
import { polishVocalLayer } from "@/lib/ap-engine/pitch";
import { autoTunePolishOptions } from "@/lib/ap-engine/pitch/autotune-params";
import type { FxAutomationDoc } from "@/lib/ap-engine/fx-automation";
import { smartDeess } from "@/lib/ap-engine/restoration/smart-deess";
import {
  adaptiveToneEnabled,
  applyAdaptiveTone,
  boundedBoostDb,
  genreTonePreset,
} from "@/lib/ap-engine/restoration/adaptive-tone";
import { runQc } from "@/lib/ap-engine/qc/checks";
import {
  qcActEnabled,
  clipRatio,
  measureQcState,
  decideQcAction,
  isQcImprovement,
  buildQualitySummary,
  type QcActState,
  type QcActDecision,
  type QualitySummary,
} from "@/lib/ap-engine/qc/act";
import { processLeadDynamics } from "@/lib/ap-engine/production/lead-dynamics";
import { applyVocalSpaceDry } from "@/lib/ap-engine/space/apply";
import { addSpaceBusReturns, applySectionSpaceEnvelope, type SpaceSends } from "@/lib/ap-engine/space/bus";
import { estimateKeyFromBeat } from "@/lib/ap-engine/fullness/key-detect";
import { loopExtendBeatPcm } from "@/lib/audio/beat-qc";
import type { VocalSpaceDecision } from "@/lib/ap-engine/space/decide";
import { applyDynamicVocalCarve } from "@/lib/ap-engine/mix/dynamic-carve";
import {
  mixBalanceV2Enabled,
  stackSpreadEnabled,
  beatGainForBalance,
  leadPushLinear,
  leadTargetRatio,
  STACK_SPREAD_GAIN_DB,
  assignStackPans,
  leadArrangementEnabled,
  LEAD_ARRANGEMENT_BEAT_FLOOR,
  vocalLiftForBalance,
} from "@/lib/ap-engine/mix/mix-balance";
import { softClipStereo } from "@/lib/ap-engine/master/master-loudness";
import {
  alignLeadToGrid,
  estimateBeatGrid,
  leadGridEnabled,
  type BeatGridEstimate,
  type LeadGridReport,
} from "@/lib/ap-engine/timing/lead-grid";

/**
 * AP_LEAD_ARRANGEMENT: clip ratio of a float mix bus as it will be after the mix-bus
 * peak trim (mixBusPeakSafety scales the whole bus to -1.5 dBFS when it peaks above -1 dBFS).
 * A 32-bit float bus above 1.0 is not clipped — only the trimmed result matters.
 */
function floatBusClipRatio(mix: PcmStereo): number {
  const pk = Math.max(peakOf(mix.left), peakOf(mix.right), 1e-9);
  const scale = pk > dbToGain(-1.0) ? dbToGain(-1.5) / pk : 1;
  return clipRatio(mix, QC_CLIP_THRESHOLD_LOCAL / scale);
}
const QC_CLIP_THRESHOLD_LOCAL = 0.999;
import {
  decideConsolePolicy,
  KEEP_MY_SOUND_HPF_HZ,
  type ConsolePolicy,
} from "@/lib/ap-engine/mix/console-policy";

/** AP_TONE_V2=0 restores lead 3.2 kHz +2.2 dB and the ×0.45 vibe presence factor. */
function toneV2Enabled(): boolean {
  return process.env.AP_TONE_V2 !== "0";
}
/** Append trailing silence so reverb/delay tails ring out (in place). */
function padVocalTail(pcm: PcmStereo): void {
  const tailPad = Math.floor(VOCAL_TAIL_PAD_SEC * pcm.sampleRate);
  const nl = new Float32Array(pcm.left.length + tailPad);
  const nr = new Float32Array(pcm.right.length + tailPad);
  nl.set(pcm.left);
  nr.set(pcm.right);
  pcm.left = nl;
  pcm.right = nr;
}

/** Send/return space buses (AP_SPACE_BUS=0 restores the legacy per-layer reverb path). */
function spaceBusEnabled(): boolean {
  return process.env.AP_SPACE_BUS !== "0";
}
/** Lead ride + serial/parallel dynamics (AP_LEAD_DYNAMICS=0 restores the single compressor). */
function leadDynamicsEnabled(): boolean {
  return process.env.AP_LEAD_DYNAMICS !== "0";
}
/** Vocal-keyed dynamic beat carve (AP_DYNAMIC_CARVE=0 restores the static 1–5 kHz dip). */
function dynamicCarveEnabled(): boolean {
  return process.env.AP_DYNAMIC_CARVE !== "0";
}
/** Loudness-based beat level (AP_BEAT_LEVEL=0 restores the fixed 0.78). */
function beatLevelEnabled(): boolean {
  return process.env.AP_BEAT_LEVEL !== "0";
}

/** Trailing silence appended to each vocal before space/FX so reverb/delay tails ring out. */
const VOCAL_TAIL_PAD_SEC = 3;

export type FastTrackFx = {
  gainDb?: number;
  pan?: number;
  eqLowDb?: number;
  eqMidDb?: number;
  eqHighDb?: number;
  compress?: number;
  reverb?: number;
  delay?: number;
  saturation?: number;
  width?: number;
  air?: number;
  rotorMix?: number;
  rotorSpeed?: number;
  rotorDepth?: number;
  rotorWarmth?: number;
  rotorFast?: number;
  springMix?: number;
  springDelay?: number;
  springTension?: number;
  springDamp?: number;
  springMod?: number;
  deEss?: number;
  gate?: number;
  noiseReduce?: number;
  phraseCleanup?: number;
  autoTuneEnabled?: number;
  autoTuneAmount?: number;
  autoTuneMode?: number;
  autoTuneKey?: number;
  autoTuneScale?: number;
  voiceChanger?: number;
  voicePitchSemis?: number;
  voiceCharacter?: number;
  highPassHz?: number;
  lowPassHz?: number;
  limiter?: number;
  chorus?: number;
  telephone?: number;
  doubler?: number;
  slapDelay?: number;
  plateReverb?: number;
};

/** Apply Console Track FX on top of role processing (matches producer-view intent). */

/** Offline automation: re-apply key params in ~50ms blocks along the timeline. */
/** @deprecated use applyConsoleFxWithAutomation — kept for any residual refs */
function applyConsoleTrackFx(pcm: PcmStereo, fx: FastTrackFx | null | undefined): void {
  applyConsoleTrackFxShared(pcm, fx as ConsoleTrackFx | null);
}

export type FastVocalLayer = {
  buffer?: Buffer;
  audio_path?: string;
  pathHint?: string;
  startMs?: number | null;
  type?: string | null;
  taskType?: string | null;
  role?: string | null;
  taskId?: string;
  sectionLabel?: string | null;
  /** Console Track FX — affects produced master, not only live preview */
  trackFx?: FastTrackFx | null;
  /** metadata.vocal_scope === "full_song": whole song in one take (no label-driven section treatment). */
  fullSong?: boolean;
  /** metadata.role_user_set: the user chose the type — never re-guess the role from names. */
  roleLocked?: boolean;
  /** Layer already went through runRestorationFrontEnd (normal phased Produce) — skip the extra gate/HPF cleanup. */
  restored?: boolean;
};

/** Fast path engine id — bump when mix/master separation or loudness changes. */
export const FAST_ENGINE_VERSION = "ap-fast-space-13-lead-grid";

/**
 * Post level-match fader from role hierarchy (linear).
 * Lead is vocal-forward; support roles sit clearly under.
 */
function roleGainLinear(role: VocalRole): number {
  // AP_STACK_SPREAD: support faders double -4 / adlib -5 / harmony -8 / background -12 dB
  // (level-match no longer attenuates them first, so the fader alone sets the hierarchy).
  // Unknown purpose sits at double level in both fader modes.
  const spreadDb = stackSpreadEnabled()
    ? role === "unknown"
      ? STACK_SPREAD_GAIN_DB.double
      : STACK_SPREAD_GAIN_DB[role]
    : undefined;
  const db = typeof spreadDb === "number" ? spreadDb : DEFAULT_ROLE_GAIN_DB[role] ?? 0;
  // Lead gets a commercial push on top of 0 dB relative target (AP_MIX_BALANCE_V2: 1.1, was 1.32)
  const leadPush = role === "lead" ? leadPushLinear() : role === "intro" || role === "outro" ? 1.12 : 1.0;
  return Math.pow(10, db / 20) * leadPush;
}

/**
 * Resolve role from the layer's type fields + section label.
 * Whole-word stack detection only, never on the storage path; explicit / user-set /
 * full-song roles are never demoted by name guessing (see resolveLayerRole).
 */
function layerRole(v: FastVocalLayer): VocalRole {
  return resolveLayerRole({
    taskType: v.taskType,
    type: v.type,
    role: v.role,
    sectionLabel: v.sectionLabel,
    fullSong: v.fullSong === true,
    roleLocked: v.roleLocked === true,
  });
}

/**
 * RMS over active (non-silent) 50 ms blocks only, so sparse or long takes are not
 * under-measured by their silence. Falls back to whole-signal RMS when nothing
 * passes the gate.
 */
function activeRmsOf(ch: Float32Array, sampleRate: number, gateDb = -45): number {
  const block = Math.max(64, Math.floor((sampleRate || 48000) * 0.05));
  const gate = Math.pow(10, gateDb / 20);
  const gateSq = gate * gate;
  let sum = 0;
  let count = 0;
  for (let s = 0; s < ch.length; s += block) {
    const e = Math.min(ch.length, s + block);
    const n = e - s;
    if (n <= 0) continue;
    let bs = 0;
    for (let i = s; i < e; i++) {
      const x = ch[i] || 0;
      bs += x * x;
    }
    if (bs / n > gateSq) {
      sum += bs;
      count += n;
    }
  }
  return count > 0 ? Math.sqrt(sum / count) : rmsOf(ch);
}

/**
 * BS.1770 integrated loudness of `beat` measured only over 100 ms blocks where `key`
 * (the summed vocal) is active. Returns -70 when too little vocal-active audio exists.
 */
function lufsOverActiveRegions(beat: PcmStereo, key: PcmStereo): number {
  const sr = beat.sampleRate;
  const n = Math.min(beat.left.length, beat.right.length, key.left.length, key.right.length);
  const block = Math.max(64, Math.floor(sr * 0.1));
  const nB = Math.ceil(n / block);
  const blockMs = new Float64Array(nB);
  let sumAct = 0;
  let cntAct = 0;
  const absGate = Math.pow(10, -50 / 10);
  for (let b = 0; b < nB; b++) {
    const s = b * block;
    const e = Math.min(n, s + block);
    let acc = 0;
    for (let i = s; i < e; i++) {
      const m = 0.5 * ((key.left[i] || 0) + (key.right[i] || 0));
      acc += m * m;
    }
    const ms = acc / Math.max(1, e - s);
    blockMs[b] = ms;
    if (ms > absGate) {
      sumAct += ms;
      cntAct++;
    }
  }
  if (cntAct === 0) return -70;
  const relGate = Math.max(absGate, (sumAct / cntAct) * Math.pow(10, -20 / 10));
  let total = 0;
  for (let b = 0; b < nB; b++) {
    if (blockMs[b] > relGate) total += Math.min(n, (b + 1) * block) - b * block;
  }
  if (total < sr * 0.8) return -70;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  let w = 0;
  for (let b = 0; b < nB; b++) {
    if (!(blockMs[b] > relGate)) continue;
    const s = b * block;
    const e = Math.min(n, s + block);
    for (let i = s; i < e; i++) {
      left[w] = beat.left[i] || 0;
      right[w] = beat.right[i] || 0;
      w++;
    }
  }
  return measureIntegratedLufs({ left, right, sampleRate: sr });
}

/**
 * Role-specific EQ — lead present/forward; doubles body; harmonies softer top;
 * backgrounds darker/wider; adlibs bright and short-feel.
 */
function applyRoleEq(pcm: PcmStereo, role: VocalRole): void {
  switch (role) {
    case "lead":
      applyEqStereo(pcm, [
        { type: "highpass", freq: 80, q: 0.7 },
        { type: "peak", freq: 220, gainDb: -1.2, q: 0.9 },
        { type: "peak", freq: 3200, gainDb: toneV2Enabled() ? 1.2 : 2.2, q: 1.0 },
        { type: "highshelf", freq: 10000, gainDb: 1.2, q: 0.7 },
      ]);
      break;
    case "double":
      applyEqStereo(pcm, [
        { type: "highpass", freq: 100, q: 0.7 },
        { type: "peak", freq: 280, gainDb: -0.8, q: 0.9 },
        { type: "peak", freq: 2500, gainDb: 0.8, q: 1.0 },
        { type: "highshelf", freq: 9000, gainDb: -0.5, q: 0.7 },
      ]);
      break;
    case "harmony_high":
      applyEqStereo(pcm, [
        { type: "highpass", freq: 135, q: 0.7 },
        { type: "peak", freq: 400, gainDb: -1.5, q: 0.8 },
        { type: "peak", freq: 4500, gainDb: 0.5, q: 1.1 },
        { type: "highshelf", freq: 9000, gainDb: -0.4, q: 0.7 },
      ]);
      break;
    case "harmony_mid":
    case "harmony_low":
      applyEqStereo(pcm, [
        { type: "highpass", freq: 125, q: 0.7 },
        { type: "peak", freq: 350, gainDb: -1.2, q: 0.85 },
        { type: "peak", freq: 2800, gainDb: 0.2, q: 1.0 },
        { type: "highshelf", freq: 8000, gainDb: -1.5, q: 0.7 },
      ]);
      break;
    case "adlib":
      applyEqStereo(pcm, [
        { type: "highpass", freq: 110, q: 0.7 },
        { type: "peak", freq: 3800, gainDb: 1.8, q: 1.1 },
        { type: "highshelf", freq: 10000, gainDb: 1.0, q: 0.7 },
      ]);
      break;
    case "background":
      // Choir protect: HPF 150 Hz, cut presence band, soft/flat air (warm not fizzy)
      applyEqStereo(pcm, [
        { type: "highpass", freq: 150, q: 0.7 },
        { type: "peak", freq: 500, gainDb: -2.2, q: 0.8 },
        { type: "peak", freq: 2200, gainDb: -1.2, q: 1.0 },
        { type: "highshelf", freq: 7500, gainDb: -2.8, q: 0.7 },
      ]);
      break;
    case "intro":
    case "outro":
      applyEqStereo(pcm, [
        { type: "highpass", freq: 90, q: 0.7 },
        { type: "peak", freq: 3000, gainDb: 1.0, q: 1.0 },
        { type: "highshelf", freq: 9000, gainDb: 0.5, q: 0.7 },
      ]);
      break;
    case "unknown":
      // Unknown purpose: gentle cleanup only, no presence push.
      applyEqStereo(pcm, [
        { type: "highpass", freq: 90, q: 0.7 },
        { type: "peak", freq: 280, gainDb: -0.6, q: 0.9 },
        { type: "peak", freq: 3000, gainDb: 0.4, q: 1.0 },
        { type: "highshelf", freq: 9000, gainDb: -0.3, q: 0.7 },
      ]);
      break;
    default:
      applyEqStereo(pcm, [
        { type: "highpass", freq: 80, q: 0.7 },
        { type: "peak", freq: 3000, gainDb: 1.2, q: 1.0 },
      ]);
  }
}

/** The high-pass corner of applyRoleEq per role (kept when Console EQ replaces role EQ). */
function roleHighPassHz(role: VocalRole): number {
  switch (role) {
    case "lead":
      return 80;
    case "double":
      return 100;
    case "harmony_high":
      return 135;
    case "harmony_mid":
    case "harmony_low":
      return 125;
    case "adlib":
      return 110;
    case "background":
      return 150;
    case "intro":
    case "outro":
    case "unknown":
      return 90;
    default:
      return 80;
  }
}

/**
 * Role-specific dynamics — Choir & Harmony Protection Policy:
 * support/harmony bus uses 1.5–2:1 with slow attack (40–60 ms) so stacks
 * keep natural ebb/flow instead of pumping or sounding robotic.
 */
function applyRoleDynamics(pcm: PcmStereo, role: VocalRole): void {
  switch (role) {
    case "lead":
      compressStereo(pcm, {
        thresholdDb: -16,
        ratio: 3.2,
        attackMs: 10,
        releaseMs: 90,
        makeupDb: 2.8,
      });
      break;
    case "double":
      compressStereo(pcm, {
        thresholdDb: -18,
        ratio: 2.2,
        attackMs: 28,
        releaseMs: 120,
        makeupDb: 1.2,
      });
      break;
    case "harmony_high":
    case "harmony_mid":
    case "harmony_low":
      compressStereo(pcm, {
        thresholdDb: -20,
        ratio: 1.8,
        attackMs: 48,
        releaseMs: 160,
        makeupDb: 0.7,
      });
      break;
    case "adlib":
      compressStereo(pcm, {
        thresholdDb: -18,
        ratio: 2.4,
        attackMs: 12,
        releaseMs: 90,
        makeupDb: 1.5,
      });
      break;
    case "background":
      // Ultra-gentle glue (1.35:1, 60 ms+) — natural swells breathe, no pump
      compressStereo(pcm, {
        thresholdDb: -24,
        ratio: 1.35,
        attackMs: 60,
        releaseMs: 220,
        makeupDb: 0.25,
      });
      break;
    case "unknown":
      // Unknown purpose: gentle glue only.
      compressStereo(pcm, {
        thresholdDb: -20,
        ratio: 1.6,
        attackMs: 35,
        releaseMs: 160,
        makeupDb: 0.6,
      });
      break;
    default:
      compressStereo(pcm, {
        thresholdDb: -18,
        ratio: 2.2,
        attackMs: 20,
        releaseMs: 110,
        makeupDb: 1.2,
      });
  }
}

function mixOnto(
  master: PcmStereo,
  layer: PcmStereo,
  startSample: number,
  gain: number
): void {
  const n = layer.left.length;
  for (let i = 0; i < n; i++) {
    const j = startSample + i;
    if (j < 0 || j >= master.left.length) continue;
    master.left[j] = (master.left[j] || 0) + (layer.left[i] || 0) * gain;
    master.right[j] = (master.right[j] || 0) + (layer.right[i] || 0) * gain;
  }
}

/**
 * Envelope-follow duck: reduce beat only where vocal energy is present.
 * Depth ~3–4 dB (amount 0.68), attack/release ~300 ms — not a rectangular gate.
 */
function duckBeatUnderVocalEnvelope(
  mix: PcmStereo,
  vocal: PcmStereo,
  startSample: number,
  depthLinear = 0.68,
  attackMs = 300,
  releaseMs = 350
): void {
  const sr = mix.sampleRate;
  const attack = Math.max(1, Math.floor((attackMs / 1000) * sr));
  const release = Math.max(1, Math.floor((releaseMs / 1000) * sr));
  const n = vocal.left.length;
  let noise = 0;
  const probe = Math.min(n, Math.floor(sr * 0.15));
  for (let i = 0; i < probe; i++) {
    const a = Math.abs(vocal.left[i] || 0);
    const b = Math.abs(vocal.right[i] || 0);
    noise += a + b;
  }
  noise = (noise / Math.max(1, probe * 2)) * 3 + 0.008;

  let env = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.max(Math.abs(vocal.left[i] || 0), Math.abs(vocal.right[i] || 0));
    const target = v > noise ? 1 : 0;
    const coeff = target > env ? 1 / attack : 1 / release;
    env += (target - env) * Math.min(1, coeff * 8);
    if (env < 0) env = 0;
    if (env > 1) env = 1;
    const g = 1 - env * (1 - depthLinear);
    const j = startSample + i;
    if (j < 0 || j >= mix.left.length) continue;
    mix.left[j] *= g;
    mix.right[j] *= g;
  }
}

/**
 * Role-aware level-match vs beat RMS.
 * Lead sits above the beat; support roles target lower ratios so they don't compete.
 */
function levelMatchToBeat(vocal: PcmStereo, beatRms: number, role: VocalRole): void {
  // Measure only the sung (above -45 dBFS) portions so long/sparse takes are not
  // under-measured and over-boosted. Caps / targets below are unchanged.
  const vRms = Math.max(
    activeRmsOf(vocal.left, vocal.sampleRate),
    activeRmsOf(vocal.right, vocal.sampleRate),
    1e-8
  );
  // Lead sits above the beat. Support — especially Stack choir — must stay a quiet bed.
  // Never pull background/harmony up toward lead energy (that made Console-good stacks
  // attack the lead after Produce).
  // AP_STACK_SPREAD: every role matches to the lead's ratio and the role fader alone sets
  // the hierarchy (no double attenuation of doubles/harmonies/backgrounds).
  const spread = stackSpreadEnabled();
  const leadRatio = leadTargetRatio();
  const targetRatio = spread
    ? leadRatio
    : role === "lead"
      ? leadRatio
      : role === "intro" || role === "outro"
        ? 1.2
        : role === "double" || role === "unknown"
          ? 0.72
          : role === "adlib"
            ? 0.65
            : role.startsWith("harmony")
              ? 0.32
              : role === "background"
                ? 0.18
                : 0.55;
  const floor = spread
    ? 0.045
    : role === "lead"
      ? 0.045
      : role === "background"
        ? 0.008
        : role.startsWith("harmony")
          ? 0.012
          : 0.02;
  const target = Math.max(beatRms * targetRatio, floor);
  let g = target / vRms;
  const maxG = spread
    ? role === "lead"
      ? 5.5
      : 3.0
    : role === "lead"
      ? 5.5
      : role === "background"
        ? 1.15
        : role.startsWith("harmony")
          ? 1.35
          : role === "double" || role === "unknown"
            ? 2.0
            : 2.4;
  const minG = spread
    ? 0.25
    : role === "background" || role.startsWith("harmony")
      ? 0.25
      : 0.45;
  g = Math.min(maxG, Math.max(minG, g));
  applyGainStereo(vocal, g);
  const pk = Math.max(peakOf(vocal.left), peakOf(vocal.right), 1e-6);
  const peakCap = spread
    ? role === "lead"
      ? 0.92
      : 0.85
    : role === "lead"
      ? 0.92
      : role === "background"
        ? 0.42
        : role.startsWith("harmony")
          ? 0.55
          : 0.78;
  if (pk > peakCap) {
    // AP_LEAD_ARRANGEMENT: never scale a lead down by its single loudest sample (that is
    // what left long full-song leads far under target). Shape the transient with the
    // soft clipper instead; the float vocal/mix bus is trimmed later as a whole.
    if (role === "lead" && leadArrangementEnabled()) softClipStereo(vocal);
    else applyGainStereo(vocal, peakCap / pk);
  }
}

/**
 * Light noise floor control before any boost stack. Rumble-only HPF (55 Hz):
 * the role EQ applies the musical high-pass (80-150 Hz by role) later.
 * Round 2: this was 80 Hz one-pole stacked under the role biquad (plus
 * restoration 60 Hz / restored-path 70 Hz) — measured -4.7 dB at 100 Hz vs
 * -1.6 dB for the role filter alone, thinning baritone phone vocals.
 */
function lightCleanVocal(pcm: PcmStereo): void {
  highPassInPlace(pcm.left, pcm.sampleRate, 55);
  highPassInPlace(pcm.right, pcm.sampleRate, 55);
  gateInPlace(pcm.left, pcm.sampleRate, -42);
  gateInPlace(pcm.right, pcm.sampleRate, -42);
}

/** Ensure peak * fader stays under headroom before summing into the beat. */
function headroomForFader(pcm: PcmStereo, fader: number, maxIntoBus = 0.95): void {
  const pk = Math.max(peakOf(pcm.left), peakOf(pcm.right), 1e-6);
  const into = pk * fader;
  if (into > maxIntoBus) {
    applyGainStereo(pcm, maxIntoBus / into);
  }
}

function asNodeBuffer(data: unknown): Buffer | null {
  if (!data) return null;
  if (Buffer.isBuffer(data)) return data.length > 0 ? data : null;
  if (data instanceof Uint8Array) return data.length > 0 ? Buffer.from(data) : null;
  if (ArrayBuffer.isView(data as ArrayBufferView)) {
    const view = data as ArrayBufferView;
    if (view.byteLength <= 0) return null;
    return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
  }
  return null;
}

async function loadVocalBuffer(v: FastVocalLayer): Promise<{ raw: Buffer; hint: string }> {
  const fromBuf = asNodeBuffer(v.buffer);
  if (fromBuf) {
    const hint = String(v.pathHint || v.audio_path || "vocal.wav").split("#")[0];
    return { raw: fromBuf, hint };
  }
  const path = (v.audio_path || v.pathHint || "").split("#")[0];
  if (!path) throw new Error("Vocal layer missing buffer and audio_path");
  const raw = await downloadStorageOrUrl(path);
  return { raw, hint: path };
}

/** Let timers, heartbeats and DB writes run between heavy synchronous DSP steps. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function runFastArrangement(opts: {
  beatPath: string;
  vocals: FastVocalLayer[];
  onStage?: (stage: string) => Promise<void>;
  genre?: string | null;
  bpm?: number | null;
  productionDirection?: import("../direction/types").ProductionDirection | null;
  /** Project-level FX automation (metadata.fx_automation) */
  fxAutomation?: FxAutomationDoc | null;
  /** projects.metadata.keep_my_sound === true — Console FX only on every layer (AP_CONSOLE_REPLACES). */
  keepMySound?: boolean;
}): Promise<{
  /** @deprecated same as masterWav — kept for older callers */
  wav: Buffer;
  mixWav: Buffer;
  masterWav: Buffer;
  layerCount: number;
  durationMs: number;
  path: "fast-space" | "fast-stopgap";
  diagnostics: Record<string, unknown>;
  engineVersion: string;
  /** Record-only QC of the final master (null when QC could not run). */
  qc: ReturnType<typeof runQc> | null;
}> {
  const report = opts.onStage || (async () => undefined);

  await report("analyzing");

  const beatRaw = await downloadStorageOrUrl(opts.beatPath);
  const beatNorm = await normalizeToInternalPcm(beatRaw, opts.beatPath);
  let beat: PcmStereo = {
    left: new Float32Array(beatNorm.pcm.left),
    right: new Float32Array(beatNorm.pcm.right),
    sampleRate: beatNorm.pcm.sampleRate,
  };
  if (beat.left.length < beat.sampleRate * 2) {
    throw new Error("Beat is too short or failed to decode");
  }

  const beatRms = Math.max(rmsOf(beat.left), rmsOf(beat.right), 1e-6);
  // Beat key hint for pitch polish (round 2): key was guessed from the vocal
  // alone, which fails on sparse/one-note takes. The hint only rescues a
  // weak/chromatic vocal estimate (pitch/scale.ts) and never overrides a
  // Console Auto-Tune key. AP_BEAT_KEY=0 disables.
  let beatKeyHint: { root: number; scale: "major" | "minor"; confidence: "high" | "medium" | "low" | "none" } | null = null;
  let beatKeyDiag: Record<string, unknown> | null = null;
  if (process.env.AP_BEAT_KEY !== "0") {
    try {
      const est = estimateKeyFromBeat(beat);
      beatKeyDiag = { root: est.root, mode: est.mode, confidence: est.confidence, notes: est.notes };
      if (est.mode === "major" || est.mode === "minor") {
        beatKeyHint = { root: est.root, scale: est.mode, confidence: est.confidence };
      }
    } catch {
      beatKeyHint = null;
    }
  }
  const vibeDeltas = resolveVibeDeltas(opts.productionDirection || null);
  const beatPeak = Math.max(peakOf(beat.left), peakOf(beat.right));
  const sampleRate = beat.sampleRate;
  let totalSamples = beat.left.length;
  // Leave room for vocal-forward balance; beat still present but not masking lead.
  // Default 0.78; refined from measured loudness at mix time (AP_BEAT_LEVEL=0 keeps 0.78).
  let beatGain = 0.78;
  let duckDb = 5.0;
  let spaceCharacter: string | null = null;
  let spaceNotes: string[] = [];


  await report("processing_vocals");
  const layers: {
    pcm: PcmStereo;
    startMs: number;
    gain: number;
    type: string;
    role: VocalRole;
    pan: number;
    duckDb?: number;
    /** Original input index — layers are re-sorted to input order before mixing. */
    order: number;
    /** Bus send levels (send/return space mode); null = legacy per-layer space. */
    sends?: SpaceSends | null;
    /** Space decision kept for the emergency legacy fallback if the bus render fails. */
    spaceDecision?: VocalSpaceDecision | null;
    /** Lead ride range dB (null when the lead dynamics chain did not run). */
    rideRangeDb?: number | null;
    /** "Keep my sound" layer: no section automation in the arrangement pass. */
    keepMySound?: boolean;
  }[] = [];
  const skipReasons: string[] = [];
  const layerDiag: Record<string, unknown>[] = [];

  // Process lead layer(s) first so their pitch-polished PCM can serve as the timing
  // reference for doubles/harmonies. Input order is restored after processing.
  const processOrder = opts.vocals
    .map((v, idx) => ({ v, idx, isLead: layerRole(v) === "lead" }))
    .sort((a, b) => (a.isLead === b.isLead ? a.idx - b.idx : a.isLead ? -1 : 1));
  const leadRefs: { startMs: number; pcm: PcmStereo; guardPcm?: PcmStereo }[] = [];
  // Lead-to-grid timing (AP_LEAD_GRID=0 disables): beat grid estimated once,
  // lazily on the first lead layer. Confidence-gated inside alignLeadToGrid —
  // weak grid / inconsistent offsets are an exact no-op.
  let beatGrid: BeatGridEstimate | null = null;
  let beatGridTried = false;

  // AP_STACK_SPREAD: alternate L/R pans per role group + section (input order).
  const spreadOn = stackSpreadEnabled();
  const stackPans: (number | null)[] = spreadOn
    ? assignStackPans(
        opts.vocals.map((v) => ({
          role: layerRole(v),
          section: v.fullSong === true ? "full_song" : v.sectionLabel || null,
        }))
      )
    : opts.vocals.map(() => null);
  const consolePolicyDiag: Record<string, { role: string; skipped: string[] }> = {};

  const vocalTotal = opts.vocals.length;
  let vocalIndex = 0;
  for (const { v, idx: inputIdx } of processOrder) {
    vocalIndex += 1;
    // Per-layer progress + yield: vocal DSP below is synchronous, so without this the
    // job showed no change for minutes on big sessions and the UI declared "stalled at 80%".
    await report(`processing_vocals:${vocalIndex}/${vocalTotal}`);
    await yieldToEventLoop();
    const label = v.taskId || v.sectionLabel || v.pathHint || v.audio_path || "layer";
    try {
      const { raw, hint } = await loadVocalBuffer(v);
      const vocalNorm = await normalizeToInternalPcm(raw, hint);
      const pcm: PcmStereo = {
        left: new Float32Array(vocalNorm.pcm.left),
        right: new Float32Array(vocalNorm.pcm.right),
        sampleRate: vocalNorm.pcm.sampleRate,
      };

      // Canonical role from task type + title/section (uploaded tracks included)
      let role = layerRole(v);

      // Avoid double-cleaning when Console already has strong cleanup FX
      // (console-fx-offline will apply noiseReduce/gate/phraseCleanup later).
      const tf = (v.trackFx || {}) as Record<string, number>;
      const artistCleanup =
        (Number(tf.noiseReduce) || 0) > 0.2 ||
        (Number(tf.gate) || 0) > 0.2 ||
        (Number(tf.phraseCleanup) || 0) > 0.2 ||
        (Number(tf.deEss) || 0) > 0.25;
      // AP_CONSOLE_REPLACES: which Produce stages this layer's Console FX replace.
      const policy: ConsolePolicy = decideConsolePolicy(
        (v.trackFx || null) as Record<string, unknown> | null,
        { keepMySound: opts.keepMySound === true }
      );
      if (policy.skipped.length) {
        consolePolicyDiag[String(label)] = { role, skipped: policy.skipped.slice(0, 16) };
      }
      if (policy.keepMySound) {
        // Keep my sound: no restoration / gate — only a rumble high-pass.
        highPassInPlace(pcm.left, pcm.sampleRate, KEEP_MY_SOUND_HPF_HZ);
        highPassInPlace(pcm.right, pcm.sampleRate, KEEP_MY_SOUND_HPF_HZ);
      } else if (v.restored === true) {
        // Already restored (noise/level/gate) in the restoring phase — a second gate
        // would chop soft tails. Minimal rumble HPF only; role EQ adds its own HPF.
        highPassInPlace(pcm.left, pcm.sampleRate, 55);
        highPassInPlace(pcm.right, pcm.sampleRate, 55);
      } else if (!artistCleanup) {
        lightCleanVocal(pcm);
        // Choir / background: tighter gate so room noise isn't amplified into the master
        if (role === "background" || role.startsWith("harmony")) {
          gateInPlace(pcm.left, pcm.sampleRate, -38);
          gateInPlace(pcm.right, pcm.sampleRate, -38);
          // Rumble only — role EQ (150/125 Hz) is the musical stack HPF;
          // the old extra 160/120 Hz one-pole double-filtered the stack body.
          highPassInPlace(pcm.left, pcm.sampleRate, role === "background" ? 100 : 90);
          highPassInPlace(pcm.right, pcm.sampleRate, role === "background" ? 100 : 90);
        }
      } else {
        // Minimal rumble only — full cleanup owned by console FX path
        highPassInPlace(pcm.left, pcm.sampleRate, 55);
        highPassInPlace(pcm.right, pcm.sampleRate, 55);
      }
      const rmsAfterClean = Math.max(rmsOf(pcm.left), rmsOf(pcm.right));

      // Identical-audio guard: a harmony/background layer that IS the lead
      // take (duplicated audio at the same placement) is treated as a double
      // instead of being buried at stack level. User-set roles are only logged.
      let identicalNote: string | null = null;
      if (role === "background" || role.startsWith("harmony")) {
        const layerStartMs = Math.max(0, Number(v.startMs) || 0);
        const ref = leadRefs.find((r) => Math.abs(r.startMs - layerStartMs) <= 100);
        if (ref) {
          try {
            // guardPcm is the lead before lead-to-grid moved it: a duplicated
            // lead take is identical to that, not to the corrected lead.
            const g = envelopeIdenticalToLead(pcm, ref.guardPcm ?? ref.pcm, layerStartMs - ref.startMs);
            if (g.identical) {
              identicalNote =
                `identical_to_lead corr=${g.correlation.toFixed(4)} rms_ratio=${g.rmsRatio.toFixed(3)}` +
                (v.roleLocked === true ? " role_locked_kept" : ` ${role}->double`);
              if (v.roleLocked !== true) role = "double";
            }
          } catch {
            /* guard optional */
          }
        }
      }
      const type = role; // keep string field for diagnostics / arrangement

      // Pitch polish / soft auto-tune — lead must not stay raw.
      // Choir/harmony stay uncorrected (organic stack). Doubles/adlibs get light tighten.
      let pitchNotes: string[] = [];
      const atRequested = Number(((v as { trackFx?: Record<string, number> }).trackFx || {}).autoTuneEnabled) > 0;
      if (
        !policy.skipPitch &&
        (atRequested ||
          role === "lead" ||
          role === "double" ||
          role === "adlib" ||
          role === "intro" ||
          role === "outro")
      ) {
        try {
          const fxAt = (v as { trackFx?: Record<string, number> }).trackFx || {};
          // Same mapping Console playback uses (lib/ap-engine/pitch/autotune-params.ts)
          const atOpts = autoTunePolishOptions(fxAt, role);
          // Support layers align to a processed lead that starts at (about) the same
          // song position. Without a matching lead, behaviour is unchanged.
          const layerStart = Math.max(0, Number(v.startMs) || 0);
          const leadRef =
            role !== "lead"
              ? leadRefs.find((r) => Math.abs(r.startMs - layerStart) <= 100)?.pcm ?? null
              : null;
          const polished = polishVocalLayer({
            pcm,
            role,
            genre: opts.genre ?? null,
            leadReference: leadRef,
            ...atOpts,
            // User Auto-Tune key/scale wins; otherwise the beat hint may
            // rescue a weak vocal-only key estimate.
            beatKey:
              atOpts.keyRoot !== null && atOpts.keyRoot >= 0 ? null : beatKeyHint,
          });
          if (polished.applied && polished.pcm) {
            pcm.left = polished.pcm.left;
            pcm.right = polished.pcm.right;
            const dn = polished.decision?.notes;
            pitchNotes = Array.isArray(dn) && dn.length
              ? dn.slice(0, 8)
              : [
                  "pitch_applied",
                  `notes_corrected:${polished.qc?.notesCorrected ?? 0}`,
                ];
          } else {
            pitchNotes = [
              "pitch_skipped",
              ...(polished.decision?.notes?.slice(0, 4) || []),
            ];
          }
        } catch (pe) {
          pitchNotes = ["pitch_failed"];
          console.warn(
            "[fast-produce] pitch polish failed",
            role,
            pe instanceof Error ? pe.message : pe
          );
        }
      } else {
        pitchNotes = [
          policy.skipPitch
            ? "pitch_skipped:keep_my_sound"
            : role === "unknown"
              ? "pitch_bypass_unknown_purpose"
              : "pitch_bypass_stack",
        ];
      }
      // Lead-to-grid timing: correct a consistent late/early offset vs the
      // beat's eighth-note grid, then nudge outlier phrases (capped,
      // confidence-gated, laid-back feel preserved — see timing/lead-grid).
      // Runs before the lead reference is stored, so doubles keep aligning
      // to the corrected lead exactly as before. Lead only; "Keep my sound"
      // layers are never moved.
      let leadGridReport: LeadGridReport | null = null;
      let leadGuardPcm: PcmStereo | null = null;
      if (role === "lead" && !policy.keepMySound && leadGridEnabled()) {
        try {
          if (!beatGridTried) {
            beatGridTried = true;
            beatGrid = estimateBeatGrid(beat, opts.bpm ?? null);
          }
          if (beatGrid) {
            const aligned = alignLeadToGrid({
              lead: pcm,
              grid: beatGrid,
              startMs: Math.max(0, Number(v.startMs) || 0),
              genre: opts.genre ?? null,
            });
            leadGridReport = aligned.report;
            if (aligned.report.applied) {
              // alignLeadToGrid never mutates its input, so the old channel
              // arrays are the pre-grid lead (identical-audio guard reference).
              leadGuardPcm = { left: pcm.left, right: pcm.right, sampleRate: pcm.sampleRate };
              pcm.left = aligned.pcm.left;
              pcm.right = aligned.pcm.right;
            }
          }
        } catch (ge) {
          leadGridReport = null;
          console.warn(
            "[fast-produce] lead-to-grid failed",
            ge instanceof Error ? ge.message : ge
          );
        }
      }

      // Keep the processed (pitch-polished) lead as the timing reference for support layers.
      if (role === "lead") {
        try {
          leadRefs.push({
            startMs: Math.max(0, Number(v.startMs) || 0),
            pcm: cloneStereo(pcm),
            guardPcm: leadGuardPcm ?? undefined,
          });
        } catch {
          /* reference optional */
        }
      }

      // Role-specific tone + dynamics (not one chain for all vocals)
      // AP_CONSOLE_REPLACES: Console EQ replaces the role EQ (its high-pass is kept);
      // "Keep my sound" skips it entirely.
      if (policy.keepMySound) {
        /* keep my sound: no role EQ */
      } else if (policy.skipRoleEq) {
        applyEqStereo(pcm, [{ type: "highpass", freq: roleHighPassHz(role), q: 0.7 }]);
      } else {
        applyRoleEq(pcm, role);
      }
      // Lead-like layers: short-term ride -> serial (fast + slow) comp -> parallel crush.
      // Skipped (old single compressor kept) when the artist set Console compression.
      const leadLike = role === "lead" || role === "intro" || role === "outro";
      const userComp = (Number(tf.compress) || 0) > 0.05;
      let dynNote: string | null = null;
      let rideRangeDb: number | null = null;
      if (policy.skipDynamics) {
        // Console compressor (or Keep my sound) replaces BOTH Produce dynamics stages.
        dynNote = policy.keepMySound ? "dynamics_skipped:keep_my_sound" : "dynamics_skipped:console_compress";
      } else if (leadLike && !userComp && leadDynamicsEnabled()) {
        try {
          const dyn = processLeadDynamics(pcm, { parallel: !policy.skipParallel });
          pcm.left = dyn.pcm.left;
          pcm.right = dyn.pcm.right;
          rideRangeDb = dyn.report.rideRangeDb;
          dynNote = dyn.report.notes.join(",");
        } catch {
          applyRoleDynamics(pcm, role);
          dynNote = "lead_dynamics_failed_fallback";
        }
      } else {
        applyRoleDynamics(pcm, role);
        if (leadLike && userComp) dynNote = "lead_dynamics_skipped:console_compress";
      }
      // Adaptive phone-vocal tone (AP_ADAPTIVE_TONE=0 restores legacy order):
      // measure boxy/harsh resonance on the take as processed so far, correct
      // within ±2.5 dB, bound the vibe presence/air boost inside the genre
      // budget (reserving headroom for section ride + master), and run the
      // de-esser AFTER those boosts so sibilance is not re-lifted. Console EQ
      // replacing role EQ (or Keep my sound) also replaces this stage.
      const adaptiveOn = adaptiveToneEnabled() && !policy.keepMySound && !policy.skipRoleEq;
      let toneNotes: string[] = [];
      let adaptivePresenceDeltaDb = 0;
      if (adaptiveOn) {
        try {
          const tone = applyAdaptiveTone(pcm, { role, genre: opts.genre ?? null });
          toneNotes = tone.notes;
          adaptivePresenceDeltaDb = tone.presenceDeltaDb;
        } catch {
          toneNotes = ["adaptive_tone_failed"];
        }
      }
      // De-esser by default on sibilance-prone roles (moderate, ~4-4.5 dB max on lead).
      // Skipped when the artist already set Console de-ess on this track.
      let deessNote: string | null = null;
      const runDeess = (amount: number, tag: string) => {
        if (
          policy.skipDeess ||
          !(
            role === "lead" ||
            role === "double" ||
            role === "adlib" ||
            role === "intro" ||
            role === "outro"
          ) ||
          (Number(tf.deEss) || 0) > 0.05
        ) {
          return;
        }
        try {
          const de = smartDeess({ pcm, role, amount });
          if (de.qc.applied) {
            pcm.left = de.pcm.left;
            pcm.right = de.pcm.right;
            const note = `${tag}:max_duck=${de.qc.maxDuck.toFixed(2)}`;
            deessNote = deessNote ? `${deessNote},${note}` : note;
          } else if (!deessNote) {
            deessNote = `deess_skipped:${de.qc.skippedReason || "not_needed"}`;
          }
        } catch {
          if (!deessNote) deessNote = "deess_failed";
        }
      };
      const applyVibeTone = () => {
        // Vibe chip → lead tone (presence / air / mud). Skipped when Console EQ replaces it.
        // AP_TONE_V2: presence factor ×0.25 (was ×0.45).
        if (role !== "lead" || !vibeDeltas || policy.skipVibeEq) return;
        let presenceDb = vibeDeltas.leadPresenceBoostDb * (toneV2Enabled() ? 0.25 : 0.45);
        let airDb = vibeDeltas.leadAirShelfDb * 0.5;
        if (adaptiveOn) {
          // Stack guard: role EQ already spent ~+1.2 dB presence / +1.2 dB air
          // on the lead; reserve ~0.8 / ~1.1 dB for chorus ride + master.
          const preset = genreTonePreset(opts.genre ?? null, role);
          const rolePresenceDb = toneV2Enabled() ? 1.2 : 2.2;
          presenceDb = boundedBoostDb({
            requestedDb: presenceDb,
            alreadyDb: rolePresenceDb + adaptivePresenceDeltaDb,
            reserveDb: 0.8,
            budgetDb: preset.presenceBudgetDb,
          });
          airDb = boundedBoostDb({
            requestedDb: airDb,
            alreadyDb: 1.2,
            reserveDb: 1.1,
            budgetDb: preset.airBudgetDb,
          });
          toneNotes = [
            ...toneNotes,
            `vibe_bounded:presence=+${presenceDb.toFixed(2)}db air=+${airDb.toFixed(2)}db budget=${preset.presenceBudgetDb.toFixed(1)}/${preset.airBudgetDb.toFixed(1)}db`,
          ];
        }
        applyEqStereo(pcm, [
          { type: "peak", freq: 280, gainDb: vibeDeltas.leadMudCutDb * 0.5, q: 0.85 },
          { type: "peak", freq: 3200, gainDb: presenceDb, q: 1.0 },
          { type: "highshelf", freq: 11000, gainDb: airDb, q: 0.7 },
        ]);
      };
      if (adaptiveOn) {
        applyVibeTone();
        runDeess(0.38, "deess_applied_after_boosts");
      } else {
        runDeess(0.38, "deess_applied");
        applyVibeTone();
      }
      if (!deessNote && role === "unknown") deessNote = "deess_off:unknown_purpose";

      levelMatchToBeat(pcm, beatRms, role);
      const fader = roleGainLinear(role);
      // AP_LEAD_ARRANGEMENT: leads are not pre-cut for bus headroom (float bus; trimmed whole).
      if (!(role === "lead" && leadArrangementEnabled())) {
        headroomForFader(pcm, fader, role === "lead" ? 0.95 : 0.88);
      }

      // Stereo image by role — lead center; supports use natural pan, not synthetic width
      // (M-S wideners on choir → hollow/phasey robot tone)
      // AP_STACK_SPREAD: alternating L/R pans for doubles/harmonies/adlibs, role-default
      // width for stacks (was 0.08) and a constant-power pan law.
      // AP_CONSOLE_REPLACES: Console pan/width (or Keep my sound) replaces Produce pan+width.
      const spreadPan = identicalNote && role === "double" ? null : stackPans[inputIdx];
      const pan = policy.skipPanWidth
        ? 0
        : spreadOn && typeof spreadPan === "number"
          ? spreadPan
          : DEFAULT_ROLE_PAN[role] ?? 0;
      const isStack =
        role === "background" || role.startsWith("harmony") || role === "double";
      const width = policy.skipPanWidth
        ? 0
        : isStack && !spreadOn
          ? 0.08
          : DEFAULT_ROLE_WIDTH[role] ?? 0.1;
      if (!policy.skipPanWidth) {
        try {
          applyWidth(pcm, width, pan, spreadOn);
        } catch {
          /* width optional */
        }
      }

      // —— AP SPACE: performance + role → character (present / intimate / wide) ——
      // Full-song takes: no label-driven section treatment (would apply "intro/verse
      // intimate" to the whole song); space comes from the audio itself.
      const labelForSection = v.fullSong === true ? null : v.sectionLabel || null;
      let spaceNotes: string[] = [];
      let spaceCharacter = "present";
      let duckDbLayer = 2.0;
      let layerSends: SpaceSends | null = null;
      let layerSpaceDecision: VocalSpaceDecision | null = null;
      if (policy.skipSpace) {
        // Keep my sound: no Produce space — only the tail pad so Console reverb/delay ring out.
        try {
          padVocalTail(pcm);
        } catch {
          /* padding optional */
        }
        spaceNotes = ["space_skipped:keep_my_sound"];
        if (role === "unknown") duckDbLayer = 0;
        else if (role !== "lead") duckDbLayer = Math.min(duckDbLayer, 2.5);
      } else {
        try {
        // Analyze the performance on the un-padded take (silence would skew it)
        const perf = analyzePerformance(pcm);
        // Pad ~3 s of trailing silence so reverb/delay tails ring out instead of
        // being cut at the end of the take.
        try {
          padVocalTail(pcm);
        } catch {
          /* padding optional */
        }
        const space = decideVocalSpace({
          performance: perf,
          roleType: role,
          sectionLabel: labelForSection,
          genre: opts.genre ?? null,
          bpm: opts.bpm ?? null,
        });
        // Send/return mode: dry stays unfiltered, reverb/delay come from shared buses.
        // Any failure falls back to the legacy per-layer path below.
        let usedBus = false;
        if (spaceBusEnabled()) {
          try {
            const dryRes = applyVocalSpaceDry(pcm, space);
            pcm.left = dryRes.pcm.left;
            pcm.right = dryRes.pcm.right;
            layerSends = dryRes.sends;
            layerSpaceDecision = space;
            usedBus = true;
          } catch {
            layerSends = null;
            usedBus = false;
          }
        }
        if (!usedBus) {
          const applied = applyVocalSpace(pcm, space);
          pcm.left = applied.pcm.left;
          pcm.right = applied.pcm.right;
        }
        spaceNotes = space.notes;
        spaceCharacter = space.character;
        duckDbLayer = space.duckDb;
        // Support roles duck the beat less than lead (avoid pumping on stacks);
        // unknown purpose never ducks the beat.
        if (role === "unknown") duckDbLayer = 0;
        else if (role !== "lead") duckDbLayer = Math.min(duckDbLayer, 2.5);
      } catch {
        spaceNotes = ["space_skipped"];
      }
      }
      // AP_CONSOLE_REPLACES: Console reverb/plate/delay/slap replaces Produce bus sends.
      if (policy.zeroSends && layerSends) {
        layerSends = { ...layerSends, plate: 0, hall: 0, delay: 0 };
        spaceNotes = [...spaceNotes, "bus_sends_zeroed:console_space"];
      }

      // Console Track FX + automation — same artist intent as Export bounce
      applyConsoleFxWithAutomation(
        pcm,
        (v.trackFx || null) as ConsoleTrackFx | null,
        opts.fxAutomation || null,
        v.taskId || "",
        Math.max(0, Number(v.startMs) || 0)
      );

      // Vibe + section dynamic riding (verse intimate / chorus open)
      let sectionRideNotes: string[] = [];
      if (policy.skipSectionRide) {
        sectionRideNotes = ["section_ride_skipped:keep_my_sound"];
      } else {
        try {
          const ride = applyVibeSectionRide(pcm, {
            sectionLabel: labelForSection,
            role,
            vibe: vibeDeltas,
          });
          sectionRideNotes = ride.notes;
        } catch {
          sectionRideNotes = ["section_ride_skipped"];
        }
      }

      // Final de-ess check: Console eqHigh/air and the chorus section ride
      // boost presence/air after the main de-esser. A light second pass
      // (self-gating on low sibilance, band-only duck) catches re-lifted
      // sibilance without dulling a healthy take. User Console de-ess and
      // Keep-my-sound are respected inside runDeess/policy.
      if (adaptiveOn) runDeess(0.2, "deess_final_check");

      // 5 ms edge micro-fades: Produce summed layers with hard splices (click
      // when a take starts/ends mid-waveform); Console preview fades, final didn't.
      {
        const fade = Math.min(Math.floor(pcm.sampleRate * 0.005), Math.floor(pcm.left.length / 2));
        for (let i = 0; i < fade; i++) {
          const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
          pcm.left[i] = (pcm.left[i] || 0) * g;
          pcm.right[i] = (pcm.right[i] || 0) * g;
          const j = pcm.left.length - 1 - i;
          pcm.left[j] = (pcm.left[j] || 0) * g;
          pcm.right[j] = (pcm.right[j] || 0) * g;
        }
      }
      const startMs = Math.max(0, Number(v.startMs) || 0);
      const peakPreMix = Math.max(peakOf(pcm.left), peakOf(pcm.right));
      layers.push({
        pcm,
        startMs,
        gain: fader,
        type,
        role,
        pan,
        duckDb: duckDbLayer,
        order: inputIdx,
        sends: layerSends,
        spaceDecision: layerSpaceDecision,
        rideRangeDb,
        keepMySound: policy.keepMySound,
      });
      if (role === "lead" && duckDbLayer) duckDb = duckDbLayer;
      layerDiag.push({
        label,
        type,
        role,
        startMs,
        durationMs: vocalNorm.durationMs,
        bytes: raw.length,
        rmsAfterClean: Number(rmsAfterClean.toFixed(5)),
        peakPreMix: Number(peakPreMix.toFixed(4)),
        fader: Number(fader.toFixed(3)),
        pan,
        width,
        spaceCharacter,
        spaceNotes: spaceNotes.slice(0, 8),
        sectionRide: sectionRideNotes.slice(0, 6),
        pitch: pitchNotes,
        leadGrid: leadGridReport,
        deess: deessNote,
        tone: toneNotes.length ? toneNotes.slice(0, 8) : null,
        dynamics: dynNote,
        rideRangeDb,
        spaceMode: layerSends ? "bus" : "legacy",
        sends: layerSends
          ? {
              plate: Number(layerSends.plate.toFixed(3)),
              hall: Number(layerSends.hall.toFixed(3)),
              delay: Number(layerSends.delay.toFixed(3)),
            }
          : null,
        restored: v.restored === true,
        purposeKnown: role !== "unknown",
        identicalGuard: identicalNote,
        consolePolicy: policy.skipped.length ? policy.skipped.slice(0, 16) : null,
        intoBusPeak: Number((peakPreMix * fader).toFixed(4)),
      });
      console.info("[fast-produce] layer", JSON.stringify(layerDiag[layerDiag.length - 1]));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      skipReasons.push(`${label}: ${msg}`);
      console.warn("[fast-produce] skip layer", label, msg);
    }
  }

  if (!layers.length) {
    throw new Error(
      `Could not decode any vocal takes${skipReasons.length ? ` (${skipReasons.join("; ")})` : ""}`
    );
  }
  // Restore original input order (leads were processed first for timing reference).
  layers.sort((a, b) => a.order - b.order);

  for (const L of layers) {
    const end = Math.floor((L.startMs / 1000) * sampleRate) + L.pcm.left.length;
    if (end > totalSamples) totalSamples = end;
  }
  // Vocals running past the beat used to sing over silence. Loop-extend the
  // beat's strongest groove section instead: whole bars with a short
  // crossfade when tempo is known, a safe high-energy loop otherwise.
  // AP_BEAT_LOOP=0 restores the old silence pad.
  let beatLoopDiag: Record<string, unknown> | null = null;
  if (totalSamples > beat.left.length) {
    if (process.env.AP_BEAT_LOOP === "0") {
      const nl = new Float32Array(totalSamples);
      const nr = new Float32Array(totalSamples);
      nl.set(beat.left);
      nr.set(beat.right);
      beat.left = nl;
      beat.right = nr;
      beatLoopDiag = { looped: false, reason: "disabled" };
    } else {
      try {
        const extended = loopExtendBeatPcm(beat, totalSamples, { bpm: opts.bpm ?? null });
        beat.left = extended.pcm.left;
        beat.right = extended.pcm.right;
        beatLoopDiag = {
          looped: extended.looped,
          bar_aligned: extended.barAligned,
          loop_start_ms: Math.round((extended.loopStartSample / sampleRate) * 1000),
          loop_length_ms: Math.round((extended.loopLengthSamples / sampleRate) * 1000),
          crossfade_ms: Math.round((extended.crossfadeSamples / sampleRate) * 1000),
          repeats: extended.repeats,
          extended_ms: Math.round(((totalSamples - beatNorm.pcm.left.length) / sampleRate) * 1000),
        };
        console.info("[fast-produce] beat loop-extend", JSON.stringify(beatLoopDiag));
      } catch (loopErr) {
        // Never fail produce over the loop: fall back to silence padding.
        console.warn("[fast-produce] beat loop failed; silence pad", loopErr);
        const nl = new Float32Array(totalSamples);
        const nr = new Float32Array(totalSamples);
        nl.set(beat.left.subarray(0, Math.min(beat.left.length, totalSamples)));
        nr.set(beat.right.subarray(0, Math.min(beat.right.length, totalSamples)));
        beat.left = nl;
        beat.right = nr;
        beatLoopDiag = { looped: false, reason: "error" };
      }
    }
  }

  // --- Phase 1: Vocal Arrangement Mind (section map + automation) ---
  const leadLayer = layers.find((L) => L.role === "lead") || layers[0]!;
  let arrangement: ArrangementPlan | null = null;
  try {
    // AP_LEAD_ARRANGEMENT: section map from ALL lead placements summed on the song
    // timeline (sections are applied in song time). Legacy: the first lead layer's raw PCM,
    // un-positioned, so later leads were automated against a shifted/short map.
    let arrangementVocal: PcmStereo = leadLayer.pcm;
    if (leadArrangementEnabled()) {
      const leadsForMap = layers.filter((L) => L.role === "lead");
      if (leadsForMap.length) {
        const ref: PcmStereo = {
          left: new Float32Array(totalSamples),
          right: new Float32Array(totalSamples),
          sampleRate,
        };
        for (const L of leadsForMap) {
          const start = Math.min(totalSamples - 1, Math.floor((L.startMs / 1000) * sampleRate));
          const len = Math.min(L.pcm.left.length, totalSamples - start);
          for (let i = 0; i < len; i++) {
            ref.left[start + i]! += L.pcm.left[i] || 0;
            ref.right[start + i]! += L.pcm.right[i] || 0;
          }
        }
        arrangementVocal = ref;
      }
    }
    arrangement = buildArrangementPlan({
      beat,
      vocal: arrangementVocal,
      bpm: opts.bpm ?? null,
      durationMs: Math.round((totalSamples / sampleRate) * 1000),
    });
    for (const L of layers) {
      // "Keep my sound" layers keep the artist's own dynamics (no section automation).
      if (L.keepMySound === true) continue;
      // Automation depth by role — lead rides sections fully; supports less
      const roleScale =
        L.role === "lead"
          ? 1
          : L.role === "double"
            ? 0.55
            : L.role.startsWith("harmony")
              ? 0.42
              : L.role === "adlib"
                ? 0.38
                : L.role === "background"
                  ? 0.32
                  : L.role === "unknown"
                    ? 0.35
                    : 0.5;
      // Scale section automation depth by vibe (raw = gentler rides, polished = bolder)
      const vibeRideScale =
        vibeDeltas.vibeKey === "raw_soulful"
          ? 0.55
          : vibeDeltas.vibeKey === "intimate_warm"
            ? 0.75
            : vibeDeltas.vibeKey === "ethereal_dreamy"
              ? 1.15
              : vibeDeltas.vibeKey === "polished_pop" || vibeDeltas.vibeKey === "punchy_forward"
                ? 1.1
                : 1.0;
      applySectionAutomation(L.pcm, arrangement, {
        roleScale: roleScale * vibeRideScale,
        layerStartMs: L.startMs,
        bpm: opts.bpm ?? null,
      });
    }
    console.info(
      "[fast-produce] arrangement",
      JSON.stringify({
        method: arrangement.method,
        sections: arrangement.sections.map((s) => ({
          type: s.type,
          startMs: s.startMs,
          endMs: s.endMs,
          energy: s.energy,
        })),
      })
    );
  } catch (arrErr) {
    console.warn(
      "[fast-produce] arrangement skip",
      arrErr instanceof Error ? arrErr.message : arrErr
    );
    arrangement = null;
  }

  await report("arranging"); // structure applied
  await report("mixing");

  // --- Vocal bus: dry layers summed once, then shared space returns (plate/hall/delay) ---
  const vocalBus: PcmStereo = {
    left: new Float32Array(totalSamples),
    right: new Float32Array(totalSamples),
    sampleRate,
  };
  const sumLayersIntoVocalBus = (): void => {
    vocalBus.left.fill(0);
    vocalBus.right.fill(0);
    for (const L of layers) {
      const start = Math.min(totalSamples - 1, Math.floor((L.startMs / 1000) * sampleRate));
      const len = Math.min(L.pcm.left.length, totalSamples - start);
      const g = L.gain;
      for (let i = 0; i < len; i++) {
        vocalBus.left[start + i]! += (L.pcm.left[i] || 0) * g;
        vocalBus.right[start + i]! += (L.pcm.right[i] || 0) * g;
      }
    }
  };
  sumLayersIntoVocalBus();

  let spaceMode: "bus" | "legacy" = layers.some((L) => L.sends) ? "bus" : "legacy";
  let sectionSpaceDiag: ReturnType<typeof applySectionSpaceEnvelope> = null;
  const sendsByRole: Record<string, { plate: number; hall: number; delay: number; layers: number }> = {};
  let spaceBus: ReturnType<typeof addSpaceBusReturns> | null = null;
  if (spaceMode === "bus") {
    try {
      const plateSend = new Float32Array(totalSamples);
      const hallSend = new Float32Array(totalSamples);
      const delaySend = new Float32Array(totalSamples);
      let anyPlate = false;
      let anyHall = false;
      let anyDelay = false;
      let leadSends: SpaceSends | null = null;
      let firstSends: SpaceSends | null = null;
      for (const L of layers) {
        const s = L.sends;
        if (!s) continue;
        if (!firstSends) firstSends = s;
        if (!leadSends && L.role === "lead") leadSends = s;
        const agg = sendsByRole[L.role] || { plate: 0, hall: 0, delay: 0, layers: 0 };
        agg.plate = Math.max(agg.plate, Number(s.plate.toFixed(3)));
        agg.hall = Math.max(agg.hall, Number(s.hall.toFixed(3)));
        agg.delay = Math.max(agg.delay, Number(s.delay.toFixed(3)));
        agg.layers += 1;
        sendsByRole[L.role] = agg;
        const gp = L.gain * s.plate;
        const gh = L.gain * s.hall;
        const gd = L.gain * s.delay;
        if (gp <= 0 && gh <= 0 && gd <= 0) continue;
        if (gp > 0) anyPlate = true;
        if (gh > 0) anyHall = true;
        if (gd > 0) anyDelay = true;
        const start = Math.min(totalSamples - 1, Math.floor((L.startMs / 1000) * sampleRate));
        const len = Math.min(L.pcm.left.length, totalSamples - start);
        for (let i = 0; i < len; i++) {
          const m = 0.5 * ((L.pcm.left[i] || 0) + (L.pcm.right[i] || 0));
          const j = start + i;
          plateSend[j] += m * gp;
          hallSend[j] += m * gh;
          delaySend[j] += m * gd;
        }
      }
      // Section space envelope: choruses open, verses stay intimate —
      // including full-song takes whose per-layer space is static.
      if (arrangement && process.env.AP_SECTION_SPACE !== "0") {
        try {
          sectionSpaceDiag = applySectionSpaceEnvelope(
            {
              plate: anyPlate ? plateSend : null,
              hall: anyHall ? hallSend : null,
              delay: anyDelay ? delaySend : null,
            },
            arrangement.sections,
            arrangement.treatments,
            sampleRate
          );
        } catch {
          sectionSpaceDiag = null;
        }
      }
      const delaySrc = leadSends || firstSends;
      spaceBus = addSpaceBusReturns(
        vocalBus,
        {
          plate: anyPlate ? plateSend : null,
          hall: anyHall ? hallSend : null,
          delay: anyDelay ? delaySend : null,
        },
        { bpm: opts.bpm ?? null, delayMs: delaySrc ? delaySrc.delayMs : 60000 / 96 / 2 }
      );
      if (spaceBus.errors.length) {
        console.warn("[fast-produce] space bus partial", JSON.stringify(spaceBus.errors));
      }
    } catch (busErr) {
      console.warn(
        "[fast-produce] space bus failed — legacy per-layer fallback",
        busErr instanceof Error ? busErr.message : busErr
      );
      spaceMode = "legacy";
      spaceBus = null;
      try {
        // Re-apply the legacy reverb/delay path on bus layers (ER, throws and automation
        // gain were already applied on the dry, so they are zeroed here).
        for (const L of layers) {
          const d = L.spaceDecision;
          if (!L.sends || !d) continue;
          const legacy = applyVocalSpace(L.pcm, {
            ...d,
            automationGainDb: 0,
            plan: { ...d.plan, earlyWet: 0, throwWet: 0 },
          });
          L.pcm = legacy.pcm;
        }
        sumLayersIntoVocalBus();
      } catch {
        /* keep dry vocal bus */
      }
    }
  }

  // --- Beat level from measured loudness: lead/vocal ~+1..+3 LU above the beat ---
  let beatLevelNote = "fixed_0.78";
  /** AP_LEAD_ARRANGEMENT: vocal-bus lift (dB) added by the balance stage. */
  let vocalBusLiftDb = 0;
  if (beatLevelEnabled()) {
    try {
      const vocalLufs = measureIntegratedLufs(vocalBus);
      const beatActiveLufs = lufsOverActiveRegions(beat, vocalBus);
      if (
        Number.isFinite(vocalLufs) &&
        Number.isFinite(beatActiveLufs) &&
        vocalLufs > -60 &&
        beatActiveLufs > -60
      ) {
        const base = 0.78;
        const diff0 = vocalLufs - (beatActiveLufs + 20 * Math.log10(base));
        // AP_MIX_BALANCE_V2: vocal +1.5..+3 LU over the beat, beat gain 0.70-0.90
        // (legacy: 1..3 LU, 0.55-0.95).
        // AP_LEAD_ARRANGEMENT: beat may drop to 0.55; any remaining shortfall lifts the
        // vocal bus (max +6 dB) so the balance lands inside +1.5..+3 LU. Peaks are handled
        // by the mix-bus trim + master soft clipper/limiter, not by pre-gain cuts.
        const leadArr = leadArrangementEnabled();
        const bal = beatGainForBalance(
          diff0,
          base,
          mixBalanceV2Enabled(),
          leadArr ? LEAD_ARRANGEMENT_BEAT_FLOOR : undefined
        );
        beatGain = bal.gain;
        beatLevelNote = `lufs:vocal=${vocalLufs.toFixed(1)},beat_active=${beatActiveLufs.toFixed(1)},diff_at_0.78=${diff0.toFixed(1)}`;
        if (leadArr && mixBalanceV2Enabled()) {
          const liftDb = vocalLiftForBalance(diff0, beatGain, bal.desiredLu, base);
          if (liftDb > 0) {
            const gLift = dbToGain(liftDb);
            for (let i = 0; i < totalSamples; i++) {
              vocalBus.left[i] = (vocalBus.left[i] || 0) * gLift;
              vocalBus.right[i] = (vocalBus.right[i] || 0) * gLift;
            }
            vocalBusLiftDb = liftDb;
            beatLevelNote += `,vocal_lift_db=${liftDb.toFixed(2)}`;
          }
        }
      } else {
        beatGain = 0.78;
        beatLevelNote = "fixed_0.78:unmeasurable";
      }
    } catch {
      beatGain = 0.78;
      beatLevelNote = "fixed_0.78:measure_failed";
    }
  }

  // --- Sum beat + vocals with envelope ducking ---
  const mix: PcmStereo = {
    left: new Float32Array(totalSamples),
    right: new Float32Array(totalSamples),
    sampleRate,
  };
  const bg = beatGain;
  for (let i = 0; i < totalSamples; i++) {
    mix.left[i] = (beat.left[i] || 0) * bg;
    mix.right[i] = (beat.right[i] || 0) * bg;
  }

  // Vocal envelope for ducking (sum of all vocal abs)
  const vocalEnv = new Float32Array(totalSamples);
  for (const L of layers) {
    const start = Math.min(totalSamples - 1, Math.floor((L.startMs / 1000) * sampleRate));
    const len = Math.min(L.pcm.left.length, totalSamples - start);
    // Lead drives ducking; choir/background barely so the mix doesn't pump ("ducky")
    const weight =
      L.role === "lead" ? 0.55 :
      L.role === "double" ? 0.2 :
      L.role === "adlib" ? 0.15 :
      L.role === "background" ? 0.06 :
      L.role === "unknown" ? 0 :
      L.role.startsWith("harmony") ? 0.1 : 0.2;
    for (let i = 0; i < len; i++) {
      const a = Math.abs(L.pcm.left[i] || 0) + Math.abs(L.pcm.right[i] || 0);
      vocalEnv[start + i] = Math.max(vocalEnv[start + i] || 0, a * weight);
    }
  }
  // Smooth envelope
  const envSmooth = Math.exp(-1 / (0.02 * sampleRate));
  let e = 0;
  for (let i = 0; i < totalSamples; i++) {
    e = e * envSmooth + (vocalEnv[i] || 0) * (1 - envSmooth);
    vocalEnv[i] = e;
  }
  // Vocal-keyed dynamic EQ carve on the beat: ~2.8 kHz up to -3 dB (-4 dB in choruses)
  // + ~320 Hz up to -1.5 dB, keyed by the lead envelope (10 ms / 150 ms).
  // Falls back to the previous static 1–5 kHz band dip on error or when disabled.
  let carveMode = "static";
  let carveMaxDb = 0;
  let carveLowMidMaxDb = 0;
  let carveMidMaxDb = 0;
  let carved = false;
  if (dynamicCarveEnabled()) {
    try {
      const leadKey = new Float32Array(totalSamples);
      let anyLead = false;
      for (const L of layers) {
        if (!(L.role === "lead" || L.role === "intro" || L.role === "outro")) continue;
        anyLead = true;
        const start = Math.min(totalSamples - 1, Math.floor((L.startMs / 1000) * sampleRate));
        const len = Math.min(L.pcm.left.length, totalSamples - start);
        const g = L.gain;
        for (let i = 0; i < len; i++) {
          leadKey[start + i]! +=
            0.5 * (Math.abs(L.pcm.left[i] || 0) + Math.abs(L.pcm.right[i] || 0)) * g;
        }
      }
      const chorusRanges = arrangement
        ? arrangement.sections
            .filter((s) => s.type === "chorus")
            .map((s) => ({
              start: (s.startMs / 1000) * sampleRate,
              end: (s.endMs / 1000) * sampleRate,
            }))
        : [];
      // AP_MIX_BALANCE_V2: shallower presence dip (2 dB, 2.5 dB in choruses; was 3 / 4).
      const carve = applyDynamicVocalCarve(mix, anyLead ? leadKey : vocalEnv, {
        chorusRanges,
        ...(mixBalanceV2Enabled() ? { presenceMaxDb: 2, chorusPresenceMaxDb: 2.5 } : {}),
      });
      carveMode = carve.applied
        ? "dynamic"
        : `dynamic_skipped:${carve.skippedReason || "no_dip"}`;
      carveMaxDb = carve.maxPresenceDipDb;
      carveLowMidMaxDb = carve.maxLowMidDipDb;
      carveMidMaxDb = carve.maxMidDipDb;
      carved = true;
    } catch (carveErr) {
      console.warn(
        "[fast-produce] dynamic carve failed — static dip fallback",
        carveErr instanceof Error ? carveErr.message : carveErr
      );
      carved = false;
    }
  }
  if (!carved) {
    // Band-limited, vocal-keyed dip on the beat (1–5 kHz, max 3 dB).
    applyVocalBandDip(mix, vocalEnv, Math.min(3, duckDb * 0.5));
    carveMode = "static";
    carveMaxDb = Math.min(3, duckDb * 0.5);
  }

  // QC-act: keep the carved beat bus so a balance/clipping fix can re-sum without
  // re-processing any layer (AP_QC_ACT=0 skips the copy and the whole step).
  let beatBusForQc: PcmStereo | null = null;
  if (qcActEnabled()) {
    try {
      beatBusForQc = cloneStereo(mix);
    } catch {
      beatBusForQc = null;
    }
  }

  // Add the vocal bus (dry layers + shared space returns) once
  for (let i = 0; i < totalSamples; i++) {
    mix.left[i]! += vocalBus.left[i] || 0;
    mix.right[i]! += vocalBus.right[i] || 0;
  }
  let preMixClipRatio = 0;
  if (beatBusForQc) {
    try {
      preMixClipRatio = leadArrangementEnabled() ? floatBusClipRatio(mix) : clipRatio(mix);
    } catch {
      preMixClipRatio = 0;
    }
  }

  // Trailing dead-air trim (round 2): each vocal carries a 3 s tail pad, so
  // when the last take ends near the beat end the master ended with seconds
  // of near-silence (dead loop gap on socials). Trim to the last 50 ms block
  // above -58 dBFS plus a 1 s ring-out, only when that saves over a second.
  // Conservative threshold keeps quiet musical outros intact.
  let trailingTrimMs = 0;
  try {
    // Shared with Console export (master-bus.ts) so both end the song the
    // same way; QC buses are sliced to the same keep length here.
    const trimmed = trimTrailingDeadAir(mix);
    if (trimmed.trimmedMs > 0) {
      trailingTrimMs = trimmed.trimmedMs;
      mix.left = trimmed.pcm.left;
      mix.right = trimmed.pcm.right;
      const keep = trimmed.pcm.left.length;
      vocalBus.left = vocalBus.left.slice(0, keep);
      vocalBus.right = vocalBus.right.slice(0, keep);
      if (beatBusForQc) {
        beatBusForQc.left = beatBusForQc.left.slice(0, keep);
        beatBusForQc.right = beatBusForQc.right.slice(0, keep);
      }
      totalSamples = keep;
    }
  } catch {
    trailingTrimMs = 0;
  }

  // --- MIX bus (pre-master): light glue only — preserve headroom; avoid pumping on vocal peaks ---
  const peakBeforeGlue = Math.max(peakOf(mix.left), peakOf(mix.right), 1e-9);
  // Milder than before: high-energy vocal peaks must not trigger aggressive bus pumping
  // AP_GLUE_V2: -10 dB threshold, 1.2-1.5:1, attack >= 30 ms (punch passes through).
  compressStereo(mix, mixGlueParams(vibeDeltas));
  const peakAfterGlue = Math.max(peakOf(mix.left), peakOf(mix.right), 1e-9);
  // AP_LOUDNESS_V2: static trim to -1.5 dBFS instead of the mix-bus limiter.
  const mixTrimDb = mixBusPeakSafety(mix);
  const mixPeak = Math.max(peakOf(mix.left), peakOf(mix.right), 1e-9);
  const mixRmsProxyDb = estimateLoudnessProxyDb(mix);
  let mixWav = encodeStereoWav(mix, 24);

  await report("mixing"); // bus glue done — keep UI moving past 80%
  await report("mastering");

  // --- MASTER: vocal-centric agent (diagnostics + adaptive EQ + glue + loudness + true-peak) ---
  // Specialist directives: protect lead 1–3 kHz presence, keep stacks wider/lower already
  // done in mix; master unifies beat+vocals without harsh limiting pump.
  const masterCtx = resolveMasterContext({
    genre: opts.genre ?? null,
    vocalSit: vibeDeltas.polishAxis < 0.4 ? "blend" : "forward",
    platform: "both",
    mood:
      vibeDeltas.vibeKey === "intimate_warm" || vibeDeltas.vibeKey === "raw_soulful"
        ? "spacious"
        : vibeDeltas.vibeKey === "ethereal_dreamy"
          ? "spacious"
          : vibeDeltas.vibeKey === "polished_pop" || vibeDeltas.vibeKey === "punchy_forward"
            ? "loud"
            : "balanced",
    targetLufsHint: undefined,
  });
  // Commercial genre loudness target (afro/pop/hip-hop ≈ -9, R&B/soul ≈ -10,
  // acoustic/ballad ≈ -11, default -9.5) + bounded vibe nudge (−1.5..+1 LU).
  // Previously this value was computed but never reached the master agent, which
  // used its own -11.5+style*2.8 formula capped at -9.5.
  masterCtx.targetLufs = resolveMasterTargetLufs({
    genre: opts.genre ?? null,
    nudgeDb: vibeDeltas.targetLufsNudge || 0,
  });
  const CEILING_DB = -1.0;
  const masterDecision: MasterDecision = {
    eq: [],
    compressor: null,
    limiterCeilingDb: CEILING_DB,
    targetLufs: masterCtx.targetLufs,
    makeupDb: 0,
    truePeakMarginDb: 0.35,
  };

  let master: PcmStereo;
  let proxyBeforeDb = estimateLoudnessProxyDb(mix);
  let proxyAfterDb = proxyBeforeDb;
  let loudness: {
    beforeDb: number;
    afterDb: number;
    targetDb: number;
    passes: number;
    totalGainDb: number;
  } = {
    beforeDb: proxyBeforeDb,
    afterDb: proxyBeforeDb,
    targetDb: masterCtx.targetLufs + 3.2,
    passes: 0,
    totalGainDb: 0,
  };
  let masterSummary: string | null = null;
  let masterSteps: string[] = [];
  let TARGET_LUFS = masterCtx.targetLufs;
  let loudnessReport: MasterLoudnessReport | null = null;

  try {
    const agent = runMasteringAgent(mix, masterDecision, {
      genre: opts.genre ?? null,
      vocalSit: "forward",
      platform: "both",
      bpm: opts.bpm ?? null,
      targetLufs: masterCtx.targetLufs,
    });
    master = agent.pcm;
    TARGET_LUFS = agent.context.targetLufs;
    loudnessReport = agent.loudness ?? null;
    proxyBeforeDb = agent.before.integratedDb;
    proxyAfterDb = agent.after.integratedDb;
    loudness = {
      beforeDb: agent.before.integratedDb,
      afterDb: agent.after.integratedDb,
      targetDb: TARGET_LUFS,
      passes: 1,
      totalGainDb: agent.after.integratedDb - agent.before.integratedDb,
    };
    masterSummary = agent.summary;
    masterSteps = agent.steps.slice(0, 12);
  } catch (masterErr) {
    console.warn(
      "[fast-produce] master agent failed — fallback chain",
      masterErr instanceof Error ? masterErr.message : masterErr
    );
    master = cloneStereo(mix);
    // Fallback: HPF rumble, protect presence, soft air, streaming loudness, -1 dBTP
    highPassInPlace(master.left, master.sampleRate, 28);
    highPassInPlace(master.right, master.sampleRate, 28);
    applyEqStereo(master, [
      { type: "peak", freq: 180, gainDb: -1.0, q: 0.85 },
      { type: "peak", freq: 2800, gainDb: 1.2, q: 1.0 },
      { type: "peak", freq: 3800, gainDb: -0.8, q: 1.2 },
      { type: "highshelf", freq: 11000, gainDb: 0.8, q: 0.7 },
    ]);
    const fallbackLoudness = normalizeToStreamingTarget(master, TARGET_LUFS, CEILING_DB, 0.35);
    loudnessReport = fallbackLoudness.report ?? null;
    loudness = fallbackLoudness;
    truePeakLimit(master, CEILING_DB, 0.35);
    proxyBeforeDb = loudness.beforeDb;
    proxyAfterDb = loudness.afterDb;
    masterSteps = ["fallback_eq_loudness"];
  }

  // Strict true-peak ceiling (−1.0 dBTP) for AAC/MP3 inter-sample safety.
  // AP_LOUDNESS_V2: one final pass only (legacy also ran a -1.2 dBTP pass when hot).
  finalTruePeakSafety(master, CEILING_DB);
  let masterPeak = Math.max(peakOf(master.left), peakOf(master.right), 1e-9);
  let masterTruePeakDbApprox = 20 * Math.log10(
    Math.max(peakOf(master.left), peakOf(master.right), 1e-12)
  );

  // Clamp any numerical overshoot before encode
  clampUnit(master);

  // --- QC that acts (AP_QC_ACT): one bounded bus-gain fix, then re-sum + re-master ONCE ---
  // Reuses the processed vocal bus and carved beat bus; never re-processes layers.
  // Any failure keeps the first master unchanged.
  let qcBefore: QcActState | null = null;
  let qcAfter: QcActState | null = null;
  let qcActionDecision: QcActDecision | null = null;
  let qcActApplied = false;
  let qcActError: string | null = null;
  if (beatBusForQc) {
    try {
      const vocalLufsQc = measureIntegratedLufs(vocalBus);
      const beatActiveLufsQc = lufsOverActiveRegions(beatBusForQc, vocalBus);
      qcBefore = measureQcState({
        vocalLufs: vocalLufsQc,
        beatActiveLufs: beatActiveLufsQc,
        preMixClipRatio,
        master,
      });
      qcActionDecision = decideQcAction(qcBefore);
      qcAfter = qcBefore;
      if (qcActionDecision.action !== "none" && qcActionDecision.gainDb !== 0) {
        const gLin = dbToGain(qcActionDecision.gainDb);
        const gb = qcActionDecision.action === "beat_gain" ? gLin : 1;
        const gv = qcActionDecision.action === "vocal_gain" ? gLin : 1;
        const mix2: PcmStereo = {
          left: new Float32Array(totalSamples),
          right: new Float32Array(totalSamples),
          sampleRate,
        };
        for (let i = 0; i < totalSamples; i++) {
          mix2.left[i] = (beatBusForQc.left[i] || 0) * gb + (vocalBus.left[i] || 0) * gv;
          mix2.right[i] = (beatBusForQc.right[i] || 0) * gb + (vocalBus.right[i] || 0) * gv;
        }
        const preClip2 = leadArrangementEnabled() ? floatBusClipRatio(mix2) : clipRatio(mix2);
        // Same bus glue + safety (trim or limit) as the first pass
        compressStereo(mix2, mixGlueParams(vibeDeltas));
        mixBusPeakSafety(mix2);
        const agent2 = runMasteringAgent(mix2, masterDecision, {
          genre: opts.genre ?? null,
          vocalSit: "forward",
          platform: "both",
          bpm: opts.bpm ?? null,
          targetLufs: masterCtx.targetLufs,
        });
        const master2 = agent2.pcm;
        finalTruePeakSafety(master2, CEILING_DB);
        clampUnit(master2);
        const after = measureQcState({
          vocalLufs: vocalLufsQc,
          beatActiveLufs: beatActiveLufsQc,
          vocalGainDb: qcActionDecision.action === "vocal_gain" ? qcActionDecision.gainDb : 0,
          beatGainDb: qcActionDecision.action === "beat_gain" ? qcActionDecision.gainDb : 0,
          preMixClipRatio: preClip2,
          master: master2,
        });
        const master2Peak = Math.max(peakOf(master2.left), peakOf(master2.right), 1e-9);
        if (
          Number.isFinite(after.loudnessLufs) &&
          after.loudnessLufs > -60 &&
          master2Peak > 0.001 &&
          master2.left.length === master.left.length &&
          // Round 2: accept only a measurably better master (balance/clip/
          // true-peak/loudness score), not merely a finite one.
          isQcImprovement(qcBefore, after, masterCtx.targetLufs)
        ) {
          master = master2;
          mixWav = encodeStereoWav(mix2, 24);
          loudnessReport = agent2.loudness ?? loudnessReport;
          masterSummary = agent2.summary;
          masterSteps = [...agent2.steps.slice(0, 11), "qc_act_remaster"];
          proxyAfterDb = agent2.after.integratedDb;
          loudness = {
            ...loudness,
            afterDb: agent2.after.integratedDb,
            totalGainDb: agent2.after.integratedDb - agent2.before.integratedDb,
          };
          masterPeak = master2Peak;
          masterTruePeakDbApprox = 20 * Math.log10(master2Peak);
          if (qcActionDecision.action === "beat_gain") beatGain = beatGain * gb;
          qcAfter = after;
          qcActApplied = true;
        }
      }
    } catch (qcActErr) {
      qcActError = qcActErr instanceof Error ? qcActErr.message : String(qcActErr);
      console.warn("[fast-produce] qc act skipped", qcActError);
    }
  }

  // 24-bit master (was 16-bit dithered). lib/audio/wav.ts, browsers and ffmpeg decode it;
  // the MP3 copy is still made from this WAV at 320 kbps.
  const masterWav = encodeStereoWav(master, 24);
  const durationMs = Math.round((mix.left.length / mix.sampleRate) * 1000);
  const finalMasterLufs = measureIntegratedLufs(master);
  const finalMasterTruePeakDb = truePeakDbtp(master);
  const masterLoudnessFlat: Record<string, number | boolean> = loudnessReport
    ? {
        ...masterLoudnessDiagnostics(loudnessReport),
        master_lufs_integrated: Math.round(finalMasterLufs * 100) / 100,
        master_true_peak_db: Math.round(finalMasterTruePeakDb * 100) / 100,
      }
    : {
        master_lufs_integrated: Math.round(finalMasterLufs * 100) / 100,
        master_true_peak_db: Math.round(finalMasterTruePeakDb * 100) / 100,
        master_target_lufs: Math.round(TARGET_LUFS * 100) / 100,
      };
  console.info("[fast-produce] master loudness", JSON.stringify(masterLoudnessFlat));

  // Record-only QC on the final master (no auto-remix). Never fails the render.
  let qc: ReturnType<typeof runQc> | null = null;
  try {
    qc = runQc(master, mix);
  } catch (qcErr) {
    console.warn("[fast-produce] qc skipped", qcErr instanceof Error ? qcErr.message : qcErr);
    qc = null;
  }

  let quality: QualitySummary | null = null;
  if (beatBusForQc) {
    try {
      quality = buildQualitySummary({
        state: qcAfter,
        decision: qcActionDecision,
        applied: qcActApplied,
        loudnessLufs: finalMasterLufs,
        truePeakDb: finalMasterTruePeakDb,
        warnings: qc?.warnings ?? [],
      });
    } catch {
      quality = null;
    }
  }

  const diagnostics: Record<string, unknown> = {
    path: "fast-space",
    ...(beatBusForQc
      ? {
          qc_before: qcBefore,
          qc_after: qcAfter,
          qc_action: qcActionDecision
            ? { ...qcActionDecision, applied: qcActApplied, error: qcActError }
            : { action: "none", gainDb: 0, reasons: [], applied: false, error: qcActError },
          quality,
        }
      : {}),
    ...masterLoudnessFlat,
    master_wav_bit_depth: 24,
    master_sample_rate: master.sampleRate,
    engineVersion: FAST_ENGINE_VERSION,
    layerCount: layers.length,
    durationMs,
    beatGain,
    beat_gain: Math.round(beatGain * 1000) / 1000,
    beat_level: beatLevelNote,
    console_policy: consolePolicyDiag,
    keep_my_sound_project: opts.keepMySound === true,
    mix_master_flags: {
      mix_balance_v2: mixBalanceV2Enabled(),
      stack_spread: spreadOn,
      tone_v2: toneV2Enabled(),
      glue_v2: glueV2Enabled(),
      loudness_v2: loudnessV2Enabled(),
      console_replaces: process.env.AP_CONSOLE_REPLACES !== "0",
      lead_arrangement: leadArrangementEnabled(),
    },
    vocal_bus_lift_db: Math.round(vocalBusLiftDb * 100) / 100,
    mix_bus_trim_db: Number.isFinite(mixTrimDb) ? Math.round(mixTrimDb * 100) / 100 : "limiter",
    space_mode: spaceMode,
    space_sends_by_role: sendsByRole,
    space_bus: spaceBus,
    ride_range_db: layers
      .filter((L) => typeof L.rideRangeDb === "number")
      .map((L) => ({ role: L.role, startMs: L.startMs, rangeDb: L.rideRangeDb })),
    carve_mode: carveMode,
    carve_max_depth_db: Math.round(carveMaxDb * 100) / 100,
    carve_low_mid_max_depth_db: Math.round(carveLowMidMaxDb * 100) / 100,
    carve_mid_max_depth_db: Math.round(carveMidMaxDb * 100) / 100,
    beat_key: beatKeyDiag,
    beat_loop: beatLoopDiag,
    section_space: sectionSpaceDiag,
    trailing_trim_ms: trailingTrimMs,
    duckDb,
    spaceCharacter,
    spaceNotes,
    masterAgent: masterSummary
      ? { summary: masterSummary, steps: masterSteps }
      : { summary: null, steps: masterSteps },
    loudness: {
      targetLufs: TARGET_LUFS,
      ceilingDbTp: CEILING_DB,
      proxyBeforeDb: Math.round(proxyBeforeDb * 10) / 10,
      proxyAfterDb: Math.round(proxyAfterDb * 10) / 10,
      totalGainDb: Math.round(loudness.totalGainDb * 100) / 100,
      passes: loudness.passes,
      beforeDb: Math.round(loudness.beforeDb * 10) / 10,
      afterDb: Math.round(loudness.afterDb * 10) / 10,
      targetDb: loudness.targetDb,
    },
    mix: {
      peak: Math.round(mixPeak * 1000) / 1000,
      peakDb: Math.round(20 * Math.log10(mixPeak + 1e-12) * 10) / 10,
      rmsProxyDb: Math.round(mixRmsProxyDb * 10) / 10,
      peakBeforeGlue: Math.round(peakBeforeGlue * 1000) / 1000,
      peakAfterGlue: Math.round(peakAfterGlue * 1000) / 1000,
    },
    master: {
      peak: Math.round(masterPeak * 1000) / 1000,
      peakDb: Math.round(20 * Math.log10(masterPeak + 1e-12) * 10) / 10,
      rmsProxyDb: Math.round(proxyAfterDb * 10) / 10,
      truePeakDbApprox: Math.round(masterTruePeakDbApprox * 10) / 10,
      ceilingDb: CEILING_DB,
    },
    layers: layers.map((L) => ({
      role: L.role,
      type: L.type,
      pan: L.pan,
      startMs: L.startMs,
      samples: L.pcm.left.length,
      duckDb: L.duckDb,
      gain: Number(L.gain.toFixed(3)),
    })),
    vocalStructure: arrangement
      ? {
          phraseCount: arrangement.phrases?.length ?? 0,
          sectionCount: arrangement.sections.length,
          overallConfidence: arrangement.confidence,
          method: arrangement.method,
          sections: arrangement.sections.map((s) => ({
            type: s.type,
            startMs: s.startMs,
            endMs: s.endMs,
            confidence: s.confidence,
          })),
        }
      : null,
    note: "Arrangement Mind: phrase+section map on continuous vocal; mix then master loudness.",
    qc,
  };
  console.info(
    "[fast-produce] done",
    JSON.stringify({
      engineVersion: FAST_ENGINE_VERSION,
      layerCount: layers.length,
      durationMs,
      loudness: diagnostics.loudness,
      mixPeakDb: (diagnostics.mix as { peakDb: number }).peakDb,
      masterPeakDb: (diagnostics.master as { peakDb: number }).peakDb,
    })
  );
  return {
    wav: masterWav,
    mixWav,
    masterWav,
    layerCount: layers.length,
    durationMs,
    path: "fast-space",
    diagnostics,
    engineVersion: FAST_ENGINE_VERSION,
    qc,
  };
}
