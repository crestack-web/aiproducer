/**
 * Gentle pitch correction (AP_GENTLE_PITCH=0 restores the legacy polishVocalLayer path).
 *
 * - Default strength <= 0.35 and max applied correction 40 cents (unless the artist
 *   turned the Console Auto-Tune panel on — their settings are respected).
 * - Skips takes that are already in tune (median |deviation| from the nearest
 *   scale/semitone < 18 cents) -> "pitch_skipped_stable".
 * - Preserves vibrato: a note oscillating 4–8 Hz with depth < 60 cents is not
 *   corrected when its offset is inside the vibrato swing.
 * - Preserves stereo: the correction runs on the mid channel, the side is kept.
 * - Applies the formant helper (pitch/formant.ts) only when the shift exceeds 30 cents.
 */
import type { PcmStereo } from "../types";
import type { VocalRole } from "../roles";
import { stereoToMono, cloneStereo } from "../dsp";
import { analyzePitch } from "./analysis";
import { decideNoteCorrections, decideVocalPolish } from "./decision";
import { applyPitchCorrection } from "./correction";
import { polishTiming } from "./timing";
import { applyFormantPreserve, selectFormantStrategy } from "./formant";
import { nearestScaleMidi, resolveKeyWithBeatHint, type BeatKeyHint } from "./scale";
import { hzToMidi } from "./detector";
import type {
  CorrectionProfile,
  DetectedNote,
  NotePitchDecision,
  PitchFrame,
  PitchQC,
  PolishResult,
  VocalPolishDecision,
} from "./types";

export const GENTLE_MAX_STRENGTH = 0.35;
export const GENTLE_MAX_CENTS = 40;
export const GENTLE_STABLE_MAD_CENTS = 18;
export const GENTLE_FORMANT_MIN_CENTS = 30;

export function gentlePitchEnabled(): boolean {
  return process.env.AP_GENTLE_PITCH !== "0";
}

export type GentlePolishOptions = {
  pcm: PcmStereo;
  role: VocalRole;
  genre?: string | null;
  leadReference?: PcmStereo | null;
  forceProfile?: CorrectionProfile;
  correctionStrengthBias?: number;
  timingTightnessBias?: number;
  forcePreserveVibrato?: boolean;
  keyRoot?: number | null;
  scale?: "major" | "minor" | "chromatic" | null;
  /** Beat-derived key hint; only rescues a weak/chromatic vocal estimate. */
  beatKey?: BeatKeyHint | null;
};

function median(vals: number[]): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

/** Median absolute deviation (cents) of confident voiced frames from the nearest scale note. */
export function scaleDeviationMadCents(
  frames: PitchFrame[],
  keyRoot: number | null,
  scale: "major" | "minor" | "chromatic"
): number | null {
  const devs: number[] = [];
  for (const f of frames) {
    if (!f.voiced || f.frequencyHz == null || !(f.frequencyHz > 0) || f.confidence < 0.5) continue;
    const midi = hzToMidi(f.frequencyHz);
    const target = nearestScaleMidi(midi, keyRoot, scale);
    devs.push(Math.abs((midi - target) * 100));
  }
  if (devs.length < 20) return null;
  return median(devs);
}

/** Vibrato check on a note's frames: 4–8 Hz oscillation with depth < 60 cents. */
export function noteVibrato(
  frames: PitchFrame[],
  note: DetectedNote
): { vibrato: boolean; depthCents: number; rateHz: number } {
  const cents: number[] = [];
  const times: number[] = [];
  for (const f of frames) {
    if (f.time < note.startTime || f.time > note.endTime) continue;
    if (!f.voiced || f.frequencyHz == null || !(f.frequencyHz > 0) || !(note.frequencyHz > 0)) continue;
    cents.push(1200 * Math.log2(f.frequencyHz / note.frequencyHz));
    times.push(f.time);
  }
  if (cents.length < 8) return { vibrato: false, depthCents: 0, rateHz: 0 };
  const mean = cents.reduce((a, b) => a + b, 0) / cents.length;
  let v = 0;
  let crossings = 0;
  for (let k = 0; k < cents.length; k++) {
    const d = cents[k] - mean;
    v += d * d;
    if (k > 0 && (cents[k - 1] - mean) * d < 0) crossings++;
  }
  const depthCents = Math.SQRT2 * Math.sqrt(v / cents.length);
  const dur = times[times.length - 1] - times[0];
  const rateHz = dur > 0.05 ? crossings / 2 / dur : 0;
  const vibrato = rateHz >= 4 && rateHz <= 8 && depthCents > 5 && depthCents < 60;
  return { vibrato, depthCents, rateHz };
}

export function polishVocalLayerGentle(opts: GentlePolishOptions): PolishResult {
  const src = cloneStereo(opts.pcm);
  const sr = src.sampleRate;
  // Mid channel carries the voice; the side is kept untouched so stereo survives.
  const mid = stereoToMono(src);
  const n = mid.length;
  const side = new Float32Array(n);
  for (let i = 0; i < n; i++) side[i] = 0.5 * ((src.left[i] || 0) - (src.right[i] || 0));

  let analysis = analyzePitch(mid, sr);
  const manualKey =
    typeof opts.keyRoot === "number" && opts.keyRoot >= 0 && opts.keyRoot <= 11
      ? Math.round(opts.keyRoot)
      : null;
  if (manualKey !== null || opts.scale) {
    const scale = opts.scale || (analysis.scale === "chromatic" ? "major" : analysis.scale);
    analysis = {
      ...analysis,
      keyMidiRoot:
        scale === "chromatic" ? (manualKey ?? analysis.keyMidiRoot ?? 0) : (manualKey ?? analysis.keyMidiRoot),
      scale,
    };
  } else if (opts.beatKey) {
    const resolved = resolveKeyWithBeatHint({
      vocalRoot: analysis.keyMidiRoot,
      vocalScale: analysis.scale,
      vocalConfidence: analysis.keyConfidence,
      beatKey: opts.beatKey,
    });
    if (resolved.source === "beat") {
      analysis = { ...analysis, keyMidiRoot: resolved.root, scale: resolved.scale };
    }
  }
  // Console Auto-Tune panel on (autoTunePolishOptions sets forceProfile only then): respect it.
  const userAt = opts.forceProfile !== undefined;

  let decision: VocalPolishDecision = decideVocalPolish({
    analysis,
    role: opts.role,
    genre: opts.genre,
    forceProfile: opts.forceProfile,
  });
  if (typeof opts.correctionStrengthBias === "number") {
    const bias = Math.max(0, Math.min(0.78, opts.correctionStrengthBias));
    decision = {
      ...decision,
      correctionStrength: Math.max(0, Math.min(0.78, (decision.correctionStrength || 0.4) * 0.35 + bias * 0.65)),
      timingTightness:
        typeof opts.timingTightnessBias === "number"
          ? Math.min(0.55, opts.timingTightnessBias)
          : decision.timingTightness,
      preserveVibrato: opts.forcePreserveVibrato !== false ? true : decision.preserveVibrato,
      maxCorrectionCents: Math.min(decision.maxCorrectionCents || 80, 35 + bias * 50),
      notes: [...decision.notes, `mind_strength:${bias.toFixed(2)}`],
    };
  }
  // Genre-aware gentle caps: flat 0.35/40c nullified trap/pop/afro/R&B profiles
  // (a note 30c flat got ~10c correction — still audibly flat, reads "not
  // produced"). Modern genres expect audible tuning; ballad/gospel stay gentle.
  const g = String(opts.genre ?? "").toLowerCase();
  const modernTuning = /trap|pop|afro|amapiano|hip|rap|drill|r&b|rnb|dancehall|reggaeton/.test(g);
  const gentleStrength = modernTuning ? 0.55 : 0.4;
  const gentleCents = modernTuning ? 70 : 50;
  const capCents = userAt ? decision.maxCorrectionCents : Math.min(decision.maxCorrectionCents, gentleCents);
  if (!userAt) {
    decision = {
      ...decision,
      correctionStrength: Math.min(gentleStrength, decision.correctionStrength),
      preserveVibrato: true,
      notes: [...decision.notes, "gentle_pitch"],
    };
  } else {
    decision = { ...decision, notes: [...decision.notes, "gentle_pitch:user_autotune"] };
  }

  const voiced = analysis.frames.filter((f) => f.voiced);
  const qcBase: PitchQC = {
    analyzedFrames: analysis.frames.length,
    voicedFrames: voiced.length,
    correctedFrames: 0,
    averageCorrectionCents: 0,
    maxCorrectionCents: 0,
    pitchStabilityBefore: analysis.meanStability,
    pitchStabilityAfter: analysis.meanStability,
    lowConfidenceRatio: voiced.length
      ? voiced.filter((f) => f.confidence < 0.4).length / voiced.length
      : 0,
    artifactRisk: 0,
    notesDetected: analysis.notes.length,
    notesCorrected: 0,
    skippedLowConfidence: !decision.enabled,
    usedFallback: false,
  };
  const skipAll = (reason: string[]): PolishResult => {
    // Double timing alignment runs even when pitch correction is skipped —
    // a flam against the lead is audible whether or not tuning was needed.
    const timing = polishTiming({
      layer: src,
      leadReference: opts.leadReference || null,
      role: opts.role,
      tightness: Math.max(decision.timingTightness, opts.role === "double" ? 0.65 : 0),
    });
    return {
      pcm: timing.pcm,
      analysis,
      decision: {
        ...decision,
        notes: [
          ...reason,
          ...decision.notes,
          ...(timing.shiftMs !== 0 ? [`timing_shift_ms:${timing.shiftMs.toFixed(1)}`] : []),
        ],
      },
      noteDecisions: decideNoteCorrections(analysis.notes, { ...decision, enabled: false }),
      qc: qcBase,
      applied: Math.abs(timing.shiftMs) > 0.5,
    };
  };

  // Already in tune -> leave the take alone.
  if (!userAt) {
    const mad = scaleDeviationMadCents(analysis.frames, analysis.keyMidiRoot, analysis.scale);
    if (mad !== null && mad < GENTLE_STABLE_MAD_CENTS) {
      return skipAll(["pitch_skipped_stable", `pitch_mad_cents:${mad.toFixed(1)}`]);
    }
  }
  if (!decision.enabled) return skipAll([]);

  const raw = decideNoteCorrections(analysis.notes, decision);
  let vibratoKept = 0;
  const noteDecisions: NotePitchDecision[] = raw.map((d, i) => {
    if (d.skip) return d;
    const note = analysis.notes[i];
    if (note) {
      const vib = noteVibrato(analysis.frames, note);
      if (vib.vibrato && Math.abs(d.correctionCents) <= vib.depthCents) {
        vibratoKept++;
        return { ...d, correctionCents: 0, skip: true, preserveVibrato: true, reason: "vibrato_preserve" };
      }
    }
    const c = Math.max(-capCents, Math.min(capCents, d.correctionCents));
    return { ...d, correctionCents: c, skip: d.skip || Math.abs(c) < 3 };
  });
  decision = { ...decision, maxCorrectionCents: capCents };

  const corr = applyPitchCorrection(mid, sr, analysis.frames, analysis.notes, noteDecisions);
  let outMid = corr.out;
  let usedFallback = false;
  if (corr.maxAbsCents > capCents * 1.5 + 1) {
    outMid = new Float32Array(mid);
    usedFallback = true;
  }
  let formantNote = "formant_not_needed";
  if (!usedFallback && corr.maxAbsCents > GENTLE_FORMANT_MIN_CENTS) {
    outMid = applyFormantPreserve(outMid, sr, selectFormantStrategy(corr.maxAbsCents));
    formantNote = "formant_helper_applied";
  }
  // Rebuild L/R from corrected mid + original side (stereo preserved).
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let pk = 0;
  for (let i = 0; i < n; i++) {
    const m = outMid[i] || 0;
    const s = side[i] || 0;
    left[i] = m + s;
    right[i] = m - s;
    pk = Math.max(pk, Math.abs(left[i]), Math.abs(right[i]));
  }
  if (pk > 0.98) {
    const g = 0.95 / pk;
    for (let i = 0; i < n; i++) {
      left[i] *= g;
      right[i] *= g;
    }
  }
  let stereo: PcmStereo = { left, right, sampleRate: sr };
  const timing = polishTiming({
    layer: stereo,
    leadReference: opts.leadReference || null,
    role: opts.role,
    tightness: decision.timingTightness,
  });
  stereo = timing.pcm;

  const stabilityAfter = analyzePitch(stereoToMono(stereo), sr).meanStability;
  const notesCorrected = noteDecisions.filter((d) => !d.skip).length;
  let artifactRisk = 0;
  if (corr.maxAbsCents > 90) artifactRisk += 0.3;
  if (stabilityAfter + 0.05 < analysis.meanStability) artifactRisk += 0.4;
  if (corr.correctedSamples > n * 0.85 && corr.maxAbsCents > 60) artifactRisk += 0.2;
  if (artifactRisk >= 0.7) {
    return {
      pcm: src,
      analysis,
      decision: { ...decision, notes: [...decision.notes, "artifact_fallback"] },
      noteDecisions,
      qc: { ...qcBase, artifactRisk, usedFallback: true },
      applied: false,
    };
  }
  return {
    pcm: stereo,
    analysis,
    decision: {
      ...decision,
      notes: [
        `notes_corrected:${notesCorrected}/${analysis.notes.length}`,
        ...decision.notes,
        vibratoKept ? `vibrato_preserved:${vibratoKept}` : null,
        formantNote,
        "stereo_mid_side",
        timing.shiftMs !== 0 ? `timing_shift_ms:${timing.shiftMs.toFixed(1)}` : null,
      ].filter(Boolean) as string[],
    },
    noteDecisions,
    qc: {
      ...qcBase,
      correctedFrames: corr.correctedSamples,
      averageCorrectionCents: corr.meanAbsCents,
      maxCorrectionCents: corr.maxAbsCents,
      pitchStabilityAfter: stabilityAfter,
      notesCorrected,
      usedFallback,
      artifactRisk,
    },
    applied: corr.correctedSamples > 0 || Math.abs(timing.shiftMs) > 0.5,
  };
}
