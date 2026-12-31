"use client";

/**
 * Studio (Console) — multitrack control environment (/app/console/[id]).
 *
 * Product split (same project data):
 *   Booth  = Create  → guided section recording at /app/studio/[id]
 *   Studio = Control → this timeline / FX / arrangement view
 *   Hub    = /app/studio (library & project entry)
 *
 * Shared source of truth: recording_tasks, takes, track_fx, console_clips, produce jobs.
 * Capture uses the same live pipeline as Booth (openRecordingStream + createVocalRecorder).
 */

import "./producer-panels.css";
import {
  GUIDE_DURATION_MS,
  guidanceTrackOnSelect,
  isClipDoubleTap,
  isClipTap,
  shouldShowTrackGuidance,
  type ClipTap,
} from "@/lib/console-guidance";
import { TrackVocalGuidancePanel } from "@/components/track-vocal-guidance";
import { ConsoleTakesPanel } from "@/components/console-takes-panel";
import {
  TAKE_PURPOSES,
  inferTakePurpose,
  type ConsoleTakeLike,
  type TakePurposeId,
} from "@/lib/console-takes";
import { relabelTake, type RelabelTaskType } from "@/components/console/relabel-take";
import { ApChat } from "@/components/ap-chat";
import {
  AI_GUIDANCE_PREF_KEY,
  parseAiGuidancePref,
} from "@/lib/vocals-guidance/track-guidance";
import { shouldIgnoreConsoleShortcut } from "@/lib/keyboard-shortcut-guard";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTheme } from "@/lib/theme";
import { STUDIO_LOGO_URL } from "@/lib/brand";
import { getConsoleTransport, getCaptureLatencyCompMs } from "@/lib/audio/console-transport";
import {
  buildLyricTimeline,
  currentLyricLine,
  makeCountInPlan,
  scheduleClipEdgeFades,
  scoreTakeAssessment,
} from "@/lib/audio/console-editing";
import { openRecordingStream, createVocalRecorder,
  formatMicOpenError,
} from "@/lib/audio/recording-engine";
import { MicInputPicker, SpeakerOutputPicker } from "@/components/mic-input-picker";
import {
  readPreferredMicId,
  readPreferredSpeakerId,
  writePreferredMicId,
  writePreferredSpeakerId,
  micSummaryLabel,
} from "@/lib/audio/device-prefs";
import {
  parseConsoleCommands,
  AP_SUGGESTIONS,
  type DawAction,
} from "@/lib/ap-engine/console-commands";
import {
  applyFxPreset,
  applyEffectPluginPreset,
  EFFECT_PLUGIN_PRESETS,
  FX_PRESETS,
} from "@/lib/ap-engine/fx-presets";
import {
  createLiveTrackFxGraph,
  trackFxToLiveParams,
  isTrackFxNeutral,
  LIVE_FX_CAPABILITY,
  type LiveFxHandles,
} from "@/lib/audio/live-track-fx";
import ApSessionsPanel from "@/components/ap-sessions-panel";
import EffectEditor from "@/components/fx/effect-editor";
import {
  parseFxAutomation,
  sampleTrackAutomation,
  applyLinearRamp,
  clearLane,
  upsertPoint,
  removePoint,
  updatePoint,
  AUTOMATION_PARAM_RANGE,
  barsToMs,
  type FxAutomationDoc,
  type AutomationParamKey,
  type AutomationPoint,
} from "@/lib/ap-engine/fx-automation";
import { forceDownloadFromApi } from "@/lib/download-audio";
import { bounceSessionToWavDetailed, downloadBlob, encodeWavStereo } from "@/lib/client/session-bounce";
import { masterSessionPcm } from "@/lib/client/session-master";
import { processPreviewBuffer } from "@/lib/audio/preview-clean";
import {
  createPreviewMasterBus,
  type PreviewMasterBus,
  type PreviewMasterMode,
} from "@/lib/audio/preview-master-bus";
import { ensureTunedBuffer, getTunedBuffer } from "@/lib/audio/live-autotune";
import { isAutoTuneOn } from "@/lib/ap-engine/pitch/autotune-params";
import { resolveVocalRole, type VocalRole } from "@/lib/ap-engine/roles";
import { DEFAULT_DETAIL_FX, resolveFx, type DetailFxParams } from "@/lib/audio/fx-resolve";
import { gateLinked } from "@/lib/audio/fx-offline-mirror";
import { ApPaywall } from "@/components/ap-paywall";
import { SESSION_PRICE_USD } from "@/lib/plans";
import { trackProductEvent } from "@/components/product-analytics";
import { produceReadinessFromTasks } from "@/lib/production/readiness";
import type { PlanTaskRow } from "@/lib/plan";
import { prepareTakesForProduce } from "@/lib/client/prepare-takes-for-produce";
import { ConsoleMixer, type MixerChannel } from "@/components/console-mixer";
import type { MixProposal } from "@/lib/audio/mix-session";

import {
  parseProductionDirection,
  mergeProductionDirection,
  type ProductionDirection,
} from "@/lib/ap-engine/direction";
import {
  decodeAudioUrl,
  deleteRegionFromBuffer,
  keepRegionFromBuffer,
  spliceReplacementIntoBuffer,
  encodeWavBlob,
  bufferDurationMs,
  isValidRegion,
  normalizeRegion,
  splitBufferAtMs,
  peaksFromBuffer,
  detectOnsetMs,
  snapToBeatMs,
  type TakeRegion,
} from "@/lib/client/take-edit";
import { audioBlobToWavDetailed } from "@/lib/client/export-wav";
import { createPcmCapture, takeClippedAudibly, type PcmCapture, type PcmTake } from "@/lib/audio/pcm-capture";
import {
  LEVEL_GREEN_ZONE_DBFS,
  levelZone,
  meterFraction,
  scoreCaptureBlob,
} from "@/lib/audio/capture-gate";
import { hasLocalClipIds, isLocalClipId, remapLocalClipPayload } from "@/lib/console/clip-ownership";

export type TrackFx = {
  gainDb: number;
  eqLowDb: number;
  eqMidDb: number;
  eqHighDb: number;
  compress: number; // 0–1
  reverb: number;
  delay: number;
  saturation: number;
  /** Distortion mode: 0 Soft, 1 Hard, 2 Fold, 3 Asym, 4 Sine, 5 Crush */
  satMode: number;
  satTilt: number;
  satBias: number;
  /** Wet mix 0–1 */
  satMix: number;
  /** Tone / cutoff feel 0–1 */
  satCutoff: number;
  /** Output level 0–1 */
  satOut: number;
  /** Stereo pan: -1 = full left, 0 = center, 1 = full right */
  pan: number;
  /** Stereo width 0–1 (0 = mono-ish, 1 = wide) */
  width: number;
  /** High-shelf air 0–1 */
  air: number;
  // —— Rotor Glow (modulation / rotary-style movement) ——
  rotorMix: number; // 0–1 wet
  rotorSpeed: number; // 0–1
  rotorDepth: number; // 0–1
  rotorWarmth: number; // 0–1
  /** 0 = slow, 1 = fast rotor */
  rotorFast: number;
  // —— Spring Shimmer (spring-style space) ——
  springMix: number; // 0–1
  springDelay: number; // 0–1 pre-delay feel
  springTension: number; // 0–1 brighter/tighter springs
  springDamp: number; // 0–1 high-frequency damp
  springMod: number; // 0–1 modulation on the spring
  // —— Pro dynamics / cleanup ——
  deEss: number; // 0–1
  gate: number; // 0–1 threshold intensity
  noiseReduce: number; // 0–1 spectral denoise strength
  voiceChanger: number; // 0–1 wet mix
  voicePitchSemis: number; // -12…12
  voiceCharacter: number; // 0 custom … 6 alien
  highPassHz: number; // 0 = off, else Hz
  lowPassHz: number; // 0 = off, else Hz
  limiter: number; // 0–1
  // —— Modulation / character ——
  chorus: number; // 0–1
  telephone: number; // 0–1 band-limit
  doubler: number; // 0–1 tight double feel
  slapDelay: number; // 0–1 short slap
  plateReverb: number; // 0–1 denser plate-style send
  /** Close gaps between phrases 0–1 (Produce + Export bounce) */
  phraseCleanup: number;
  /** AP Auto-Tune: 0 off, 1 on */
  autoTuneEnabled: number;
  /** Correction amount 0–1 (Natural default ~0.45) */
  autoTuneAmount: number;
  /** 0 natural, 1 modern, 2 hard tune */
  autoTuneMode: number;
  /** -1 = detect from instrumental, 0–11 = C…B */
  autoTuneKey: number;
  /** 0 major, 1 minor, 2 chromatic */
  autoTuneScale: number;  // —— Detailed effect-editor params (0 = use the simple amount mapping) ——
  compThreshDb: number;
  compRatio: number;
  compKneeDb: number;
  compAttackMs: number;
  compReleaseMs: number;
  compMakeupDb: number;
  revDecay: number;
  revDamping: number;
  revPreDelayMs: number;
  revLowCutHz: number;
  revHighCutHz: number;
  delayTimeMs: number;
  delayFeedback: number;
  eqLowFreq: number;
  eqMidFreq: number;
  eqMidQ: number;
  eqHighFreq: number;
} & DetailFxParams;

export const DEFAULT_TRACK_FX: TrackFx = {
  ...DEFAULT_DETAIL_FX,
  gainDb: 0,
  eqLowDb: 0,
  eqMidDb: 0,
  eqHighDb: 0,
  compress: 0,
  reverb: 0,
  delay: 0,
  saturation: 0,
  satMode: 0,
  satTilt: 0,
  satBias: 0,
  satMix: 0,
  satCutoff: 0.5,
  satOut: 0.7,
  pan: 0,
  width: 0,
  air: 0,
  rotorMix: 0,
  rotorSpeed: 0.35,
  rotorDepth: 0.45,
  rotorWarmth: 0.4,
  rotorFast: 0,
  springMix: 0,
  springDelay: 0.25,
  springTension: 0.4,
  springDamp: 0.35,
  springMod: 0.2,
  deEss: 0,
  gate: 0,
  noiseReduce: 0,
  voiceChanger: 0,
  voicePitchSemis: 0,
  voiceCharacter: 0,
  highPassHz: 0,
  lowPassHz: 0,
  limiter: 0,
  chorus: 0,
  telephone: 0,
  doubler: 0,
  slapDelay: 0,
  plateReverb: 0,
  phraseCleanup: 0,
  autoTuneEnabled: 0,
  autoTuneAmount: 0.45,
  autoTuneMode: 0,
  autoTuneKey: -1,
  autoTuneScale: 1,
  compThreshDb: 0,
  compRatio: 0,
  compKneeDb: 0,
  compAttackMs: 0,
  compReleaseMs: 0,
  compMakeupDb: 0,
  revDecay: 0,
  revDamping: 0,
  revPreDelayMs: 0,
  revLowCutHz: 0,
  revHighCutHz: 0,
  delayTimeMs: 0,
  delayFeedback: 0,
  eqLowFreq: 0,
  eqMidFreq: 0,
  eqMidQ: 0,
  eqHighFreq: 0,
};

/** Rebuild plugin rack chips from non-zero TrackFx values (after reload / presets). */
export function rackFromFx(fx: TrackFx): string[] {
  const out: string[] = [];
  const n = (v: number) => Math.abs(Number(v) || 0);
  if ((Number(fx.autoTuneEnabled) || 0) > 0.5) out.push("autotune");
  if (n(fx.compress) > 0.02) out.push("compress");
  if (n(fx.deEss) > 0.02) out.push("deess");
  if (n(fx.gate) > 0.02) out.push("gate");
  if (n(fx.noiseReduce) > 0.02) out.push("denoise");
  if (n(fx.phraseCleanup) > 0.02) out.push("cleanup");
  if (n(fx.voiceChanger) > 0.02) out.push("voice");
  if (n(fx.limiter) > 0.02) out.push("limiter");
  if (n(fx.saturation) > 0.02) out.push("sat");
  if (n(fx.eqLowDb) > 0.05 || n(fx.eqMidDb) > 0.05 || n(fx.eqHighDb) > 0.05 || n(fx.air) > 0.02)
    out.push("eq");
  if ((Number(fx.highPassHz) || 0) > 25) out.push("hpf");
  if ((Number(fx.lowPassHz) || 0) > 500) out.push("lpf");
  if (n(fx.telephone) > 0.02) out.push("telephone");
  if (n(fx.reverb) > 0.02) out.push("reverb");
  if (n(fx.plateReverb) > 0.02) out.push("plate");
  if (n(fx.delay) > 0.02) out.push("delay");
  if (n(fx.slapDelay) > 0.02) out.push("slap");
  if (n(fx.chorus) > 0.02) out.push("chorus");
  if (n(fx.doubler) > 0.02) out.push("doubler");
  if (n(fx.rotorMix) > 0.02) out.push("rotor");
  if (n(fx.springMix) > 0.02) out.push("spring");
  return out;
}


/** One audio region on a track (split clips share the same track). */
export type ProducerClip = {
  id: string;
  startMs: number;
  endMs: number;
  audioUrl?: string | null;
  recordingId?: string | null;
  /** Non-destructive crop into source audio (Voice Memo–style) */
  offsetMs?: number;
};

/** Copied Console clip: the source take + its trim. Paste copies the take server-side. */
type ConsoleClipClipboard = {
  sourceTaskId: string;
  sourceRecordingId: string;
  sourceClipId: string;
  /** Trim start within the source take (clip.offsetMs). */
  offsetMs: number;
  /** Clip length (end - start). */
  durationMs: number;
  /** Source take's playable URL (instant preview while the paste uploads). */
  audioUrl: string | null;
  copiedAt: number;
};

/** Loose API JSON — use any for response bodies so optional fields typecheck. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ApiJson = any;

/** JSON body from POST /api/recording-tasks/:id/recordings (or signed upload). */
type RecordingUploadJson = {
  error?: string;
  message?: string;
  audio_url?: string;
  recording?: {
    id?: string;
    audio_url?: string;
    url?: string;
  } | null;
  upload?: {
    signedUrl?: string;
    headers?: Record<string, string>;
  };
  signedUrl?: string;
  upload_url?: string;
};


function audioUrlFromUploadJson(uj: RecordingUploadJson): string | null {
  const rec = uj.recording;
  if (rec && typeof rec.audio_url === "string" && rec.audio_url) return rec.audio_url;
  if (typeof uj.audio_url === "string" && uj.audio_url) return uj.audio_url;
  if (rec && typeof rec.url === "string" && rec.url) return rec.url;
  return null;
}

export type ProducerLayer = {
  id: string;
  label: string;
  role: string;
  sectionLabel?: string;
  startMs: number;
  endMs: number;
  audioUrl?: string | null;
  /** Saved take id from session-preview — used by Stack/choir */
  recordingId?: string | null;
  color?: string;
  trackFx?: TrackFx | null;
  /** When set, track shows multiple clips (DAW-style split) on the same lane */
  clips?: ProducerClip[];
  /** Non-destructive crop into source when no multi-clip list */
  mediaOffsetMs?: number;
  /** Local take still in browser memory — server upload did not complete */
  uploadFailed?: boolean;
  /** Section lyric / recording instruction supplied by the song plan. */
  lyric?: string | null;
  /** True section for purpose (metadata.section_label), not a title fallback. */
  purposeSection?: string | null;
  /** metadata.vocal_scope — "full_song" when one take covers the whole song. */
  vocalScope?: string | null;
  /** metadata.role_user_set — artist confirmed what this take is for. */
  purposeConfirmed?: boolean | null;
};

function clipsForLayer(l: ProducerLayer): ProducerClip[] {
  if (l.clips && l.clips.length > 0) return l.clips;
  // A newly added track is an empty lane, not an audio region. Rendering a
  // placeholder here made it look and behave like a take that did not exist.
  if (!l.audioUrl && !l.recordingId) return [];
  return [
    {
      id: l.recordingId || l.id,
      startMs: l.startMs,
      endMs: l.endMs,
      audioUrl: l.audioUrl,
      recordingId: l.recordingId,
      offsetMs: l.mediaOffsetMs || 0,
    },
  ];
}


/** DAW-style: place a new take at playhead on a track without wiping existing regions. */
function mergeTakeOntoLayer(
  layer: ProducerLayer,
  take: {
    id: string;
    startMs: number;
    endMs: number;
    audioUrl?: string | null;
    recordingId?: string | null;
    uploadFailed?: boolean;
  }
): ProducerLayer {
  const startMs = Math.max(0, Math.round(take.startMs));
  const endMs = Math.max(startMs + 50, Math.round(take.endMs));
  const newClip: ProducerClip = {
    id: take.id,
    startMs,
    endMs,
    audioUrl: take.audioUrl ?? null,
    recordingId: take.recordingId ?? null,
    offsetMs: 0,
  };
  const prior = (layer.clips && layer.clips.length > 0
    ? layer.clips
    : layer.audioUrl || layer.recordingId
      ? [
          {
            id: layer.recordingId || layer.id,
            startMs: layer.startMs,
            endMs: layer.endMs,
            audioUrl: layer.audioUrl,
            recordingId: layer.recordingId,
            offsetMs: layer.mediaOffsetMs || 0,
          },
        ]
      : []
  ).filter((c) => c.audioUrl || c.recordingId);

  if (prior.length === 0) {
    // First audio on this lane — single region at playhead (not forced to 0)
    return {
      ...layer,
      audioUrl: take.audioUrl ?? layer.audioUrl,
      recordingId: take.recordingId ?? layer.recordingId,
      startMs,
      endMs,
      clips: undefined,
      mediaOffsetMs: 0,
      uploadFailed: take.uploadFailed ?? false,
    };
  }

  const nextClips = [...prior, newClip].sort((a, b) => a.startMs - b.startMs);
  return {
    ...layer,
    clips: nextClips,
    startMs: nextClips[0].startMs,
    endMs: nextClips[nextClips.length - 1].endMs,
    // Keep first clip as legacy primary for APIs that still read layer.audioUrl
    audioUrl: nextClips[0].audioUrl ?? layer.audioUrl,
    recordingId: nextClips[0].recordingId ?? layer.recordingId,
    uploadFailed: take.uploadFailed ?? false,
  };
}


/** Wire shape from GET /recordings (status, placement, analysis metadata included). */
type ConsoleTake = ConsoleTakeLike;

export type ProducerSection = {
  id: string;
  label: string;
  startMs: number;
  endMs: number;
};

type Props = {
  /** Optional page chrome inside the full-screen flex layout. */
  appBar?: React.ReactNode;
  projectTitle?: string;
  projectId?: string;
  beatUrl: string | null;
  beatDurationMs?: number | null;
  sections: ProducerSection[];
  layers: ProducerLayer[];
  /** BPM from project analysis when available — never invent a number */
  tempoBpm?: number | null;
  /** Project genre — Console export masters to its loudness target, like Produce */
  projectGenre?: string | null;
  boothHref?: string | null;
  libraryHref?: string | null;
  onClose?: () => void;
  onOpenTweak?: () => void;
  /** When false, song-wide prompt stays gated; track prompts still need a take */
  tweaksEnabled?: boolean;
  tweaksGateMessage?: string;
  onLayersChanged?: () => void;
  /** Open the detailed "What is this take?" picker (section / full song) for a track. */
  onRelabelTrack?: (taskId: string) => void;
};


/** User-facing produce stages — same language as Booth session UI */
function humanProduceStage(stage: string | null | undefined): string {
  if (!stage) return "AP is getting everything ready…";
  const s = stage.toLowerCase().trim();
  const map: Record<string, string> = {
    queued: "Job queued — waiting for the studio engine…",
    starting: "Starting production…",
    prepare_vocals: "Preparing your vocal takes…",
    arrange: "Arranging vocals on the beat…",
    arranging: "Arranging vocals on the beat…",
    render_stems: "Building audio stems…",
    "preparing takes": "Preparing your vocal takes…",
    analyzing: "Listening to your recording…",
    restoring: "Cleaning up noise and room tone…",
    polishing: "Polishing vocal tone…",
    producing: "Building your vocal sound…",
    mixing: "Blending your voice with the beat…",
    mix: "Blending your voice with the beat…",
    mix_submit: "Sending mix for processing…",
    mix_poll: "Finishing the mix…",
    mix_store: "Saving the mix…",
    mastering: "Adding the final polish…",
    master: "Adding the final polish…",
    master_submit: "Mastering your track…",
    master_poll: "Finishing the master…",
    quality_check: "Checking the final mix…",
    webhook_received: "Finalizing export…",
    complete: "Your song is ready.",
    completed: "Your song is ready.",
    failed: "Production could not finish.",
  };
  if (map[s]) return map[s];
  if (s.includes("master")) return "Adding the final polish…";
  if (s.includes("mix")) return "Blending your voice with the beat…";
  if (s.includes("restor") || s.includes("clean")) return "Cleaning up your vocal…";
  if (s.includes("pitch") || s.includes("timing") || s.includes("align"))
    return "Improving vocal timing…";
  return "AP is producing your song…";
}

function humanProduceError(raw: string | null | undefined, stage?: string | null): string {
  const s = String(raw || "").trim();
  const stageHint = stage ? ` (stage: ${stage})` : "";
  if (!s) {
    return `Production stopped before a master was ready${stageHint}. Try Produce again — if it keeps failing, re-record the quietest section and ensure the beat is loaded.`;
  }
  // Already user-facing AP copy
  if (/^AP /i.test(s) || /record/i.test(s) || /beat/i.test(s) || /vocal/i.test(s)) {
    return s.replace(/\bRoEx\b/gi, "AP").slice(0, 220);
  }
  if (/RoEx produce path not loaded/i.test(s)) {
    return "Production engine was misconfigured. Please try Produce again.";
  }
  if (/No vocal|no saved vocal|no recordings/i.test(s)) {
    return "No saved vocal take found. Record at least one section, then Produce.";
  }
  if (/Beat validation|add a beat|no beat/i.test(s)) {
    return "Beat is missing or invalid. Add or regenerate a beat, then Produce.";
  }
  if (/Could not decode|decode any vocal/i.test(s)) {
    return "Could not read your vocal files. Re-save a take in Review, then Produce again.";
  }
  if (/timeout|TIMED_OUT|deadline|maxDuration/i.test(s)) {
    return "Production timed out. Tap Produce again — progress usually resumes.";
  }
  if (/storage|upload|download|not found|404/i.test(s)) {
    return "Could not load audio from storage. Check your connection and try Produce again.";
  }
  return s.replace(/\bRoEx\b/gi, "AP").replace(/\bmixer\b/gi, "production").slice(0, 220);
}

function formatPlayhead(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(3).padStart(6, "0")}`;
}

function ScissorsIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="6" cy="6" r="2.5" stroke="currentColor" strokeWidth="1.75" />
      <circle cx="6" cy="18" r="2.5" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M8.2 7.5 L20 18.5 M8.2 16.5 L20 5.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SkipSecondsIcon({ forward }: { forward: boolean }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden style={forward ? undefined : { transform: "scaleX(-1)" }}>
      <path d="M19 12a7 7 0 1 1-2.05-4.95" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path d="M17.5 3.5v4h-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      <text x="12" y="15.2" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="currentColor" style={forward ? undefined : { transform: "scaleX(-1)", transformOrigin: "12px 12px" }}>10</text>
    </svg>
  );
}

function ZoomGlassIcon({ plus }: { plus: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M15.5 15.5L20 20" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M7.75 10.5h5.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      {plus ? <path d="M10.5 7.75v5.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /> : null}
    </svg>
  );
}

function FitViewIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function LoopIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M17 1l4 4-4 4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3 11V9a4 4 0 014-4h14"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7 23l-4-4 4-4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21 13v2a4 4 0 01-4 4H3"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const TRACK_COLOR_PRESETS = [
  "#34D399",
  "#A78BFA",
  "#818CF8",
  "#C084FC",
  "#E879F9",
  "#F472B6",
  "#FB7185",
  "#FBBF24",
  "#F59E0B",
  "#38BDF8",
  "#67E8F9",
  "#94A3B8",
  "#C17A12",
  "#4ADE80",
  "#F87171",
];

const ROLE_COLORS: Record<string, string> = {
  lead: "#A78BFA",
  double: "#6366F1",
  harmony: "#D946EF",
  harmony_high: "#E879F9",
  harmony_mid: "#C026D3",
  harmony_low: "#9333EA",
  adlib: "#F43F5E",
  background: "#64748B",
  intro: "#22D3EE",
  outro: "#06B6D4",
  beat: "#22C55E",
  custom: "#F59E0B",
};

function roleColor(role: string) {
  const k = (role || "lead").toLowerCase().replace(/\s+/g, "_");
  if (ROLE_COLORS[k]) return ROLE_COLORS[k];
  if (k.includes("harmon")) return ROLE_COLORS.harmony;
  if (k.includes("adlib") || k.includes("ad-lib")) return ROLE_COLORS.adlib;
  if (k.includes("double")) return ROLE_COLORS.double;
  return "#7BEBD4";
}

/** Locked heights so left rail rows and timeline lanes share one grid (Suno-style). */
const TRACK_RULER_H = 36;
const TRACK_ROW_H = 64;
const TRACK_ROW_H_EXPANDED = 112;

/** Single source of truth for left header + timeline lane height — must stay in lockstep. */
function trackRowHeight(opts: {
  expanded: boolean;
  stackOpen: boolean;
  colorOpen: boolean;
  takeEditing: boolean;
  isNarrow: boolean;
  /** User-resized height — when set, this wins (DAW-style free expand). */
  customHeight?: number | null;
}): number {
  const { expanded, stackOpen, colorOpen, takeEditing, isNarrow, customHeight } = opts;
  if (typeof customHeight === "number" && Number.isFinite(customHeight)) {
    // Soft max keeps layout usable on phones; still much taller than before
    return Math.max(64, Math.min(560, Math.round(customHeight)));
  }
  if (takeEditing) {
    return isNarrow ? 132 : 148;
  }
  if (stackOpen) return Math.max(TRACK_ROW_H_EXPANDED + 120, 240);
  if (colorOpen && expanded) return isNarrow ? 128 : 140;
  if (expanded) return isNarrow ? 140 : 160;
  return TRACK_ROW_H;
}


/** Timeline zoom range — wider than the old 8–160 so detail and overview both feel professional. */
const ZOOM_MIN = 4;
const ZOOM_MAX = 320;
const ZOOM_DEFAULT = 56;

/**
 * Adaptive ruler ticks. Returns major (labeled) and minor tick positions in seconds.
 * Density scales with pxPerSec so the ruler never looks sparse or overcrowded.
 */
function rulerTicks(totalSec: number, pxPerSec: number): { major: number[]; minor: number[]; step: number } {
  if (totalSec <= 0 || pxPerSec <= 0) return { major: [], minor: [], step: 1 };
  // Target ~90px between major labels
  const targetPx = 90;
  const rawStep = targetPx / pxPerSec;
  const nice = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  let step = nice[nice.length - 1];
  for (const n of nice) {
    if (n >= rawStep * 0.7) { step = n; break; }
  }
  const major: number[] = [];
  const minor: number[] = [];
  const minorStep = step / 5;
  for (let t = 0; t <= totalSec + 0.01; t += minorStep) {
    const rounded = Math.round(t * 1000) / 1000;
    const isMajor = Math.abs(rounded % step) < 0.001 || Math.abs((rounded % step) - step) < 0.001;
    if (isMajor) major.push(rounded);
    else minor.push(rounded);
  }
  return { major, minor, step };
}

function formatTick(sec: number, step: number): string {
  if (step < 1) return `${sec.toFixed(1)}s`;
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

/**
 * DAW-style timeline grid (Suno / Logic / Ableton feel).
 * With a BPM: bars (strong), beats (medium) and 16ths (faint) appear as zoom allows,
 * plus alternating bar shading. Without a BPM: even time steps.
 * Everything is in pixels derived from pxPerSec, so grid and clips zoom together.
 */
type TimelineGrid = {
  mode: "bars" | "time";
  barPx: number;
  beatPx: number;
  barStride: number;
  showBeats: boolean;
  showSubs: boolean;
  stepSec: number;
  labelStride: number;
};

function timelineGrid(pxPerSec: number, bpm: number | null | undefined): TimelineGrid {
  const validBpm = bpm != null && Number.isFinite(bpm) && bpm >= 30 && bpm <= 300 ? Number(bpm) : null;
  if (validBpm) {
    const beatPx = (pxPerSec * 60) / validBpm;
    const barPx = beatPx * 4;
    let barStride = 1;
    for (const n of [1, 2, 4, 8, 16, 32]) {
      barStride = n;
      if (barPx * n >= 28) break;
    }
    let labelStride = barStride;
    for (const n of [1, 2, 4, 8, 16, 32]) {
      if (n < barStride) continue;
      labelStride = n;
      if (barPx * n >= 34) break;
    }
    return {
      mode: "bars",
      barPx,
      beatPx,
      barStride,
      showBeats: barStride === 1 && beatPx >= 11,
      showSubs: barStride === 1 && beatPx / 4 >= 9,
      stepSec: 0,
      labelStride,
    };
  }
  const nice = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
  let stepSec = nice[nice.length - 1];
  for (const n of nice) {
    if (n * pxPerSec >= 28) { stepSec = n; break; }
  }
  return { mode: "time", barPx: 0, beatPx: 0, barStride: 1, showBeats: false, showSubs: false, stepSec, labelStride: 1 };
}

/** CSS background for the lane area: crisp 1px lines via sized (non-repeating) gradients. */
function timelineGridBackground(g: TimelineGrid, pxPerSec: number): { backgroundImage: string; backgroundSize: string } {
  const line = (rgba: string) => `linear-gradient(90deg, ${rgba} 0, ${rgba} 1px, transparent 1px)`;
  const images: string[] = [];
  const sizes: string[] = [];
  if (g.mode === "bars") {
    const major = g.barPx * g.barStride;
    if (g.showSubs) {
      images.push(line("rgba(255,255,255,0.028)"));
      sizes.push(`${g.beatPx / 4}px 100%`);
    }
    if (g.showBeats) {
      images.push(line("rgba(255,255,255,0.06)"));
      sizes.push(`${g.beatPx}px 100%`);
    }
    images.push(line("rgba(255,255,255,0.13)"));
    sizes.push(`${major}px 100%`);
    // Alternating bar shading (every other bar / bar group)
    images.push(
      `linear-gradient(90deg, rgba(255,255,255,0.022) 0, rgba(255,255,255,0.022) 50%, transparent 50%)`
    );
    sizes.push(`${major * 2}px 100%`);
  } else {
    const step = g.stepSec * pxPerSec;
    images.push(line("rgba(255,255,255,0.10)"));
    sizes.push(`${step}px 100%`);
    images.push(
      `linear-gradient(90deg, rgba(255,255,255,0.02) 0, rgba(255,255,255,0.02) 50%, transparent 50%)`
    );
    sizes.push(`${step * 8}px 100%`);
  }
  return { backgroundImage: images.join(", "), backgroundSize: sizes.join(", ") };
}

function formatMs(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

/** Peak buckets cached per URL — shared across zoom redraws. */
const peakCache = new Map<string, Float32Array>();
const bufferCache = new Map<string, AudioBuffer>();

async function decodeAudioArrayBuffer(
  arr: ArrayBuffer,
  liveCtx?: AudioContext | null
): Promise<AudioBuffer | null> {
  // OfflineAudioContext decodes without a user-gesture resume (critical on iOS Safari
  // where the live AudioContext stays suspended until Play — peaks were blank).
  try {
    const AC =
      typeof window !== "undefined"
        ? (window.OfflineAudioContext ||
            (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
              .webkitOfflineAudioContext)
        : null;
    if (AC) {
      const off = new AC(2, 128, 44100);
      return await off.decodeAudioData(arr.slice(0));
    }
  } catch {
    /* fall through to live context */
  }
  if (liveCtx) {
    try {
      return await liveCtx.decodeAudioData(arr.slice(0));
    } catch {
      return null;
    }
  }
  return null;
}

async function fetchDecode(
  ctx: AudioContext,
  url: string,
  /** Same-origin fallback when signed R2/S3 URLs block CORS (AI beats). */
  sameOriginFallback?: string | null
): Promise<AudioBuffer | null> {
  if (bufferCache.has(url)) return bufferCache.get(url)!;
  if (sameOriginFallback && bufferCache.has(sameOriginFallback)) {
    const b = bufferCache.get(sameOriginFallback)!;
    bufferCache.set(url, b);
    return b;
  }
  // Prefer same-origin proxy first (avoids CORS blanks on mobile), then signed URL
  const candidates: string[] = [];
  if (sameOriginFallback) candidates.push(sameOriginFallback);
  if (url && url !== sameOriginFallback) candidates.push(url);
  if (!candidates.length && url) candidates.push(url);
  let lastErr: unknown = null;
  for (const candidate of candidates) {
    try {
      const res = await fetch(candidate, {
        credentials: candidate.startsWith("/") ? "same-origin" : "omit",
        mode: candidate.startsWith("/") ? "same-origin" : "cors",
      });
      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        continue;
      }
      const arr = await res.arrayBuffer();
      if (!arr.byteLength) {
        lastErr = new Error("empty body");
        continue;
      }
      const buf = await decodeAudioArrayBuffer(arr, ctx);
      if (!buf) {
        lastErr = new Error("decode returned null");
        continue;
      }
      bufferCache.set(url, buf);
      if (candidate !== url) bufferCache.set(candidate, buf);
      return buf;
    } catch (e) {
      lastErr = e;
    }
  }
  console.warn("[producer-view] decode failed", url, lastErr);
  return null;
}

/** Downsample channel peaks into `buckets` max-abs values. */
function computePeaks(buf: AudioBuffer, buckets: number): Float32Array {
  // Max-abs across channels so stereo takes are not under-read from ch0 only.
  // Visualization only — does not alter playback audio.
  const peaks = new Float32Array(buckets);
  const n = buf.length;
  if (!n || buckets < 1) return peaks;
  const block = Math.max(1, Math.floor(n / buckets));
  const nCh = buf.numberOfChannels;
  for (let i = 0; i < buckets; i++) {
    let max = 0;
    const start = i * block;
    const end = Math.min(n, start + block);
    for (let c = 0; c < nCh; c++) {
      const ch = buf.getChannelData(c);
      for (let j = start; j < end; j++) {
        const v = Math.abs(ch[j]);
        if (v > max) max = v;
      }
    }
    peaks[i] = max;
  }
  return peaks;
}

function peaksForUrl(url: string, buf: AudioBuffer, buckets: number): Float32Array {
  const key = `${url}::${buckets}`;
  const hit = peakCache.get(key);
  if (hit) return hit;
  // Also reuse high-res peaks by resampling if we have 2048
  const hiKey = `${url}::2048`;
  const hi = peakCache.get(hiKey);
  if (hi && buckets < 2048) {
    const out = new Float32Array(buckets);
    const ratio = hi.length / buckets;
    for (let i = 0; i < buckets; i++) {
      let max = 0;
      const a = Math.floor(i * ratio);
      const b = Math.min(hi.length, Math.floor((i + 1) * ratio));
      for (let j = a; j < b; j++) if (hi[j] > max) max = hi[j];
      out[i] = max;
    }
    peakCache.set(key, out);
    return out;
  }
  const peaks = computePeaks(buf, buckets);
  peakCache.set(key, peaks);
  if (buckets === 2048) peakCache.set(hiKey, peaks);
  return peaks;
}


/** In-place live peaks while recording into a mock/planned clip — same passive analyser data */
function LiveClipWave({
  peaks,
  color,
  width,
  height,
}: {
  peaks: number[];
  color: string;
  width: number;
  height: number;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.max(1, Math.floor(width * dpr));
    c.height = Math.max(1, Math.floor(height * dpr));
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.fillRect(0, 0, width, height);
    const n = Math.max(1, peaks.length);
    const mid = height / 2;
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    for (let i = 0; i < n; i++) {
      const x = (i / n) * width;
      const amp = Math.min(1, peaks[i] || 0) * (height * 0.42);
      const barW = Math.max(1, width / n);
      ctx.fillRect(x, mid - amp, barW, amp * 2);
    }
    // recording head
    ctx.fillStyle = "#F07167";
    ctx.fillRect(Math.max(0, width - 2), 0, 2, height);
  }, [peaks, color, width, height]);
  return (
    <canvas
      ref={ref}
      style={{ display: "block", width, height, borderRadius: 6 }}
    />
  );
}

function slicePeaksForCrop(
  peaks: Float32Array,
  offsetMs: number,
  durationMs: number,
  sourceDurationMs: number
): Float32Array {
  if (!peaks.length || sourceDurationMs <= 0) return peaks;
  const dur = Math.max(50, durationMs);
  const off = Math.max(0, Math.min(offsetMs, Math.max(0, sourceDurationMs - 50)));
  const a = Math.floor((off / sourceDurationMs) * peaks.length);
  const b = Math.ceil(((off + dur) / sourceDurationMs) * peaks.length);
  const i0 = Math.max(0, Math.min(peaks.length - 1, a));
  const i1 = Math.max(i0 + 1, Math.min(peaks.length, b));
  return peaks.subarray(i0, i1) as Float32Array;
}

function WaveformCanvas({
  peaks,
  color,
  width,
  height,
  dimmed,
  offsetMs = 0,
  durationMs,
  sourceDurationMs,
  selected,
}: {
  peaks: Float32Array | null;
  color: string;
  width: number;
  height: number;
  dimmed?: boolean;
  offsetMs?: number;
  durationMs?: number;
  sourceDurationMs?: number;
  selected?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || width < 2) return;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    c.width = Math.floor(width * dpr);
    c.height = Math.floor(height * dpr);
    c.style.width = `${width}px`;
    c.style.height = `${height}px`;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    let drawPeaks = peaks;
    if (
      peaks &&
      peaks.length > 4 &&
      sourceDurationMs &&
      sourceDurationMs > 0 &&
      durationMs != null &&
      durationMs > 0
    ) {
      drawPeaks = slicePeaksForCrop(
        peaks,
        offsetMs || 0,
        durationMs,
        sourceDurationMs
      );
    }

    // If the clip runs past the end of the recording, the audio only covers part of it.
    // Draw the bars over that part instead of stretching them across the whole clip
    // (stretching made the waveform drift away from the playhead toward the end).
    let drawWidth = width;
    if (sourceDurationMs && sourceDurationMs > 0 && durationMs != null && durationMs > 0) {
      const avail = Math.max(0, sourceDurationMs - Math.max(0, offsetMs || 0));
      if (avail < durationMs) drawWidth = Math.max(2, width * (avail / durationMs));
    }

    if (!drawPeaks || drawPeaks.length === 0) {
      ctx.fillStyle = dimmed ? color + "33" : color + "55";
      ctx.fillRect(0, 0, width, height);
      return;
    }
    let peakMax = 0;
    for (let i = 0; i < drawPeaks.length; i++) {
      if (drawPeaks[i] > peakMax) peakMax = drawPeaks[i];
    }
    const norm = peakMax > 1e-4 ? 1 / Math.max(peakMax, 0.12) : 1;
    const mid = height / 2;
    ctx.fillStyle = dimmed ? color + "55" : color + "DD";
    ctx.fillRect(0, 0, width, height);
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "rgba(255,255,255,0.14)");
    grad.addColorStop(0.5, "rgba(255,255,255,0)");
    grad.addColorStop(1, "rgba(0,0,0,0.18)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
    // Fit buckets to the clip width. Drawing every bucket at >=1.5px overflowed short
    // clips (e.g. the left half of a split), so only the first few ms (often silence)
    // were visible and the waveform looked empty.
    const maxBars = Math.max(1, Math.floor(drawWidth / 2));
    if (drawPeaks.length > maxBars) {
      const src = drawPeaks;
      const fitted = new Float32Array(maxBars);
      const step = src.length / maxBars;
      for (let b = 0; b < maxBars; b++) {
        const a0 = Math.floor(b * step);
        const a1 = Math.max(a0 + 1, Math.floor((b + 1) * step));
        let m = 0;
        for (let j = a0; j < a1 && j < src.length; j++) if (src[j] > m) m = src[j];
        fitted[b] = m;
      }
      drawPeaks = fitted;
    }
    const n = drawPeaks.length;
    const barW = Math.max(1.5, drawWidth / n);
    for (let i = 0; i < n; i++) {
      const raw = drawPeaks[i] * norm;
      const amp = Math.min(1, raw * 1.05);
      const h = Math.max(amp < 0.04 ? 1.5 : 3, amp * (height * 0.88));
      const x = i * barW;
      const bw = Math.max(1.4, barW - 0.4);
      ctx.fillStyle =
        amp < 0.04
          ? "rgba(255,255,255,0.2)"
          : dimmed
            ? "rgba(255,255,255,0.4)"
            : "rgba(255,255,255,0.95)";
      ctx.fillRect(x, mid - h / 2, bw, h);
    }
  }, [peaks, color, width, height, dimmed, offsetMs, durationMs, sourceDurationMs]);
  return (
    <canvas
      ref={ref}
      style={{
        display: "block",
        width,
        height,
        borderRadius: 8,
        pointerEvents: "none",
      }}
    />
  );
}

/** CapCut-style edge handle */
function ClipEdgeHandle({
  side,
  wide,
  onPointerDown,
}: {
  side: "start" | "end";
  wide: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  // Finger-sized grab area (the visible tab stays small)
  const w = wide ? 28 : 22;
  return (
    <div
      onPointerDown={onPointerDown}
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        [side === "start" ? "left" : "right"]: 0,
        width: w,
        zIndex: 5,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "ew-resize",
        touchAction: "none",
        background:
          side === "start"
            ? "linear-gradient(90deg, rgba(255,255,255,0.92), rgba(255,255,255,0.2))"
            : "linear-gradient(270deg, rgba(255,255,255,0.92), rgba(255,255,255,0.2))",
        borderRadius: side === "start" ? "10px 0 0 10px" : "0 10px 10px 0",
      }}
    >
      <span
        style={{
          width: 14,
          height: 22,
          borderRadius: 6,
          background: "#fff",
          color: "#111",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 11,
          fontWeight: 900,
          boxShadow: "0 1px 4px rgba(0,0,0,0.35)",
          pointerEvents: "none",
        }}
      >
        {side === "start" ? "‹" : "›"}
      </span>
    </div>
  );
}

/**
 * Post-produce unlock modal persistence. The modal lives in local React state
 * (produceUi / masterUrl / masterJobId), so a page refresh used to drop it. We keep a
 * tiny sessionStorage flag keyed by project, holding the job id whose modal was open.
 */
function produceModalKey(projectId: string): string {
  return `ap_console_produce_modal:${projectId}`;
}
function readProduceModalFlag(projectId: string | undefined | null): string | null {
  if (!projectId || typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(produceModalKey(projectId));
  } catch {
    return null;
  }
}
function writeProduceModalFlag(projectId: string | undefined | null, jobId: string | null | undefined) {
  if (!projectId || !jobId || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(produceModalKey(projectId), String(jobId));
  } catch {
    /* ignore */
  }
}
function clearProduceModalFlag(projectId: string | undefined | null) {
  if (!projectId || typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(produceModalKey(projectId));
  } catch {
    /* ignore */
  }
}

type LatestProduceJob = {
  jobId: string;
  /** lower-cased job status */
  status: string;
  masterUrl: string | null;
};

/** Latest PRODUCE_SONG job for a project via the existing GET /api/projects/:id/produce. */
async function fetchLatestProduceJob(projectId: string): Promise<LatestProduceJob | null> {
  try {
    const r = await fetch(`/api/projects/${projectId}/produce`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json().catch(() => ({}))) as ApiJson;
    const job = j?.job;
    if (!job || !job.id) return null;
    return {
      jobId: String(job.id),
      status: String(job.status || "").toLowerCase(),
      masterUrl: typeof j.master_url === "string" && j.master_url ? j.master_url : null,
    };
  } catch {
    return null;
  }
}

function isProduceJobDone(status: string): boolean {
  return status === "complete" || status === "completed";
}
function isProduceJobActive(status: string): boolean {
  return status === "queued" || status === "processing" || status === "running";
}

export function ProducerView({
  appBar,
  projectTitle,
  projectId,
  beatUrl,
  beatDurationMs: durationProp,
  sections,
  layers: layersProp,
  onClose,
  onOpenTweak,
  tweaksEnabled = false,
  tweaksGateMessage = "Add a beat or take to direct AP",
  onLayersChanged,
  tempoBpm = null,
  projectGenre = null,
  boothHref = null,
  libraryHref = "/app",
  onRelabelTrack,
}: Props) {
  const { colors: C } = useTheme();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const headerScrollRef = useRef<HTMLDivElement | null>(null);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const syncingScroll = useRef(false);

  function onHeaderScroll() {
    if (syncingScroll.current) return;
    const h = headerScrollRef.current;
    const tl = timelineScrollRef.current;
    if (!h || !tl) return;
    syncingScroll.current = true;
    tl.scrollTop = h.scrollTop;
    syncingScroll.current = false;
  }

  function onTimelineScroll() {
    const tlEl = timelineScrollRef.current;
    if (tlEl) {
      // Keep at least two screens of grid beyond what's visible
      extendTimelineReach((tlEl.scrollLeft + tlEl.clientWidth * 3) / Math.max(1e-6, pxPerSecRef.current));
    }
    if (syncingScroll.current) return;
    const h = headerScrollRef.current;
    const tl = timelineScrollRef.current;
    if (!h || !tl) return;
    syncingScroll.current = true;
    h.scrollTop = tl.scrollTop;
    syncingScroll.current = false;
  }


  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const gainsRef = useRef<Map<string, GainNode>>(new Map());
  const panNodesRef = useRef<Map<string, StereoPannerNode>>(new Map());
  const fxGraphRef = useRef<Map<string, LiveFxHandles>>(new Map());
  /** Preview master bus (glue/EQ/loudness/limiter) summing track graphs; Raw A/B bypass. */
  const previewBusRef = useRef<{ ctx: AudioContext; bus: PreviewMasterBus } | null>(null);
  const previewMasterModeRef = useRef<PreviewMasterMode>("master");
  const startedAtRef = useRef(0);
  const offsetRef = useRef(0);
  const rafRef = useRef(0);
  /** Authoritative transport — avoids stale RAF closures keeping time running after pause */
  const playingRef = useRef(false);
  /** Bumped on every stop/pause so in-flight startPlayback cannot restart audio */
  const playbackGenRef = useRef(0);
  const pxPerSecRef = useRef(ZOOM_DEFAULT);

  useEffect(() => {
    return () => {
      try {
        playbackGenRef.current += 1;
        playingRef.current = false;
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        for (const s of sourcesRef.current) {
          try {
            s.stop();
          } catch {
            /* */
          }
        }
        sourcesRef.current = [];
        for (const g of fxGraphRef.current.values()) {
          try {
            g.dispose();
          } catch {
            /* */
          }
        }
        fxGraphRef.current.clear();
        previewBusRef.current?.bus.dispose();
        previewBusRef.current = null;
      } catch {
        /* */
      }
    };
  }, []);

  const [layers, setLayers] = useState(layersProp);
  // Live layers for async work (split uploads, window drag listeners) that must not act on a stale render.
  const layersRef = useRef(layers);
  layersRef.current = layers;
  /** Local split clip id -> saved clip, so edits that race the upload still save the real take ids. */
  const clipIdRemapRef = useRef(new Map<string, ProducerClip>());
  /**
   * Optimistic duplicate tracks that the server has not created yet (temporary ids). A pending
   * copy has no task id and no recordings of its own, so every edit on it is blocked until the
   * duplicate request returns; this is what stops a split "on the copy" landing on the original.
   */
  const pendingDupRef = useRef(new Set<string>());
  function isTrackLocked(trackId: string | null | undefined): boolean {
    return Boolean(trackId) && pendingDupRef.current.has(trackId as string);
  }
  function showLockedMsg() {
    setEditMsg("This copy is still being created. Try again in a moment.");
  }
  /** Saved clip for a local split / take id, following chained remaps. */
  function savedClipFor(localId: string): ProducerClip | undefined {
    let hit = clipIdRemapRef.current.get(localId);
    for (let i = 0; hit && i < 4; i++) {
      const next = clipIdRemapRef.current.get(hit.id);
      if (!next || next.id === hit.id) break;
      hit = next;
    }
    return hit;
  }
  /** Swap any local clip ids in client state for the saved recording ids. */
  function remapProducerClips(clips: ProducerClip[]): ProducerClip[] {
    return clips.map((c) => {
      const saved = savedClipFor(c.id);
      return saved
        ? {
            ...c,
            id: saved.id,
            audioUrl: saved.audioUrl || c.audioUrl,
            recordingId: saved.recordingId || c.recordingId || null,
          }
        : c;
    });
  }
  /** Swap local ids in an outgoing console_clips payload for the saved recording ids. */
  function remapOutgoingClips<T extends { id: string; recording_id?: string | null }>(clips: T[]): T[] {
    return remapLocalClipPayload(clips, (localId) => {
      const saved = savedClipFor(localId);
      return saved ? { id: saved.id, recordingId: saved.recordingId ?? null } : undefined;
    });
  }
  /**
   * Console clip clipboard (Copy / Paste). Holds the copied clip's SOURCE take and trim; a paste
   * always creates an independent take on the target track via the server (never a clip that
   * points at another track's recording). Mirrored to sessionStorage so it survives a refresh.
   */
  const [clipClipboard, setClipClipboard] = useState<ConsoleClipClipboard | null>(null);
  const clipClipboardKey = `ap.console.clipClipboard.${projectId || "none"}`;
  useEffect(() => {
    try {
      const raw = typeof window !== "undefined" ? window.sessionStorage.getItem(clipClipboardKey) : null;
      if (!raw) {
        setClipClipboard(null);
        return;
      }
      const parsed = JSON.parse(raw) as Partial<ConsoleClipClipboard> | null;
      if (
        parsed &&
        typeof parsed.sourceRecordingId === "string" &&
        typeof parsed.sourceTaskId === "string" &&
        typeof parsed.durationMs === "number" &&
        parsed.durationMs > 0
      ) {
        setClipClipboard({
          sourceTaskId: parsed.sourceTaskId,
          sourceRecordingId: parsed.sourceRecordingId,
          sourceClipId: typeof parsed.sourceClipId === "string" ? parsed.sourceClipId : parsed.sourceRecordingId,
          offsetMs: typeof parsed.offsetMs === "number" && Number.isFinite(parsed.offsetMs) ? parsed.offsetMs : 0,
          durationMs: parsed.durationMs,
          audioUrl: typeof parsed.audioUrl === "string" ? parsed.audioUrl : null,
          copiedAt: typeof parsed.copiedAt === "number" ? parsed.copiedAt : Date.now(),
        });
      }
    } catch {
      /* sessionStorage unavailable or bad JSON — start with an empty clipboard */
    }
  }, [clipClipboardKey]);
  /** Pasted clips whose server copy has not returned yet (local ids). Locked against edits. */
  const pendingPasteRef = useRef(new Set<string>());
  function isClipLocked(clipId: string | null | undefined): boolean {
    return Boolean(clipId) && pendingPasteRef.current.has(clipId as string);
  }
  const [durationMs, setDurationMs] = useState(durationProp || 0);
  const [playheadMs, setPlayheadMs] = useState(0);
  const playheadMsRef = useRef(0);
  const playheadElRef = useRef<HTMLDivElement | null>(null);
  const playheadStateThrottleRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [transportPhase, setTransportPhase] = useState<
    "idle" | "preparing" | "ready" | "playing" | "paused" | "error"
  >("idle");
  /** Takes currently being Auto-Tuned for playback (worker jobs in flight). */
  const [autoTunePreparing, setAutoTunePreparing] = useState(0);
  const [muteArmedWhileRecord, setMuteArmedWhileRecord] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>("beat");
  /** User-dragged track lane height (px). Unbounded growth up to a soft max for usability. */
  const [trackHeightPx, setTrackHeightPx] = useState<Record<string, number>>({});
  const heightDragRef = useRef<{ id: string; startY: number; startH: number } | null>(null);

  const [pxPerSec, setPxPerSec] = useState(ZOOM_DEFAULT);
  /** How far right (in seconds) the timeline has been navigated; the canvas keeps growing past it
   *  so the grid never runs out ("infinite" timeline like a DAW). */
  const [tlReachSec, setTlReachSec] = useState(0);
  const tlReachSecRef = useRef(0);
  function extendTimelineReach(sec: number) {
    if (sec > tlReachSecRef.current + 1) {
      tlReachSecRef.current = sec;
      setTlReachSec(sec);
    }
  }
  pxPerSecRef.current = pxPerSec;
  const [loopOn, setLoopOn] = useState(false);
  const loopOnRef = useRef(false);
  /** Active loop region (ms). When null, loop wraps the whole session. */
  const loopRangeRef = useRef<{ startMs: number; endMs: number } | null>(null);
  const [loopRange, setLoopRange] = useState<{ startMs: number; endMs: number } | null>(null);

  // —— Take edit (non-destructive; original recording stays on server) ——
  const [takeEditId, setTakeEditId] = useState<string | null>(null);
  const [takeSel, setTakeSel] = useState<TakeRegion | null>(null);
  const [takeDurationMs, setTakeDurationMs] = useState(0);
  const [takePeaks, setTakePeaks] = useState<number[]>([]);
  const [takeEditBusy, setTakeEditBusy] = useState(false);
  const [takePicker, setTakePicker] = useState<{
    taskId: string;
    takes: ConsoleTake[];
    busy: boolean;
    choosingBest: boolean;
    /** In-panel error/empty message — the panel stays open with Retry. */
    error: string | null;
    /** Fresh Best-take winner (never auto-applied). undefined = derive from analysis; null = compared, no winner yet. */
    bestTakeId: string | null | undefined;
    applyingId: string | null;
  } | null>(null);
  const [takeUndoDepth, setTakeUndoDepth] = useState(0);
  const [retakeTarget, setRetakeTarget] = useState<{
    taskId: string;
    startMs: number;
    endMs: number;
  } | null>(null);
  const takeWorkingRef = useRef<AudioBuffer | null>(null);
  const takeUndoStackRef = useRef<AudioBuffer[]>([]);
  const takeRedoStackRef = useRef<AudioBuffer[]>([]);
  /** Console-wide undo/redo (clip geometry + track FX). Take-edit uses take stacks when active. */
  type ConsoleHistoryEntry =
    | {
        kind: "layer-geo";
        label: string;
        /** Track id, or "trackId::clipId" for a clip inside a track's clip list */
        id: string;
        before: { startMs: number; endMs: number; offsetMs?: number };
        after: { startMs: number; endMs: number; offsetMs?: number };
      }
    | {
        kind: "fx";
        label: string;
        id: string;
        before: TrackFx;
        after: TrackFx;
      }
    | {
        /** Structural edit: split / delete clip / clear recording / remove track */
        kind: "layers";
        label: string;
        before: ProducerLayer[];
        after: ProducerLayer[];
      };
  const consoleUndoRef = useRef<ConsoleHistoryEntry[]>([]);
  const consoleRedoRef = useRef<ConsoleHistoryEntry[]>([]);

  /** Swap saved ids into a history entry (split / paste placeholders resolved after it was taken). */
  function remapHistoryEntry(entry: ConsoleHistoryEntry): ConsoleHistoryEntry {
    if (entry.kind === "layers") {
      return {
        ...entry,
        before: entry.before.map((l) => (l.clips ? { ...l, clips: remapProducerClips(l.clips) } : l)),
        after: entry.after.map((l) => (l.clips ? { ...l, clips: remapProducerClips(l.clips) } : l)),
      };
    }
    if (entry.kind === "layer-geo") {
      // A move/trim done on a half while it was still uploading keeps "trackId::local-…";
      // without this its undo found no clip and silently did nothing.
      const sep = entry.id.indexOf("::");
      if (sep < 0) return entry;
      const saved = savedClipFor(entry.id.slice(sep + 2));
      return saved ? { ...entry, id: `${entry.id.slice(0, sep)}::${saved.id}` } : entry;
    }
    return entry;
  }

  /** Exact audio region a clip shows (its crop), so edits never bring trimmed-off audio back. */
  function sliceBufferMs(ctx: BaseAudioContext, buf: AudioBuffer, startMs: number, endMs: number): AudioBuffer {
    const sr = buf.sampleRate;
    const s0 = Math.max(0, Math.min(buf.length - 1, Math.round((startMs * sr) / 1000)));
    const e0 = Math.max(s0 + 1, Math.min(buf.length, Math.round((endMs * sr) / 1000)));
    const out = ctx.createBuffer(buf.numberOfChannels, e0 - s0, sr);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      out.copyToChannel(buf.getChannelData(ch).subarray(s0, e0), ch);
    }
    return out;
  }
  const [historyTick, setHistoryTick] = useState(0);
  const takeSelDragRef = useRef<{
    mode: "create" | "start" | "end";
    originX: number;
    originStart: number;
    originEnd: number;
  } | null>(null);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return sessionStorage.getItem("console_sidebar_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [titleDraft, setTitleDraft] = useState(projectTitle || "Session");
  const [titleSaving, setTitleSaving] = useState(false);
  const [titleSavedFlash, setTitleSavedFlash] = useState(false);
  useEffect(() => {
    setTitleDraft(projectTitle || "Session");
  }, [projectTitle]);

  async function saveSongTitle() {
    const next = titleDraft.trim().slice(0, 120) || "Untitled";
    if (!projectId) {
      setTitleDraft(next);
      return;
    }
    if (next === (projectTitle || "Session").trim()) return;
    setTitleSaving(true);
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: next }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as ApiJson;
        throw new Error(typeof j.error === "string" ? j.error : "Could not save title");
      }
      setTitleDraft(next);
      setTitleSavedFlash(true);
      window.setTimeout(() => setTitleSavedFlash(false), 1600);
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Could not save title");
    } finally {
      setTitleSaving(false);
    }
  }
  const [soloId, setSoloId] = useState<string | null>(null);
  /** Multi-solo set — when non-empty, only these track ids are audible */
  const [soloIds, setSoloIds] = useState<Record<string, boolean>>({});
  const [muted, setMuted] = useState<Record<string, boolean>>({});
  /** RAF playback closes over render-time applyGains — always read latest mute/solo from refs */
  const mutedRef = useRef<Record<string, boolean>>({});
  const soloIdRef = useRef<string | null>(null);
  const soloIdsRef = useRef<Record<string, boolean>>({});
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);
  useEffect(() => {
    soloIdRef.current = soloId;
  }, [soloId]);
  useEffect(() => {
    soloIdsRef.current = soloIds;
  }, [soloIds]);
  const [peaksById, setPeaksById] = useState<Record<string, Float32Array | null>>({});
  /** Decoded audio duration (ms) — source of truth for clip length on timeline */
  const [durationById, setDurationById] = useState<Record<string, number>>({});

  const [decodeStatus, setDecodeStatus] = useState<string>("");
  const [editMsg, setEditMsgRaw] = useState<string | null>(null);
  const editMsgTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Floating console toast — short copy, never a full-width red header bar */
  const setEditMsg = React.useCallback((msg: string | null) => {
    if (editMsgTimerRef.current) {
      clearTimeout(editMsgTimerRef.current);
      editMsgTimerRef.current = null;
    }
    if (msg == null) {
      setEditMsgRaw(null);
      return;
    }
    const short =
      msg.length > 120 ? msg.slice(0, 117).replace(/\s+\S*$/, "").trim() + "…" : msg;
    setEditMsgRaw(short);
    const isProgress = /…$|Building|Exporting|Aligning|Merging|Uploading|Saving|Applying/.test(
      msg
    );
    const isError = /fail|error|could not|denied|missing|not found|unavailable|too short|busy|permission/i.test(
      msg
    );
    if (!isProgress) {
      editMsgTimerRef.current = setTimeout(
        () => setEditMsgRaw(null),
        isError ? 6500 : 3200
      );
    }
  }, []);
  const [showAddTrack, setShowAddTrack] = useState(false);
  const [aiInstrumentBusy, setAiInstrumentBusy] = useState(false);
  const [aiInstrumentError, setAiInstrumentError] = useState<string | null>(null);
  const [aiAroundBusy, setAiAroundBusy] = useState(false);
  const [aiAroundError, setAiAroundError] = useState<string | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [promptBarOpen, setPromptBarOpen] = useState(true);
  const [isNarrow, setIsNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 720px)");
    const apply = () => {
      const narrow = mq.matches;
      setIsNarrow(narrow);
      if (narrow) {
        setSidebarCollapsed(true);
      }
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  const [isConsoleRecording, setIsConsoleRecording] = useState(false);
  const [countInEnabled, setCountInEnabled] = useState(true);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  /** AI guidance toggle: lyric cues + per-track recording guidance. Persisted. */
  const [aiGuideEnabled, setAiGuideEnabled] = useState(true);
  useEffect(() => {
    try {
      setAiGuideEnabled(parseAiGuidancePref(window.localStorage.getItem(AI_GUIDANCE_PREF_KEY)));
    } catch {
      /* keep default on */
    }
  }, []);
  /** Vocal track guidance was requested for by clicking/selecting it. */
  const [guidanceTrackId, setGuidanceTrackId] = useState<string | null>(null);
  const [dismissedGuidanceTrackId, setDismissedGuidanceTrackId] = useState<string | null>(null);
  const aiGuideEnabledRef = useRef(aiGuideEnabled);
  aiGuideEnabledRef.current = aiGuideEnabled;
  const isConsoleRecordingRef = useRef(isConsoleRecording);
  isConsoleRecordingRef.current = isConsoleRecording;
  const countInBeatRef = useRef(countInBeat);
  countInBeatRef.current = countInBeat;
  const [lyricVisible, setLyricVisible] = useState(false);
  const [guideReplay, setGuideReplay] = useState(0);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [selectedMicId, setSelectedMicId] = useState("");
  const [selectedSpeakerId, setSelectedSpeakerId] = useState("__headphones__");
  const [audioSetupOpen, setAudioSetupOpen] = useState(false);
  /** Live input level 0–1 — passive analyser tap, not in monitor/capture path */
  const [liveLevel, setLiveLevel] = useState(0);
  /** Rolling peak samples for in-clip live waveform while recording */
  const [livePeaks, setLivePeaks] = useState<number[]>([]);
  /** Armed task — Record captures into this planned/mock clip */
  const [armedTrackId, setArmedTrackId] = useState<string | null>(null);
  /** Inline rename of vocal track display name */
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const monitorAudioRef = useRef<HTMLAudioElement | null>(null);
  const vocalAudioRefs = useRef<HTMLAudioElement[]>([]);
  const consoleRecRef = useRef<{
    recorder: MediaRecorder;
    chunks: BlobPart[];
    stream: MediaStream;
    dispose: () => void;
    taskId: string;
    startedAt: number;
    /** Timeline ms where this take should sit (playhead at record start) */
    recordStartMs: number;
    /** Lossless 24-bit PCM tap (null → MediaRecorder fallback) */
    pcm: PcmCapture | null;
  } | null>(null);
  /** Takes that play locally but failed server upload — keep Blob until retry succeeds */
  /** Failed Console uploads per track, oldest first. Each keeps its own clip id so a second
   *  failed take never overwrites the first, and a later good take never discards them. */
  type PendingTake = {
    blob: Blob;
    name: string;
    durationMs: number;
    placementStartMs?: number;
    clipId?: string;
  };
  const pendingTakeBlobsRef = useRef<Map<string, PendingTake[]>>(new Map());
  function pendingTakesFor(taskId: string): PendingTake[] {
    return pendingTakeBlobsRef.current.get(taskId) || [];
  }
  function addPendingTake(taskId: string, take: PendingTake) {
    const list = pendingTakesFor(taskId).filter((t) => !take.clipId || t.clipId !== take.clipId);
    pendingTakeBlobsRef.current.set(taskId, [...list, take]);
  }
  function removePendingTake(taskId: string, take: PendingTake) {
    const list = pendingTakesFor(taskId).filter((t) => t !== take);
    if (list.length) pendingTakeBlobsRef.current.set(taskId, list);
    else pendingTakeBlobsRef.current.delete(taskId);
  }
  const recordTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const liveMeterRafRef = useRef<number | null>(null);
  const liveMeterCtxRef = useRef<AudioContext | null>(null);
  const livePeaksBufRef = useRef<number[]>([]);
  const beatFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      setSelectedMicId(readPreferredMicId());
      const spk = readPreferredSpeakerId();
      if (spk) setSelectedSpeakerId(spk);
    } catch {
      /* ignore */
    }
  }, []);

  const [fxById, setFxById] = useState<Record<string, TrackFx>>({});
  /** Always-current FX map for RAF / Web Audio (avoids stale closures). */
  const fxByIdRef = useRef<Record<string, TrackFx>>({});
  useEffect(() => {
    fxByIdRef.current = fxById;
  }, [fxById]);

  // Restore beat volume / FX from project.metadata.beat_track_fx
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}`);
        if (!res.ok || cancelled) return;
        const j = await res.json();
        const meta =
          (j.project && j.project.metadata) ||
          j.metadata ||
          {};
        const raw = meta.beat_track_fx;
        if (!raw || typeof raw !== "object") return;
        const fx = { ...DEFAULT_TRACK_FX, ...raw } as TrackFx;
        if (cancelled) return;
        fxByIdRef.current = { ...fxByIdRef.current, beat: fx };
        setFxById((prev) => ({ ...prev, beat: fx }));
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  const [fxRackById, setFxRackById] = useState<Record<string, string[]>>({});
  const [automationDoc, setAutomationDoc] = useState<FxAutomationDoc>({ version: 1, lanes: [] });
  const automationDocRef = useRef<FxAutomationDoc>({ version: 1, lanes: [] });
  useEffect(() => {
    automationDocRef.current = automationDoc;
  }, [automationDoc]);
  const [fxOpenId, setFxOpenId] = useState<string | null>(null);
  const [mixerOpen, setMixerOpen] = useState(false);
  const [masterGainDb, setMasterGainDb] = useState(0);
  /** Preview A/B: "master" approximates Produce mastering; "raw" is the unmastered mix at matched loudness. */
  const [previewMasterMode, setPreviewMasterMode] = useState<PreviewMasterMode>("master");
  const masterGainDbRef = useRef(0);
  masterGainDbRef.current = masterGainDb;
  const [mixUndoStack, setMixUndoStack] = useState<Record<string, TrackFx>[]>([]);

  const [sessionsOpen, setSessionsOpen] = useState(false);
  /** Mobile header overflow — keeps transport row minimal */
  const [headerMoreOpen, setHeaderMoreOpen] = useState(false);
  /** Right-click / long-press context menu on track or clip */
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    trackId: string;
    clipId?: string | null;
  } | null>(null);
  const [colorById, setColorById] = useState<Record<string, string>>({});
  const [colorPickerId, setColorPickerId] = useState<string | null>(null);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [clipToolsOpen, setClipToolsOpen] = useState(false);
  const [clipToolsAi, setClipToolsAi] = useState(false);
  useEffect(() => { if (!clipToolsOpen) setClipToolsAi(false); }, [clipToolsOpen]);
  const clipToolsRef = useRef<HTMLDivElement | null>(null);
  const lastClipTapRef = useRef<ClipTap | null>(null);
  const clipTouchStartRef = useRef<{ id: string; x: number; y: number } | null>(null);
  const clipGuidanceTapRef = useRef<{ id: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!clipToolsOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !clipToolsRef.current?.contains(event.target)) setClipToolsOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setClipToolsOpen(false); };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [clipToolsOpen]);
  useEffect(() => { setClipToolsOpen(false); }, [selectedTrackId]);
  // Guidance follows the clicked/selected vocal track (see lib/console-guidance
  // rules). Selection alone never opens clip tools; this panel is non-modal.
  useEffect(() => {
    const layer = layersRef.current.find((l) => l.id === selectedTrackId);
    setGuidanceTrackId(
      guidanceTrackOnSelect({
        selectedTrackId,
        isVocalTrack: Boolean(layer),
        enabled: aiGuideEnabledRef.current,
        isRecording: isConsoleRecordingRef.current,
        isCountingIn: countInBeatRef.current != null,
        isPlaying: playingRef.current,
      })
    );
    // Only a selection change requests guidance — stopping playback/recording
    // must not pop the panel up afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTrackId]);
  // Never leave guidance up into a take or playback.
  useEffect(() => {
    if (isConsoleRecording || countInBeat != null || playing) setGuidanceTrackId(null);
  }, [isConsoleRecording, countInBeat, playing]);
  /** Explicit track click: (re)show that track's guidance, even after dismiss. */
  function noteGuidanceTrackClick(trackId: string) {
    if (!aiGuideEnabled || isConsoleRecording || countInBeat != null || playing) return;
    setDismissedGuidanceTrackId(null);
    setGuidanceTrackId(trackId);
  }
  function toggleAiGuide() {
    const next = !aiGuideEnabled;
    setAiGuideEnabled(next);
    try {
      window.localStorage.setItem(AI_GUIDANCE_PREF_KEY, next ? "1" : "0");
    } catch {
      /* preference just won't persist */
    }
    setGuideReplay((v) => v + 1);
    if (!next) {
      setGuidanceTrackId(null);
    } else if (selectedTrackId && selectedTrackId !== "beat" && !isConsoleRecording && !playing) {
      // Turning guidance on with a track already chosen shows its guidance.
      setDismissedGuidanceTrackId(null);
      setGuidanceTrackId(selectedTrackId);
    }
  }
  const [trackPrompt, setTrackPrompt] = useState("");
  const [productionDirection, setProductionDirection] = useState<ProductionDirection | null>(null);
  const [directionNote, setDirectionNote] = useState<string | null>(null);
  const [trackPromptBusy, setTrackPromptBusy] = useState(false);
  const [apPhase, setApPhase] = useState(0);
  const [apLastResult, setApLastResult] = useState<"ok" | "err" | null>(null);
  const [apSteps, setApSteps] = useState<{ label: string; done: boolean; active: boolean }[]>([]);
  const [apSummary, setApSummary] = useState<string | null>(null);

  // —— Produce (shared job API — same as Booth) ——
  type ProduceUi = "idle" | "starting" | "producing" | "complete" | "failed";
  const [produceUi, setProduceUi] = useState<ProduceUi>("idle");
  const [produceStage, setProduceStage] = useState<string | null>(null);
  const [produceProgress, setProduceProgress] = useState(0);
  const [produceJobStatus, setProduceJobStatus] = useState<string | null>(null);
  const [produceJobId, setProduceJobId] = useState<string | null>(null);
  /** Sync with produceJobId — poll must not race setState and latch onto a previous job */
  const produceJobIdRef = useRef<string | null>(null);
  const [masterUrl, setMasterUrl] = useState<string | null>(null);
  /** Job id that owns the currently shown master — avoid stale “ready” after re-produce */
  const [masterJobId, setMasterJobId] = useState<string | null>(null);
  const [produceError, setProduceError] = useState<string | null>(null);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);
  /** True once this song is known to be paid for (return from checkout, or a download succeeded). */
  const [songUnlocked, setSongUnlocked] = useState(false);
  const [payNotice, setPayNotice] = useState<string | null>(null);
  // Real one-song total for the Buy button (adds the AP beat cost once the free beat is used).
  const [buyQuote, setBuyQuote] = useState<{ baseUsd: number; beatCostUsd: number; totalUsd: number } | null>(null);
  useEffect(() => {
    if (!projectId || songUnlocked) return;
    let cancelled = false;
    fetch(`/api/projects/${projectId}/checkout`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return;
        if (j.unlocked === true) setSongUnlocked(true);
        const q = j.session as { baseUsd: number; beatCostUsd: number; totalUsd: number } | undefined;
        if (q && Number.isFinite(q.totalUsd)) setBuyQuote(q);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId, songUnlocked, paywallOpen]);

  /**
   * Ensure this project's song is unlocked. Checks the server first; if the
   * project is still locked but the user has enough AP credits, unlock via
   * /unlock-with-credits (charges credits) and notify.
   * Returns true when the song is (now) unlocked.
   */
  async function ensureSongUnlocked(): Promise<boolean> {
    if (songUnlocked) return true;
    if (!projectId) return true;
    try {
      const res = await fetch(`/api/projects/${projectId}/checkout`);
      if (!res.ok) return false;
      const j = (await res.json().catch(() => null)) as
        | { unlocked?: boolean; credits?: { balance?: number | null; songPathCredits?: number } }
        | null;
      if (!j) return false;
      if (j.unlocked === true) {
        setSongUnlocked(true);
        return true;
      }
      const balance = j.credits?.balance ?? null;
      const cost = j.credits?.songPathCredits ?? null;
      if (balance != null && cost != null && balance >= cost) {
        const r = await fetch(`/api/projects/${projectId}/unlock-with-credits`, {
          method: "POST",
          credentials: "same-origin",
        });
        if (r.ok) {
          setSongUnlocked(true);
          setPayNotice(`Unlocked with ${cost} AP credits for this song.`);
          return true;
        }
      }
    } catch {
      /* ignore — fall back to the paywall */
    }
    return false;
  }

  /** Most recent PRODUCE_SONG job seen on load (reused by the Produce button). */
  const latestProduceJobRef = useRef<LatestProduceJob | null>(null);
  // On Console load: read the latest produce job and, if the unlock modal was open for that
  // finished job before a refresh, reopen it (same panel/props as right after produce).
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    void (async () => {
      const latest = await fetchLatestProduceJob(projectId);
      if (cancelled) return;
      latestProduceJobRef.current = latest;
      const flagged = readProduceModalFlag(projectId);
      if (!flagged) return;
      if (
        !latest ||
        latest.jobId !== flagged ||
        !isProduceJobDone(latest.status) ||
        !latest.masterUrl
      ) {
        clearProduceModalFlag(projectId);
        return;
      }
      // A produce started in this tab meanwhile wins over the restore.
      if (produceJobIdRef.current && produceJobIdRef.current !== flagged) return;
      produceJobIdRef.current = latest.jobId;
      setProduceJobId(latest.jobId);
      setMasterUrl(latest.masterUrl);
      setMasterJobId(latest.jobId);
      setProduceStage("complete");
      setProduceProgress(100);
      setProduceError(null);
      setProduceUi("complete");
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  const producePollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const produceStartedAtRef = useRef(0);
  /** Last time server progress/stage changed — used to detect dead jobs */
  const produceLastChangeRef = useRef<{ at: number; progress: number; stage: string; status: string; beat?: string }>({
    at: 0,
    progress: -1,
    stage: "",
    status: "",
  });

  const produceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Client-side hard stop so produce UI cannot hang forever */
  const PRODUCE_CLIENT_TIMEOUT_MS = 120 * 60 * 1000;
  const produceActiveRef = useRef(false);
  const masterAudioRef = useRef<HTMLAudioElement | null>(null);
  const [masterPlaying, setMasterPlaying] = useState(false);
  const [masterTime, setMasterTime] = useState(0);
  const [masterDur, setMasterDur] = useState(0);



  const [addTitle, setAddTitle] = useState("");
  const [addType, setAddType] = useState("custom");
  const [addBusy, setAddBusy] = useState(false);
  const addFileRef = useRef<HTMLInputElement | null>(null);

  const [savingId, setSavingId] = useState<string | null>(null);
  /** Per-track busy overlay — FX / save / upload progress on the lane, not the header */
  const [trackBusy, setTrackBusy] = useState<Record<string, string>>({});
  const markTrackBusy = React.useCallback((id: string, label: string) => {
    setTrackBusy((prev) => ({ ...prev, [id]: label }));
  }, []);
  const clearTrackBusy = React.useCallback((id: string) => {
    setTrackBusy((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);
  const [stackMenuId, setStackMenuId] = useState<string | null>(null);
  /** Suno-style ⋮ overflow menu — fixed so it is not clipped by track rows */
  const [trackMenu, setTrackMenu] = useState<{
    trackId: string;
    x: number;
    y: number;
  } | null>(null);
  const dragRef = useRef<{
    id: string;
    mode: "move" | "trim-start" | "trim-end";
    originX: number;
    originStart: number;
    originEnd: number;
    originOffset: number;
    lastStart: number;
    lastEnd: number;
    lastOffset: number;
  } | null>(null);

  async function runDawAction(action: DawAction) {
    switch (action.type) {
      case "mute":
        setMuted((m) => {
          const next = { ...m, [action.trackId]: action.value };
          mutedRef.current = next;
          queueMicrotask(() => applyGains(undefined, true));
          return next;
        });
        break;
      case "solo": {
        const soloTrackId = action.trackId;
        if (soloTrackId == null) {
          soloIdsRef.current = {};
          setSoloIds({});
          soloIdRef.current = null;
          setSoloId(null);
          queueMicrotask(() => applyGains(undefined, true));
          break;
        }
        setSoloIds((prev) => {
          const next = { ...prev, [soloTrackId]: true };
          soloIdsRef.current = next;
          soloIdRef.current = soloTrackId;
          setSoloId(soloTrackId);
          queueMicrotask(() => applyGains(undefined, true));
          return next;
        });
        break;
      }
      case "pan":
        setPan(action.trackId, action.value, true);
        break;
      case "gain": {
        setFxById((prev) => {
          const cur = prev[action.trackId] || { ...DEFAULT_TRACK_FX };
          const next = {
            ...cur,
            gainDb: Math.max(-12, Math.min(12, (Number(cur.gainDb) || 0) + action.deltaDb)),
          };
          void persistFx(action.trackId, next);
          return { ...prev, [action.trackId]: next };
        });
        break;
      }
      case "fx": {
        setFxById((prev) => {
          const cur = prev[action.trackId] || { ...DEFAULT_TRACK_FX };
          const raw = Number((cur as Record<string, number>)[action.key]) || 0;
          let nextVal = raw + action.delta;
          if (
            action.key === "eqLowDb" ||
            action.key === "eqMidDb" ||
            action.key === "eqHighDb"
          ) {
            nextVal = Math.max(-12, Math.min(12, nextVal));
          } else {
            // 0–1 FX amounts (HPF/LPF use fx_set with absolute Hz, not delta keys)
            nextVal = Math.max(0, Math.min(1, nextVal));
          }
          const next = { ...cur, [action.key]: nextVal } as TrackFx;
          void persistFx(action.trackId, next);
          return { ...prev, [action.trackId]: next };
        });
        break;
      }
      case "fx_set": {
        setFxById((prev) => {
          const cur = prev[action.trackId] || { ...DEFAULT_TRACK_FX };
          const next = { ...cur, ...action.patch } as TrackFx;
          void persistFx(action.trackId, next);
          setFxRackById((r) => ({
            ...r,
            [action.trackId]: Array.from(
              new Set([...(r[action.trackId] || []), ...rackFromFx(next)])
            ),
          }));
          return { ...prev, [action.trackId]: next };
        });
        break;
      }
      case "fx_preset": {
        setFxById((prev) => {
          const cur = prev[action.trackId] || { ...DEFAULT_TRACK_FX };
          const next = applyFxPreset(cur as never, action.presetId) as TrackFx;
          void persistFx(action.trackId, next);
          return { ...prev, [action.trackId]: next };
        });
        break;
      }
      case "automation_ramp": {
        const next = applyLinearRamp(
          automationDocRef.current,
          action.trackId,
          action.param,
          action.startMs,
          action.endMs,
          action.startValue,
          action.endValue
        );
        void persistAutomation(next);
        break;
      }
      case "automation_clear": {
        const next = clearLane(automationDocRef.current, action.trackId, action.param);
        void persistAutomation(next);
        break;
      }
      case "select":
        setSelectedTrackId(action.trackId);
        break;
      case "arm":
        setArmedTrackId(action.trackId);
        setSelectedTrackId(action.trackId);
        break;
      case "play":
        if (!playing) void startPlayback(playheadMs);
        break;
      case "pause":
        if (playing) togglePlay();
        break;
      case "seek":
        seekTo(action.ms);
        break;
      case "expand":
        setExpandedId(action.trackId);
        setSelectedTrackId(action.trackId);
        break;
      case "open_fx":
        setSelectedTrackId(action.trackId);
        setExpandedId(action.trackId);
        setFxOpenId(action.trackId);
        break;
      case "choir": {
        setSelectedTrackId(action.trackId);
        setExpandedId(action.trackId);
        await makeChoir(action.trackId, action.mode, { confirm: false });
        break;
      }
      case "rename": {
        if (action.trackId === "beat") break;
        const next = action.title.trim().slice(0, 80);
        if (!next) break;
        setSelectedTrackId(action.trackId);
        setLayers((list) =>
          list.map((l) => (l.id === action.trackId ? { ...l, label: next } : l))
        );
        await persistLayer(action.trackId, { title: next });
        break;
      }
      case "color": {
        const hex = action.color;
        if (action.trackId === "all") {
          const ids = layers
            .filter((l) => l.id !== "beat")
            .map((l) => l.id);
          setColorById((prev) => {
            const next = { ...prev };
            for (const id of ids) next[id] = hex;
            return next;
          });
          setLayers((list) =>
            list.map((l) => (l.id === "beat" ? l : { ...l, color: hex }))
          );
          await Promise.all(ids.map((id) => persistColor(id, hex)));
        } else if (action.trackId !== "beat") {
          setSelectedTrackId(action.trackId);
          setLayers((list) =>
            list.map((l) => (l.id === action.trackId ? { ...l, color: hex } : l))
          );
          await persistColor(action.trackId, hex);
        }
        break;
      }
      default:
        break;
    }
  }

  async function submitTrackPrompt() {
    if (!projectId || !trackPrompt.trim() || trackPromptBusy) return;
    const promptText = trackPrompt.trim();
    setPromptBarOpen(true);
    setTrackPromptBusy(true);
    setApPhase(0);
    setApLastResult(null);
    setEditMsg(null);
    setApSummary(null);
    setApSteps([{ label: "Reading your direction…", done: false, active: true }]);

    try {
      const plan = parseConsoleCommands({
        prompt: promptText,
        tracks: tracks.map((t) => ({
          id: t.id,
          label: t.label,
          kind: t.kind,
          hasAudio: Boolean(t.url),
        })),
        sections: sections.map((s) => ({
          id: s.id,
          label: s.label,
          startMs: s.startMs,
          endMs: s.endMs,
        })),
        selectedTrackId,
        playheadMs,
      });

      // Auto-scope first matched track in UI
      if (plan.matchedTrackIds[0]) {
        setSelectedTrackId(plan.matchedTrackIds[0]);
      }

      const stepList: { label: string; done: boolean; active: boolean }[] = [
        { label: "Reading your direction…", done: true, active: false },
      ];

      // Production Direction → next Produce (Prompt = direction, Produce = render)
      const parsedDir = parseProductionDirection(promptText);
      if (parsedDir.matched.length > 0 || (parsedDir.confidence || 0) >= 0.4) {
        const merged = mergeProductionDirection(productionDirection, parsedDir.direction);
        setProductionDirection(merged);
        setDirectionNote(parsedDir.plainSummary);
        stepList.push({
          label: parsedDir.plainSummary || "Production direction updated",
          done: true,
          active: false,
        });
        setApSteps([...stepList]);
        setApSummary(parsedDir.plainSummary);
        try {
          await fetch(`/api/projects/${projectId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ production_direction: merged }),
          });
        } catch {
          /* session still holds direction */
        }
      }

      // Execute local DAW actions with staged visuals
      if (plan.actions.length) {
        for (let i = 0; i < plan.actions.length; i++) {
          const a = plan.actions[i];
          stepList.push({ label: a.label, done: false, active: true });
          setApSteps([...stepList]);
          await new Promise((r) => setTimeout(r, 280));
          await runDawAction(a);
          stepList[stepList.length - 1] = { label: a.label, done: true, active: false };
          setApSteps([...stepList]);
        }
        setApSummary(plan.summary);
      }

      // Server path for offline take/master processing
      if (plan.needsServer) {
        // Prefer the track this prompt names/tags. setSelectedTrackId() above has not
        // re-rendered yet, so `selectedTrackId` here can still be the previous track.
        const trackScope =
          plan.matchedTrackIds[0] && plan.matchedTrackIds[0] !== "beat"
            ? plan.matchedTrackIds[0]
            : selectedTrackId && selectedTrackId !== "beat"
              ? selectedTrackId
              : null;

        if (trackScope) {
          const tr = tracks.find((x) => x.id === trackScope);
          if (tr && !tr.url) {
            // Local actions may have succeeded; only block server if no take
            if (!plan.actions.length) {
              setApLastResult("err");
              setEditMsg("Record or upload a take first.");
              setApSteps((s) => [
                ...s.map((x) => ({ ...x, active: false, done: true })),
                { label: "Need a take on this track", done: true, active: false },
              ]);
              return;
            }
          } else {
            stepList.push({ label: "Processing take with AP engine…", done: false, active: true });
            setApSteps([...stepList]);
            const res = await fetch(`/api/projects/${projectId}/tweak`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                prompt: promptText,
                task_id: trackScope,
                track_id: trackScope,
                scope: "track",
                playbackMs: playheadMs,
              }),
            });
            const j = await res.json().catch(() => ({})) as ApiJson;
            if (!res.ok) {
              setApLastResult("err");
              setEditMsg(
                typeof j.error === "string"
                  ? j.error
                  : typeof j.message === "string"
                    ? j.message
                    : "AP engine could not process the take"
              );
              stepList[stepList.length - 1] = {
                label: "Engine pass failed",
                done: true,
                active: false,
              };
              setApSteps([...stepList]);
            } else if (j.needsClarification || j.needsVariationPick) {
              setApLastResult("err");
              setEditMsg(
                typeof j.message === "string"
                  ? j.message
                  : typeof j.plain === "string"
                    ? j.plain
                    : "Be more specific — e.g. “warmer lead” or “mute the beat”"
              );
              stepList[stepList.length - 1] = {
                label: "Need a clearer direction",
                done: true,
                active: false,
              };
              setApSteps([...stepList]);
            } else {
              stepList[stepList.length - 1] = {
                label:
                  typeof j.plain === "string"
                    ? j.plain
                    : typeof j.summary === "string"
                      ? j.summary
                      : "Take updated",
                done: true,
                active: false,
              };
              setApSteps([...stepList]);
              setApLastResult("ok");
              onLayersChanged?.();
              onOpenTweak?.();
            }
          }
        } else if (!tweaksEnabled) {
          if (!plan.actions.length) {
            setApLastResult("err");
            setEditMsg(tweaksGateMessage);
            return;
          }
        } else {
          stepList.push({ label: "Applying song-wide direction…", done: false, active: true });
          setApSteps([...stepList]);
          const res = await fetch(`/api/projects/${projectId}/tweak`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              prompt: promptText,
              scope: "song",
              playbackMs: playheadMs,
            }),
          });
          const j = await res.json().catch(() => ({})) as ApiJson;
          if (!res.ok) {
            setApLastResult("err");
            setEditMsg(
              typeof j.error === "string"
                ? j.error
                : typeof j.message === "string"
                  ? j.message
                  : "Song direction failed"
            );
            stepList[stepList.length - 1] = {
              label: "Song pass failed",
              done: true,
              active: false,
            };
            setApSteps([...stepList]);
          } else {
            stepList[stepList.length - 1] = {
              label:
                typeof j.plain === "string"
                  ? j.plain
                  : typeof j.summary === "string"
                    ? j.summary
                    : "Song direction applied",
              done: true,
              active: false,
            };
            setApSteps([...stepList]);
            setApLastResult("ok");
            onLayersChanged?.();
            onOpenTweak?.();
          }
        }
      } else if (plan.actions.length) {
        setApLastResult("ok");
        setEditMsg(plan.summary);
      } else {
        setApLastResult("err");
        setEditMsg(
          "Try a DAW direction — e.g. “solo lead”, “pan harmony left”, “more reverb”, “go to chorus”."
        );
      }

      if (plan.actions.length || plan.needsServer) {
        setTrackPrompt("");
      }
    } catch {
      setApLastResult("err");
      setEditMsg("Network error — check connection and try again");
    } finally {
      setTrackPromptBusy(false);
      setApSteps((s) => s.map((x) => ({ ...x, active: false, done: true })));
    }
  }

  // Suno-style status line while AP works
  useEffect(() => {
    if (!trackPromptBusy) return;
    setApPhase(0);
    const id = window.setInterval(() => {
      setApPhase((p) => p + 1);
    }, 2200);
    return () => window.clearInterval(id);
  }, [trackPromptBusy]);

  async function persistColor(id: string, color: string) {
    setColorById((prev) => ({ ...prev, [id]: color }));
    setColorPickerId(null);
    if (isTrackLocked(id)) return;
    setSavingId(id);
    try {
      const res = await fetch(`/api/recording-tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track_color: color }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as ApiJson;
        setEditMsg(typeof j.error === "string" ? j.error : "Could not save color");
      } else {
        onLayersChanged?.();
      }
    } catch {
      setEditMsg("Network error saving color");
    } finally {
      setSavingId(null);
    }
  }


  // Load project-level FX automation
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}`);
        const j = await res.json().catch(() => ({})) as ApiJson;
        if (cancelled || !res.ok) return;
        const meta = j.project?.metadata || j.metadata || {};
        const doc = parseFxAutomation(meta.fx_automation);
        setAutomationDoc(doc);
        automationDocRef.current = doc;
      } catch {
        /* keep empty */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId]);


  async function persistAutomation(doc: FxAutomationDoc) {
    setAutomationDoc(doc);
    automationDocRef.current = doc;
    if (!projectId) return;
    try {
      await fetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ metadata: { fx_automation: doc } }),
      });
    } catch {
      setEditMsg("Could not save automation");
    }
  }

  function applyMixProposal(proposal: MixProposal) {
    const snapshot: Record<string, TrackFx> = {};
    for (const tr of tracks) {
      snapshot[tr.id] = { ...(fxByIdRef.current[tr.id] || DEFAULT_TRACK_FX) };
    }
    setMixUndoStack((s) => [...s.slice(-4), snapshot]);
    for (const ch of proposal.changes) {
      const cur = { ...(fxByIdRef.current[ch.trackId] || DEFAULT_TRACK_FX) };
      const next = { ...cur, ...ch.fx } as TrackFx;
      next.gainDb = Math.max(-12, Math.min(12, Number(next.gainDb) || 0));
      next.pan = Math.max(-1, Math.min(1, Number(next.pan) || 0));
      fxByIdRef.current = { ...fxByIdRef.current, [ch.trackId]: next };
      setFxById((prev) => ({ ...prev, [ch.trackId]: next }));
      const graph = fxGraphRef.current.get(ch.trackId);
      if (graph) {
        let audible = true;
        try {
          const kind = tracks.find((x) => x.id === ch.trackId)?.kind || "vocal";
          audible = isAudible(ch.trackId, kind);
        } catch {
          audible = true;
        }
        graph.apply(trackFxToLiveParams(next as unknown as Record<string, number>), audible);
      }
      void persistFx(ch.trackId, next);
    }
    setEditMsg("AP mix applied — adjust any fader or Undo mix in Mixer.");
  }

  function undoLastMix() {
    setMixUndoStack((stack) => {
      if (!stack.length) return stack;
      const prev = stack[stack.length - 1];
      for (const [id, fx] of Object.entries(prev)) {
        fxByIdRef.current = { ...fxByIdRef.current, [id]: fx };
        setFxById((p) => ({ ...p, [id]: fx }));
        const graph = fxGraphRef.current.get(id);
        if (graph) {
          let audible = true;
          try {
            const kind = tracks.find((x) => x.id === id)?.kind || "vocal";
            audible = isAudible(id, kind);
          } catch {
            audible = true;
          }
          graph.apply(trackFxToLiveParams(fx as unknown as Record<string, number>), audible);
        }
        void persistFx(id, fx);
      }
      setEditMsg("Previous mix restored.");
      return stack.slice(0, -1);
    });
  }

  function patchAutoTune(
    trackId: string,
    patch: { autoTuneEnabled?: number; autoTuneAmount?: number; autoTuneMode?: number }
  ) {
    const cur = { ...(fxByIdRef.current[trackId] || DEFAULT_TRACK_FX) };
    const next = { ...cur, ...patch } as TrackFx;
    fxByIdRef.current = { ...fxByIdRef.current, [trackId]: next };
    setFxById((p) => ({ ...p, [trackId]: next }));
    void persistFx(trackId, next);
  }

  async function quickCleanNoise(trackId: string) {
    const cur = { ...(fxByIdRef.current[trackId] || DEFAULT_TRACK_FX) };
    const next = {
      ...cur,
      noiseReduce: Math.max(cur.noiseReduce, 0.55),
      gate: Math.max(cur.gate, 0.16),
      highPassHz: Math.max(cur.highPassHz, 70),
    };
    fxByIdRef.current = { ...fxByIdRef.current, [trackId]: next };
    setFxById((prev) => ({ ...prev, [trackId]: next }));
    void persistFx(trackId, next);
    if (playingRef.current) void startPlayback(playheadMsRef.current);
    setEditMsg("Noise cleanup on — rumble, room noise and quiet gaps are reduced");
  }

  async function persistFx(id: string, fx: TrackFx) {

    fxByIdRef.current = { ...fxByIdRef.current, [id]: fx };
    setFxById((prev) => ({ ...prev, [id]: fx }));
    // Pending duplicate: keep the FX locally; the copy inherits the source FX once created.
    if (isTrackLocked(id)) return;
    markTrackBusy(id, "Applying effects…");
    setSavingId(id);
    try {
      // Beat is not a recording_task — store on project.metadata.beat_track_fx
      if (id === "beat") {
        if (!projectId) {
          clearTrackBusy(id);
          setSavingId(null);
          return;
        }
        const res = await fetch(`/api/projects/${projectId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ metadata: { beat_track_fx: fx } }),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({})) as ApiJson;
          setEditMsg(typeof j.error === "string" ? j.error : "Could not save beat volume");
        }
        return;
      }
      const res = await fetch(`/api/recording-tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track_fx: fx }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as ApiJson;
        setEditMsg(typeof j.error === "string" ? j.error : "Could not save FX");
      }
      // Do not call onLayersChanged here — parent refresh can race and overwrite
      // local noiseReduce/phraseCleanup before the PATCH is visible on the next fetch.
    } catch {
      setEditMsg("Network error saving FX");
    } finally {
      clearTrackBusy(id);
      setSavingId(null);
    }
  }

  async function persistLayer(
    id: string,
    patch: {
      start_ms?: number;
      end_ms?: number;
      status?: string;
      title?: string;
      selected_in_plan?: boolean;
      active?: boolean;
    }
  ) {
    markTrackBusy(id, "Updating track…");
    if (isTrackLocked(id)) {
      clearTrackBusy(id);
      showLockedMsg();
      return false;
    }
    setSavingId(id);
    setEditMsg(null);
    try {
      const res = await fetch(`/api/recording-tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as ApiJson;
        setEditMsg(typeof j.error === "string" ? j.error : "Could not save edit");
        return false;
      }
      onLayersChanged?.();
      return true;
    } catch {
      setEditMsg("Network error saving edit");
      return false;
    } finally {
      clearTrackBusy(id);
      setSavingId(null);
    }
  }

  function updateLocalLayer(
    id: string,
    startMs: number,
    endMs: number,
    offsetMs?: number
  ) {
    const sep = id.indexOf("::");
    const layerId = sep >= 0 ? id.slice(0, sep) : id;
    const clipId = sep >= 0 ? id.slice(sep + 2) : null;
    setLayers((prev) =>
      prev.map((l) => {
        if (l.id !== layerId) return l;
        if (!clipId || !l.clips || l.clips.length === 0) {
          return {
            ...l,
            startMs,
            endMs,
            mediaOffsetMs:
              offsetMs != null ? Math.max(0, offsetMs) : l.mediaOffsetMs || 0,
          };
        }
        const clips = l.clips.map((c) =>
          c.id === clipId
            ? {
                ...c,
                startMs,
                endMs,
                offsetMs:
                  offsetMs != null ? Math.max(0, offsetMs) : c.offsetMs || 0,
              }
            : c
        );
        return {
          ...l,
          clips,
          startMs: Math.min(...clips.map((c) => c.startMs)),
          endMs: Math.max(...clips.map((c) => c.endMs)),
        };
      })
    );
  }

  /** Decoded length (ms) of the first of these sources that is known; null if none. */
  function sourceAudioMs(
    urls: Array<string | null | undefined>,
    ids: Array<string | null | undefined>
  ): number | null {
    for (const u of urls) {
      if (!u) continue;
      const buf = bufferCache.get(u);
      if (buf && buf.duration > 0.05) return Math.round(buf.duration * 1000);
    }
    for (const id of ids) {
      if (!id) continue;
      const d = durationById[id];
      if (typeof d === "number" && d > 50) return Math.round(d);
    }
    return null;
  }

  /** Length of the audio behind a clip (ms), when it is decoded; null if unknown. */
  function resolveClipAudioMs(id: string): number | null {
    const sep = id.indexOf("::");
    const layerId = sep >= 0 ? id.slice(0, sep) : id;
    const clipId = sep >= 0 ? id.slice(sep + 2) : null;
    const layer = layersRef.current.find((l) => l.id === layerId);
    if (!layer) return null;
    const clip = clipId && layer.clips?.length ? layer.clips.find((x) => x.id === clipId) : null;
    const recId = clip ? clip.recordingId : layer.recordingId;
    const urls = [
      recId ? `/api/recordings/${recId}/audio` : null,
      clip ? clip.audioUrl : layer.audioUrl,
      clip ? null : `/api/recording-tasks/${layer.id}/audio`,
    ];
    for (const u of urls) {
      if (!u) continue;
      const buf = bufferCache.get(u);
      if (buf && buf.duration > 0.05) return Math.round(buf.duration * 1000);
    }
    return null;
  }

  function resolveClipOffset(id: string): number {
    const sep = id.indexOf("::");
    const layerId = sep >= 0 ? id.slice(0, sep) : id;
    const clipId = sep >= 0 ? id.slice(sep + 2) : null;
    // Live layers (not the render snapshot) so back-to-back trims start from the latest crop.
    const layer = layersRef.current.find((l) => l.id === layerId);
    if (!layer) return 0;
    if (clipId && layer.clips?.length) {
      const c = layer.clips.find((x) => x.id === clipId);
      return Math.max(0, Number(c?.offsetMs) || 0);
    }
    return Math.max(0, Number(layer.mediaOffsetMs) || 0);
  }

  function onClipPointerDown(
    e: React.PointerEvent,
    id: string,
    mode: "move" | "trim-start" | "trim-end",
    startMs: number,
    endMs: number
  ) {
    if (id === "beat") return;
    {
      const sepLock = id.indexOf("::");
      const lockLayerId = sepLock >= 0 ? id.slice(0, sepLock) : id;
      if (isTrackLocked(lockLayerId) || (sepLock >= 0 && isClipLocked(id.slice(sepLock + 2)))) {
        e.stopPropagation();
        e.preventDefault();
        showLockedMsg();
        return;
      }
    }
    setClipToolsOpen(false);
    clipTouchStartRef.current = e.pointerType === "touch" && mode === "move" ? { id, x: e.clientX, y: e.clientY } : null;
    clipGuidanceTapRef.current = mode === "move" ? { id, x: e.clientX, y: e.clientY } : null;
    e.stopPropagation();
    e.preventDefault();
    const originOffset = resolveClipOffset(id);
    const audioMs = mode === "move" ? null : resolveClipAudioMs(id);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* */
    }
    dragRef.current = {
      id,
      mode,
      originX: e.clientX,
      originStart: startMs,
      originEnd: endMs,
      originOffset,
      lastStart: startMs,
      lastEnd: endMs,
      lastOffset: originOffset,
    };

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dxMs = ((ev.clientX - d.originX) / pxPerSec) * 1000;
      const minLen = 200;
      let start = d.originStart;
      let end = d.originEnd;
      let offset = d.originOffset;
      if (d.mode === "move") {
        const dur = Math.max(minLen, d.originEnd - d.originStart);
        start = Math.max(0, d.originStart + dxMs);
        end = start + dur;
        // Move keeps the same audio region
        offset = d.originOffset;
      } else if (d.mode === "trim-start") {
        // Voice Memo: drag left edge — crop into audio, keep right edge fixed.
        // Can't open further left than the first sample (that used to slide the whole
        // recording earlier instead of trimming).
        const minStart = Math.max(0, d.originStart - d.originOffset);
        const nextStart = Math.max(
          minStart,
          Math.min(d.originEnd - minLen, d.originStart + dxMs)
        );
        offset = Math.max(0, d.originOffset + (nextStart - d.originStart));
        start = nextStart;
        end = d.originEnd;
      } else {
        // Trim end — shorten, or reopen up to the end of the recording (never into silence)
        const audioEnd =
          audioMs != null
            ? Math.max(d.originEnd, d.originStart + Math.max(minLen, audioMs - d.originOffset))
            : Number.POSITIVE_INFINITY;
        end = Math.min(audioEnd, Math.max(d.originStart + minLen, d.originEnd + dxMs));
        start = d.originStart;
        offset = d.originOffset;
      }
      const s = Math.round(start);
      const en = Math.round(end);
      const off = Math.round(offset);
      d.lastStart = s;
      d.lastEnd = en;
      d.lastOffset = off;
      updateLocalLayer(d.id, s, en, off);
    };
    const onUp = (event: PointerEvent) => {
      const guidanceTap = clipGuidanceTapRef.current;
      clipGuidanceTapRef.current = null;
      if (
        guidanceTap &&
        event.type === "pointerup" &&
        isClipTap(guidanceTap, { x: event.clientX, y: event.clientY })
      ) {
        // A tap (not a drag) on a clip asks for that track's guidance.
        noteGuidanceTrackClick(guidanceTap.id.split("::")[0]);
      }
      const start = clipTouchStartRef.current;
      clipTouchStartRef.current = null;
      if (start && event.type === "pointerup" && isClipTap(start, { x: event.clientX, y: event.clientY })) {
        const tap = { id: start.id, at: Date.now(), x: event.clientX, y: event.clientY };
        if (isClipDoubleTap(lastClipTapRef.current, tap)) { setClipToolsOpen(true); lastClipTapRef.current = null; }
        else lastClipTapRef.current = tap;
      } else lastClipTapRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      onClipPointerUp();
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function onClipPointerMove(_e: React.PointerEvent) {
    // Window-level listeners handle drag (more reliable on iOS)
  }

  function onClipPointerUp() {
    const d = dragRef.current;
    if (!d || d.id === "beat") {
      dragRef.current = null;
      return;
    }
    const { id, lastStart, lastEnd, lastOffset, originStart, originEnd, originOffset } = d;
    dragRef.current = null;
    if (
      lastStart !== originStart ||
      lastEnd !== originEnd ||
      lastOffset !== originOffset
    ) {
      pushConsoleHistory({
        kind: "layer-geo",
        label: d.mode === "move" ? "Move clip" : "Crop clip",
        id,
        before: { startMs: originStart, endMs: originEnd, offsetMs: originOffset },
        after: { startMs: lastStart, endMs: lastEnd, offsetMs: lastOffset },
      });
    }
    // A tap that only SELECTS a clip is not an edit: do not queue a layout save. That save
    // carried the full pre-delete layout and raced the Delete that follows a tap (both PATCHes
    // read the same metadata; the tap-save wrote last and put the deleted half back).
    if (lastStart === originStart && lastEnd === originEnd && lastOffset === originOffset) return;
    persistClipGeometry(id, lastStart, lastEnd, lastOffset);
  }

  /**
   * Save one clip's position/crop. `id` is a track id, or "trackId::clipId" for a clip in a
   * track's clip list. Always PATCHes the TRACK (never the "::" key, which is not a task id).
   * offsetMs undefined = keep the current crop.
   */
  function persistClipGeometry(id: string, startMs: number, endMs: number, offsetMs?: number) {
    const sep = id.indexOf("::");
    const layerId = sep >= 0 ? id.slice(0, sep) : id;
    const clipId = sep >= 0 ? id.slice(sep + 2) : null;
    if (!layerId || layerId === "beat") return;
    const layer = layersRef.current.find((l) => l.id === layerId);
    if (clipId && layer?.clips && layer.clips.length > 0) {
      const remap = clipIdRemapRef.current;
      const clips = layer.clips.map((c) => {
        const saved = remap.get(c.id);
        const base = saved
          ? { ...c, id: saved.id, audioUrl: saved.audioUrl, recordingId: saved.recordingId }
          : c;
        return c.id === clipId || base.id === clipId
          ? { ...base, startMs, endMs, offsetMs: offsetMs != null ? Math.max(0, offsetMs) : base.offsetMs || 0 }
          : base;
      });
      void saveClipGeometry(layerId, {
        start_ms: Math.min(...clips.map((c) => c.startMs)),
        end_ms: Math.max(...clips.map((c) => c.endMs)),
        console_clips: clips.map((c) => ({
          id: c.id,
          start_ms: c.startMs,
          end_ms: c.endMs,
          recording_id: c.recordingId || null,
          offset_ms: c.offsetMs || 0,
        })),
      });
    } else if (clipId) {
      // The clip list is gone (e.g. a later structural undo): nothing to save for this clip.
      return;
    } else {
      void saveClipGeometry(layerId, {
        start_ms: startMs,
        end_ms: endMs,
        ...(offsetMs != null ? { metadata: { media_offset_ms: Math.max(0, offsetMs) } } : {}),
      });
    }
  }

  /** Save a moved/cropped clip. Saves for the same clip run in order (an old retry can't
   *  overwrite a newer edit); transient failures retry up to 3 times. */
  const clipSaveChainRef = useRef<Map<string, Promise<unknown>>>(new Map());
  // DAW keyboard shortcuts for the selected vocal track: S split, D duplicate, Q snap, Delete delete
  // (Backspace is never destructive; shortcuts ignore focused controls/modals)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shouldIgnoreConsoleShortcut(e)) return;
      // Cmd/Ctrl+C copies the selected clip, Cmd/Ctrl+V pastes it at the playhead on the selected track.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const kc = e.key.toLowerCase();
        if (kc === "c" || kc === "v") {
          const selTr = tracks.find((x) => x.id === selectedTrackId);
          if (!selTr || selTr.kind !== "vocal" || selTr.id === "beat") return;
          if (kc === "c") {
            // Never hijack copying selected page text.
            const textSel = typeof window !== "undefined" ? window.getSelection?.() : null;
            if (textSel && !textSel.isCollapsed && textSel.toString().trim()) return;
            if (copySelectedClip(selTr.id)) e.preventDefault();
          } else if (clipClipboard) {
            e.preventDefault();
            void pasteClipAtPlayhead(selTr.id);
          }
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const sel = tracks.find((x) => x.id === selectedTrackId);
      if (!sel || sel.kind !== "vocal" || sel.id === "beat") return;
      const k = e.key.toLowerCase();
      if (k === "s") void splitSelectedAtPlayhead(sel.id);
      else if (k === "d") void duplicateLayer(sel.id, { clipId: selectedClipId });
      else if (k === "q") void quantizeSelectedToBeat(1, sel.id);
      else if (k === "delete") void deleteSelectedClipOrRecording(sel.id);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  function saveClipGeometry(layerId: string, body: Record<string, unknown>) {
    const snapshot = JSON.stringify(body);
    const prev = clipSaveChainRef.current.get(layerId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(() => sendClipGeometry(layerId, snapshot));
    clipSaveChainRef.current.set(layerId, run);
    return run;
  }
  async function sendClipGeometry(layerId: string, rawPayload: string) {
    if (isTrackLocked(layerId)) return false;
    // Re-resolve local split ids at SEND time: a save queued while a split was uploading
    // captured "local-L/R" ids that now have real recording ids.
    let payload = rawPayload;
    try {
      const body = JSON.parse(rawPayload) as Record<string, unknown>;
      if (Array.isArray(body.console_clips)) {
        const clips = remapOutgoingClips(
          body.console_clips as Array<{ id: string; recording_id?: string | null }>
        );
        if (hasLocalClipIds(clips)) {
          // Halves still uploading: the split's own save (queued after the uploads) persists
          // the latest layout, so never write placeholder ids here.
          return true;
        }
        payload = JSON.stringify({ ...body, console_clips: clips });
      }
    } catch {
      /* not JSON — send as-is */
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`/api/recording-tasks/${layerId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: payload,
        });
        if (res.ok) return true;
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          const j = (await res.json().catch(() => ({}))) as ApiJson;
          setEditMsg(
            typeof j.error === "string" ? `Clip edit not saved: ${j.error}` : "Clip edit not saved"
          );
          return false;
        }
      } catch {
        /* network error — retry below */
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
    setEditMsg("Clip edit not saved — check your connection and try again");
    return false;
  }

  async function makeChoir(
    id: string,
    mode: "double" | "choir_light" | "choir_full" | "chorus_lift" = "choir_full",
    opts?: { confirm?: boolean }
  ): Promise<boolean> {
    if (!projectId || id === "beat") return false;
    if (isTrackLocked(id)) {
      showLockedMsg();
      return false;
    }
    // Plugin-style: one recorded take is enough. API resolves the take by task id
    // (and same-section lead fallback). Do not require pre-planned choir tasks.
    const labels: Record<string, string> = {
      double: "Add tight doubles from this vocal?",
      choir_light: "Add a light choir (doubles + high harmony)?",
      choir_full: "Turn this vocal into a full choir stack?",
      chorus_lift: "Lift this section (chorus-style doubles + high)?",
    };
    if (opts?.confirm !== false) {
      if (!window.confirm(labels[mode] || labels.choir_full)) return false;
    }
    setSavingId(id);
    setEditMsg("Building choir…");
    try {
      const layer = layers.find((l) => l.id === id);
      // Prefer client-decoded WAV (browser handles webm/opus; Vercel often cannot).
      // Fall back to server path if local decode fails (revoked blob URL, CORS, etc.).
      let res: Response | null = null;
      if (layer?.audioUrl) {
        try {
          let audioBuf: AudioBuffer | null =
            (layer.audioUrl && bufferCache.get(layer.audioUrl)) || null;
          if (!audioBuf) {
            const actx = new AudioContext();
            try {
              audioBuf = await decodeAudioUrl(actx, layer.audioUrl);
              if (audioBuf) bufferCache.set(layer.audioUrl, audioBuf);
            } finally {
              void actx.close().catch(() => undefined);
            }
          }
          if (audioBuf && audioBuf.length > 256) {
            const wavBlob = encodeWavBlob(audioBuf);
            const fd = new FormData();
            fd.append("mode", mode);
            if (layer.recordingId) fd.append("recording_id", layer.recordingId);
            fd.append("file", wavBlob, "lead.wav");
            res = await fetch(`/api/recording-tasks/${id}/choir`, {
              method: "POST",
              body: fd,
            });
          }
        } catch (clientErr) {
          console.warn("[choir] client WAV path failed, falling back to server", clientErr);
        }
      }
      if (!res) {
        res = await fetch(`/api/recording-tasks/${id}/choir`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            ...(layer?.recordingId ? { recording_id: layer.recordingId } : {}),
          }),
        });
      }
      const j = await res.json().catch(() => ({})) as ApiJson;
      if (!res.ok) {
        const hint =
          typeof j.error === "string"
            ? j.error
            : "Could not build choir";
        const det = j.details && typeof j.details === "object" ? j.details : null;
        const found =
          det && typeof (det as { recordings_found?: number }).recordings_found === "number"
            ? ` (${(det as { recordings_found: number }).recordings_found} takes in project)`
            : "";
        const reason =
          det && typeof (det as { reason?: string }).reason === "string"
            ? `: ${(det as { reason: string }).reason}`
            : typeof j.detail === "string"
              ? `: ${j.detail}`
              : "";
        const saveErrs = Array.isArray((det as { saveErrors?: string[] } | null)?.saveErrors)
          ? ` — ${(det as { saveErrors: string[] }).saveErrors.slice(0, 2).join("; ")}`
          : "";
        setEditMsg(
          hint === "Task not found"
            ? "Track not found — refresh Console and use a recorded vocal layer."
            : hint.startsWith("No vocal take")
              ? "No vocal take on this track — record or upload first, then Stack."
              : `${hint}${found}${reason}${saveErrs}`
        );
        return false;
      }
      const msg =
        typeof j.message === "string"
          ? j.message
          : mode === "choir_full"
            ? "Full choir stacked on this vocal — same section timeline."
            : "Choir layers added on this vocal.";
      setEditMsg(msg);
      setTimeout(() => setEditMsg(null), 5000);
      // Soft refresh so new harmony/double tracks appear with audio URLs
      onLayersChanged?.();
      // Second pass after a short delay — session-preview may lag one tick behind inserts
      setTimeout(() => onLayersChanged?.(), 800);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Network error building choir";
      setEditMsg(msg.includes("fetch") || msg.includes("Network") ? "Network error building choir" : msg);
      return false;
    } finally {
      setSavingId(null);
    }
    return true;
  }

  /**
   * Duplicate a track onto a new "(copy)" track. With `clipId` (a clip selected in the clip
   * tools / D key) only THAT clip is copied — duplicating one split half used to copy the whole
   * track, so the other half came along.
   */
  async function duplicateLayer(id: string, opts?: { clipId?: string | null }) {
    if (!projectId || id === "beat") return;
    if (isTrackLocked(id)) {
      showLockedMsg();
      return;
    }
    // Copy exactly what the user sees: let queued layout saves for the source (drag, delete,
    // split) land first, then send the visible clip layout so the server builds the copy from
    // it instead of a stale saved layout (which brought deleted split halves back).
    try {
      await (clipSaveChainRef.current.get(id) ?? Promise.resolve());
    } catch {
      /* a failed save already showed its own message */
    }
    const srcForLayout = layersRef.current.find((l) => l.id === id);
    const allVisibleClips =
      srcForLayout?.clips && srcForLayout.clips.length > 0 ? remapProducerClips(srcForLayout.clips) : null;
    // Selected clip only (match its saved id too, in case it was a split placeholder).
    const onlyClipId = opts?.clipId || null;
    const onlyClipSavedId = onlyClipId ? clipIdRemapRef.current.get(onlyClipId)?.id || null : null;
    const pickedOne =
      allVisibleClips && onlyClipId && allVisibleClips.length > 1
        ? allVisibleClips.filter((c) => c.id === onlyClipId || (onlyClipSavedId != null && c.id === onlyClipSavedId))
        : null;
    const visibleClips = pickedOne && pickedOne.length === 1 ? pickedOne : allVisibleClips;
    const copyingOneClip = Boolean(pickedOne && pickedOne.length === 1);
    if (visibleClips && visibleClips.some((c) => isLocalClipId(c.id) || isLocalClipId(c.recordingId))) {
      setEditMsg("This track's split is still saving. Try Duplicate again in a moment.");
      return;
    }
    const sourceClipsPayload = visibleClips
      ? visibleClips
          .filter((c) => Boolean(c.recordingId) && c.endMs > c.startMs)
          .map((c) => ({
            id: c.id,
            recording_id: c.recordingId as string,
            start_ms: Math.round(c.startMs),
            end_ms: Math.round(c.endMs),
            offset_ms: Math.max(0, Math.round(c.offsetMs || 0)),
          }))
      : null;
    // Optimistic copy: its own temporary track id and FRESH clip ids (never the source's
    // clip or recording ids), selected immediately and locked until the server returns the
    // new task id and its own recordings. Previously the selection stayed on the ORIGINAL
    // while the duplicate request was in flight, so "split the copy" split the original.
    const srcNow = layersRef.current.find((l) => l.id === id);
    const pendingId = `pending-dup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const pendingClips: ProducerClip[] = srcNow
      ? (copyingOneClip && visibleClips ? visibleClips : clipsForLayer(srcNow)).map((c, i) => ({
          ...c,
          id: `${pendingId}-c${i}`,
          recordingId: null,
        }))
      : [];
    pendingDupRef.current.add(pendingId);
    if (srcNow) {
      const pendingLayer: ProducerLayer = {
        ...srcNow,
        id: pendingId,
        sectionLabel: `${srcNow.sectionLabel || srcNow.label || "Track"} (copy)`,
        recordingId: null,
        clips: pendingClips.length > 0 ? pendingClips : undefined,
        mediaOffsetMs: pendingClips.length > 0 ? 0 : srcNow.mediaOffsetMs,
        uploadFailed: false,
        trackFx: srcNow.trackFx ? { ...srcNow.trackFx } : null,
      };
      setLayers((prev) => [...prev, pendingLayer]);
      markTrackBusy(pendingId, "Duplicating…");
      setSelectedTrackId(pendingId);
      setSelectedClipId(null);
    }
    setSavingId(id);
    setEditMsg(null);
    let swapped = false;
    try {
      const res = await fetch(`/api/projects/${projectId}/recording-tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          duplicate_from: id,
          ...(sourceClipsPayload && sourceClipsPayload.length > 0 ? { source_clips: sourceClipsPayload } : {}),
        }),
      });
      const j = await res.json().catch(() => ({})) as ApiJson;
      if (!res.ok) {
        setEditMsg(typeof j.error === "string" ? j.error : "Could not duplicate track");
        return;
      }
      const task = j.task as {
        id: string;
        type?: string;
        title?: string;
        start_ms?: number;
        end_ms?: number;
        status?: string;
      };
      if (!task?.id) {
        setEditMsg("Duplicate created but no id returned");
        return;
      }
      const src = layersRef.current.find((l) => l.id === id) || srcNow;
      // The server copies the takes onto the duplicate (new recording ids) and rebuilds
      // its clips with fresh ids. Use those so the copy never shares clip/take ids with
      // the original (shared ids made a split on the copy damage the original).
      const dupTakeIds = (Array.isArray(j.takes) ? (j.takes as Array<{ id?: unknown }>) : [])
        .map((t) => (typeof t?.id === "string" ? t.id : ""))
        .filter((v) => v.length > 0);
      const dupClips: ProducerClip[] = (
        Array.isArray(j.console_clips) ? (j.console_clips as Array<Record<string, unknown>>) : []
      )
        .filter((c) => typeof c.id === "string" && typeof c.recording_id === "string")
        .map((c) => ({
          id: String(c.id),
          startMs: Number(c.start_ms) || 0,
          endMs: Number(c.end_ms) || 0,
          recordingId: String(c.recording_id),
          audioUrl: `/api/recordings/${String(c.recording_id)}/audio`,
          offsetMs: Math.max(0, Number(c.offset_ms) || 0),
        }))
        .filter((c) => c.endMs > c.startMs);
      const dupRecordingId: string | null =
        dupClips[0]?.recordingId || dupTakeIds[dupTakeIds.length - 1] || null;
      const realLayer: ProducerLayer = {
          id: task.id,
          label: (task.type || src?.role || "custom").replace(/_/g, " "),
          role: task.type || src?.role || "custom",
          sectionLabel: task.title || `${src?.sectionLabel || src?.label || "Track"} (copy)`,
          startMs:
            dupClips.length > 0
              ? Math.min(...dupClips.map((c) => c.startMs))
              : Number.isFinite(Number(task.start_ms)) ? Number(task.start_ms) : (src?.startMs ?? 0),
          endMs:
            dupClips.length > 0
              ? Math.max(...dupClips.map((c) => c.endMs))
              : Number.isFinite(Number(task.end_ms)) ? Number(task.end_ms) : (src?.endMs ?? 8000),
          audioUrl: dupRecordingId ? `/api/recordings/${dupRecordingId}/audio` : src?.audioUrl || null,
          recordingId: dupRecordingId,
          clips: dupClips.length > 0 ? dupClips : undefined,
          mediaOffsetMs: dupClips.length > 0 ? 0 : src?.mediaOffsetMs,
          color: src?.color,
          trackFx: src?.trackFx ? { ...src.trackFx } : null,
      };
      // Replace the pending copy in place (or append it if a parent reload dropped it).
      setLayers((prev) => {
        const idx = prev.findIndex((l) => l.id === pendingId);
        const rest = prev.filter((l) => l.id !== pendingId && l.id !== realLayer.id);
        if (idx < 0) return [...rest, realLayer];
        rest.splice(Math.min(idx, rest.length), 0, realLayer);
        return rest;
      });
      swapped = true;
      setSelectedTrackId((cur) => (cur === pendingId || cur === id ? task.id : cur));
      setArmedTrackId((cur) => (cur === pendingId ? task.id : cur));
      setSelectedClipId((cur) => (cur && cur.startsWith(pendingId) ? null : cur));
      if (src?.color) {
        setColorById((prev) => ({ ...prev, [task.id]: src.color! }));
        void fetch(`/api/recording-tasks/${task.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ track_color: src.color }),
        }).catch(() => null);
      }
      if (src?.trackFx) {
        void persistFx(task.id, { ...DEFAULT_TRACK_FX, ...src.trackFx });
      }
      onLayersChanged?.();
    } catch {
      setEditMsg("Network error duplicating track");
    } finally {
      pendingDupRef.current.delete(pendingId);
      clearTrackBusy(pendingId);
      if (!swapped) {
        // Duplicate failed: drop the optimistic copy and give the selection back to the source.
        setLayers((prev) => prev.filter((l) => l.id !== pendingId));
        setSelectedTrackId((cur) => (cur === pendingId ? id : cur));
        setArmedTrackId((cur) => (cur === pendingId ? null : cur));
      }
      setSavingId(null);
    }
  }

  function beginRenameTrack(tr: { id: string; label: string; kind: string }) {
    if (tr.kind !== "vocal" || tr.id === "beat") return;
    setRenamingTrackId(tr.id);
    setRenameDraft(tr.label || "");
    setSelectedTrackId(tr.id);
  }

  async function commitRenameTrack() {
    const id = renamingTrackId;
    if (!id) return;
    const next = renameDraft.trim().slice(0, 80);
    setRenamingTrackId(null);
    if (!next) return;
    const prev = layers.find((l) => l.id === id);
    if (prev && prev.label === next) return;
    setRenameBusy(true);
    setEditMsg(null);
    // Optimistic UI
    setLayers((list) => list.map((l) => (l.id === id ? { ...l, label: next } : l)));
    try {
      const ok = await persistLayer(id, { title: next });
      if (!ok) {
        // revert via parent soft reload
        onLayersChanged?.();
      } else {
        setEditMsg(`Renamed to “${next}”`);
      }
    } finally {
      setRenameBusy(false);
    }
  }

  function openTrackContextMenu(
    e: React.MouseEvent | React.PointerEvent,
    trackId: string,
    clipId?: string | null
  ) {
    e.preventDefault();
    e.stopPropagation();
    setSelectedTrackId(trackId);
    if (trackId !== "beat") setArmedTrackId(trackId);
    if (clipId) setSelectedClipId(clipId);
    const pad = 8;
    const menuW = 220;
    const menuH = 320;
    const x = Math.min(e.clientX, (typeof window !== "undefined" ? window.innerWidth : 400) - menuW - pad);
    const y = Math.min(e.clientY, (typeof window !== "undefined" ? window.innerHeight : 600) - menuH - pad);
    setCtxMenu({ x: Math.max(pad, x), y: Math.max(pad, y), trackId, clipId: clipId || null });
  }

  function closeCtxMenu() {
    setCtxMenu(null);
  }


  async function ensureRecordTargetTask(): Promise<string | null> {
    if (!projectId) return null;
    // Prefer armed mock/planned clip, then selected vocal — never create a parallel task for those
    const prefer = [armedTrackId, selectedTrackId].filter(
      (id): id is string => Boolean(id) && id !== "beat"
    );
    for (const id of prefer) {
      if (isTrackLocked(id)) {
        // A pending duplicate has no task on the server yet — never record into it.
        showLockedMsg();
        return null;
      }
      const exists = layers.some((l) => l.id === id) || tracks.some((tr) => tr.id === id);
      if (exists) {
        setSelectedTrackId(id);
        setArmedTrackId(id);
        return id;
      }
    }
    // Create a new lead at playhead
    setAddType("lead");
    const startMs = Math.round(playheadMs);
    const res = await fetch(`/api/projects/${projectId}/recording-tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "lead",
        title: "Lead (Console)",
        start_ms: startMs,
        end_ms: startMs + 30000,
        plan_source: "console",
      }),
    });
    const j = await res.json().catch(() => ({})) as ApiJson;
    if (!res.ok || !j.task?.id) {
      setEditMsg(typeof j.error === "string" ? j.error : "Could not create record target");
      return null;
    }
    const task = j.task;
    setLayers((prev) => [
      ...prev,
      {
        id: task.id,
        label: "lead",
        role: "lead",
        sectionLabel: task.title || "Lead",
        startMs: Number(task.start_ms) || startMs,
        endMs: Number(task.end_ms) || startMs + 30000,
      },
    ]);
    setSelectedTrackId(task.id);
    return task.id as string;
  }

  async function retryPendingUpload(taskId: string) {
    if (pendingTakesFor(taskId).length === 0) {
      // Try recover from blob: audioUrl on the layer
      const layer = layersRef.current.find((l) => l.id === taskId);
      const url = layer?.audioUrl;
      if (url && url.startsWith("blob:")) {
        try {
          const res = await fetch(url);
          const blob = await res.blob();
          addPendingTake(taskId, {
            blob,
            name: "take-retry.wav",
            durationMs: Math.max(500, (layer?.endMs || 0) - (layer?.startMs || 0)),
            placementStartMs: layer?.startMs,
          });
        } catch {
          setEditMsg("Could not recover take from memory — re-record this part");
          return;
        }
      } else {
        setEditMsg("No pending take to upload for this track");
        return;
      }
    }
    markTrackBusy(taskId, "Retrying upload…");
    setEditMsg(null);
    let failed = 0;
    try {
      for (const pack of [...pendingTakesFor(taskId)]) {
        const ok = await retryOnePendingTake(taskId, pack);
        if (!ok) failed++;
      }
    } catch (e) {
      failed++;
      setEditMsg(e instanceof Error ? e.message : "Retry upload failed");
    }
    clearTrackBusy(taskId);
    if (failed > 0) {
      setEditMsg(
        `${failed} take${failed === 1 ? "" : "s"} still not uploaded — Download to keep a local copy, then Retry`
      );
    } else {
      setEditMsg(null);
      onLayersChanged?.();
    }
  }

  async function retryOnePendingTake(taskId: string, pack: PendingTake): Promise<boolean> {
    const layerNow = layersRef.current.find((l) => l.id === taskId);
    const clipNow = pack.clipId ? layerNow?.clips?.find((c) => c.id === pack.clipId) : undefined;
    const placeMs = clipNow?.startMs ?? pack.placementStartMs ?? layerNow?.startMs ?? 0;
    let uj: RecordingUploadJson = {};
    let upOk = false;
    if (pack.blob.size <= 3_200_000) {
      const fd = new FormData();
      fd.append("file", pack.blob, pack.name || "take.wav");
      fd.append("duration_ms", String(pack.durationMs));
      fd.append("source", "record");
      fd.append("placement_start_ms", String(placeMs));
      const up = await fetch(`/api/recording-tasks/${taskId}/recordings`, {
        method: "POST",
        body: fd,
      });
      uj = (await up.json().catch(() => ({}))) as RecordingUploadJson;
      upOk = up.ok;
    } else {
      const signRes = await fetch(`/api/recording-tasks/${taskId}/recordings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          duration_ms: pack.durationMs,
          content_type: pack.blob.type || "audio/wav",
          size: pack.blob.size,
          placement_start_ms: placeMs,
          source: "record",
        }),
      });
      const signJ = (await signRes.json().catch(() => ({}))) as RecordingUploadJson;
      if (!signRes.ok) {
        uj = signJ;
      } else {
        const signedUrl = signJ.upload?.signedUrl || signJ.signedUrl;
        if (!signedUrl) {
          uj = { error: "No signed upload URL" };
        } else {
          const put = await fetch(signedUrl, {
            method: "PUT",
            headers: (signJ.upload?.headers as Record<string, string> | undefined) || {
              "Content-Type": pack.blob.type || "audio/wav",
            },
            body: pack.blob,
          });
          upOk = put.ok;
          uj = put.ok ? signJ : { error: `Storage PUT ${put.status}` };
        }
      }
    }
    if (!upOk) return false;
    removePendingTake(taskId, pack);
    const audioUrl = audioUrlFromUploadJson(uj);
    const recId = typeof uj.recording?.id === "string" && uj.recording.id ? uj.recording.id : null;
    // Stamp the saved take onto ITS clip (multi-clip lanes) or the single region, keeping
    // wherever the artist has moved it since; then save the lane so selection matches.
    const stamp = (l: ProducerLayer): ProducerLayer => {
      if (pack.clipId && l.clips && l.clips.length > 0) {
        const clips = l.clips.map((c) =>
          c.id === pack.clipId
            ? {
                ...c,
                id: recId || c.id,
                audioUrl: audioUrl || c.audioUrl,
                recordingId: recId || c.recordingId || null,
              }
            : c
        );
        return {
          ...l,
          clips,
          audioUrl: clips[0]?.audioUrl ?? l.audioUrl,
          recordingId: clips[0]?.recordingId ?? l.recordingId,
          uploadFailed: clips.some((c) => !c.recordingId && (c.audioUrl || "").startsWith("blob:")),
        };
      }
      return {
        ...l,
        audioUrl: audioUrl || l.audioUrl,
        recordingId: recId || l.recordingId,
        uploadFailed: pendingTakesFor(taskId).length > 0,
      };
    };
    if (pack.clipId && recId) {
      clipIdRemapRef.current.set(pack.clipId, {
        id: recId,
        startMs: placeMs,
        endMs: placeMs + pack.durationMs,
        audioUrl: audioUrl || null,
        recordingId: recId,
      });
      setSelectedClipId((cur) => (cur === pack.clipId ? recId : cur));
    }
    setLayers((prev) => prev.map((l) => (l.id === taskId ? stamp(l) : l)));
    const current = layersRef.current.find((l) => l.id === taskId);
    if (current) {
      const next = stamp(current);
      persistLayerStructure(next);
    }
    return true;
  }

  function downloadPendingTake(taskId: string) {
    const pendingList = pendingTakesFor(taskId);
    const layer = layers.find((l) => l.id === taskId);
    if (pendingList.length > 1) {
      pendingList.forEach((p, i) => {
        const a = document.createElement("a");
        const url = URL.createObjectURL(p.blob);
        a.href = url;
        a.download = `${(layer?.label || "take").replace(/[^\w\-]+/g, "_")}-${taskId.slice(0, 8)}-${i + 1}.wav`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      });
      setEditMsg(`Downloaded ${pendingList.length} local takes — keep these files safe, then Retry upload`);
      return;
    }
    const pending = pendingList[0];
    const run = async () => {
      let blob = pending?.blob;
      if (!blob && layer?.audioUrl?.startsWith("blob:")) {
        try {
          blob = await (await fetch(layer.audioUrl)).blob();
        } catch {
          setEditMsg("Could not download — blob already cleared");
          return;
        }
      }
      if (!blob) {
        setEditMsg("No local take data to download");
        return;
      }
      const a = document.createElement("a");
      const url = URL.createObjectURL(blob);
      a.href = url;
      a.download = `${(layer?.label || "take").replace(/[^\w\-]+/g, "_")}-${taskId.slice(0, 8)}.wav`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setEditMsg("Downloaded local copy — keep this file safe, then Retry upload");
    };
    void run();
  }

  async function stopConsoleRecord() {

    const rec = consoleRecRef.current;
    if (!rec) {
      setIsConsoleRecording(false);
      return;
    }
    if (recordTickRef.current) {
      clearInterval(recordTickRef.current);
      recordTickRef.current = null;
    }
    try {
      if (monitorAudioRef.current) {
        monitorAudioRef.current.pause();
        monitorAudioRef.current = null;
      }
      // Stop the arrangement on punch-out so the artist can review the take
      // without the beat continuing underneath a paused transport.
      playingRef.current = false;
      setPlaying(false);
      setTransportPhase("paused");
      stopSources();
    } catch {
      /* ignore */
    }
    let pcmTake: PcmTake | null = null;
    if (rec.pcm) {
      pcmTake = await rec.pcm.stop().catch(() => null);
      try {
        rec.pcm.dispose();
      } catch {
        /* ignore */
      }
    }
    await new Promise<void>((resolve) => {
      rec.recorder.onstop = () => resolve();
      try {
        if (rec.recorder.state !== "inactive") rec.recorder.stop();
        else resolve();
      } catch {
        resolve();
      }
    });
    rec.stream.getTracks().forEach((tr) => tr.stop());
    try {
      rec.dispose();
    } catch {
      /* ignore */
    }
    const recorderBlob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
    const wallClockMs = Math.max(500, Date.now() - rec.startedAt);
    // Use the lossless take unless it is clearly incomplete vs the wall clock.
    if (pcmTake && pcmTake.durationSec * 1000 < wallClockMs * 0.6) pcmTake = null;
    const blob: Blob = pcmTake ? pcmTake.blob : recorderBlob;
    const clipWarning = pcmTake && takeClippedAudibly(pcmTake)
      ? `Take saved, but it clipped (peak ${pcmTake.peakDbfs.toFixed(1)} dBFS). Back off the mic a little or lower your input gain for a cleaner take.`
      : null;
    const taskId = rec.taskId;
    // Transport-relative start; subtract capture pipeline latency so takes sit on the groove
    // Clip starts at the intended musical position (arrangement start).
    // Capture begins after playback is running, so no second latency guess.
    const placementStartMs = Math.max(0, Math.round(rec.recordStartMs ?? playheadMs));
    consoleRecRef.current = null;
    setIsConsoleRecording(false);
    setRecordSeconds(0);
    stopLiveMeter();
    setLivePeaks([]);
    livePeaksBufRef.current = [];

    if (blob.size < 100) {
      setEditMsg("Recording too short — try again");
      return;
    }

    // Retake path: merge into working take buffer (do not upload as full replacement yet)
    if (
      retakeTarget &&
      retakeTarget.taskId === taskId &&
      takeEditId === taskId &&
      takeWorkingRef.current
    ) {
      setEditMsg("Merging retake…");
      const ok = await finishRetakeWithBlob(taskId, blob);
      if (ok) return;
      // fall through to normal save if merge failed
    }

    markTrackBusy(taskId, "Saving take…");
    setEditMsg(clipWarning);
    // Capture gate: plain verdict + one corrective action. Never blocks save/produce.
    void scoreCaptureBlob(blob, {
      monitorSpeakers: (selectedSpeakerId || "").includes("speaker"),
    }).then((gate) => {
      if (!gate) return;
      try {
        sessionStorage.setItem(
          "studio_last_capture_gate",
          JSON.stringify({ taskId, ...gate, at: Date.now() })
        );
      } catch {
        /* ignore */
      }
      if (gate.severity === "warn") {
        setEditMsg(`${gate.title} — ${gate.action} You can still keep this take.`);
      } else if (!clipWarning) {
        setEditMsg("Good take — clean level and room.");
      }
    });
    try {
      // Same as Booth: MediaRecorder blob → WAV so waveform + produce use decoded PCM.
      // Instant local peaks from the decoded buffer (same path as uploaded vocals).
      let uploadBlob: Blob = blob;
      let uploadName = `console-take-${Date.now()}.webm`;
      let durationMs = wallClockMs;
      let localUrl: string | null = null;
      const takeClipId = `take-${Date.now()}`;
      try {
        if (pcmTake) {
          // Already a 24-bit PCM WAV at the device rate: never re-encode (no 16-bit / lossy step).
          uploadBlob = pcmTake.blob;
          uploadName = "take.wav";
          durationMs = Math.max(500, Math.round(pcmTake.durationSec * 1000));
        } else {
          const wav = await audioBlobToWavDetailed(blob);
          uploadBlob = wav.blob;
          uploadName = "take.wav";
          durationMs = Math.max(
            500,
            Math.round((wav.outputDurationSec || wav.sourceDurationSec || wallClockMs / 1000) * 1000)
          );
        }
        localUrl = URL.createObjectURL(uploadBlob);
        // Decode WAV for high-res peaks immediately (matches upload accuracy)
        const ctx = getCtx();
        if (ctx && localUrl) {
          try {
            const ab = await uploadBlob.arrayBuffer();
            const audioBuf = await ctx.decodeAudioData(ab.slice(0));
            bufferCache.set(localUrl, audioBuf);
            peaksForUrl(localUrl, audioBuf, 2048);
            const buckets = Math.min(2048, Math.max(64, Math.floor(timelineW || 800)));
            const hi = peaksForUrl(localUrl, audioBuf, buckets);
            setPeaksById((prev) => ({
              ...prev,
              [taskId]: hi,
              [takeClipId]: hi,
            }));
            setDurationById((prev) => ({
              ...prev,
              [taskId]: Math.round(audioBuf.duration * 1000),
              [takeClipId]: Math.round(audioBuf.duration * 1000),
            }));
          } catch {
            /* peaks still refresh after server URL */
          }
        }
      } catch (convErr) {
        console.warn("[console] WAV conversion failed — uploading original", convErr);
      }

      // Place take at playhead where recording started (DAW-style free record)
      const placeMs = placementStartMs;
      setLayers((prev) =>
        prev.map((l) =>
          l.id === taskId
            ? mergeTakeOntoLayer(l, {
                id: takeClipId,
                startMs: placeMs,
                endMs: placeMs + durationMs,
                audioUrl: localUrl || l.audioUrl,
              })
            : l
        )
      );
      setSelectedClipId(takeClipId);

      /**
       * Upload strategy:
       * - Small files: multipart through API (simple)
       * - Larger files: signed URL → PUT straight to R2 (avoids Vercel ~4.5MB body limit — common "Upload failed" cause)
       */
      const DIRECT_THRESHOLD = 3_200_000; // bytes
      let uj: RecordingUploadJson = {};
      let upOk = false;

      try {
        if (uploadBlob.size <= DIRECT_THRESHOLD) {
          const fd = new FormData();
          fd.append("file", uploadBlob, uploadName);
          fd.append("duration_ms", String(durationMs));
          fd.append("source", "record");
          fd.append("placement_start_ms", String(placeMs));
          fd.append("recording_offset_ms", String(0));
          const up = await fetch(`/api/recording-tasks/${taskId}/recordings`, {
            method: "POST",
            body: fd,
          });
          uj = (await up.json().catch(() => ({}))) as RecordingUploadJson;
          upOk = up.ok;
        } else {
          // 1) Create row + signed PUT URL (no audio body through Vercel)
          const signRes = await fetch(`/api/recording-tasks/${taskId}/recordings`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              duration_ms: durationMs,
              content_type: uploadBlob.type || "audio/wav",
              size: uploadBlob.size,
              placement_start_ms: placeMs,
              recording_offset_ms: 0,
              source: "record",
            }),
          });
          const signJ = (await signRes.json().catch(() => ({}))) as RecordingUploadJson;
          if (!signRes.ok) {
            uj = signJ;
            upOk = false;
          } else {
            const signedUrl =
              signJ.upload?.signedUrl || signJ.signedUrl || signJ.upload_url || null;
            const putHeaders =
              (signJ.upload?.headers as Record<string, string> | undefined) || {
                "Content-Type": uploadBlob.type || "audio/wav",
              };
            if (!signedUrl) {
              uj = { error: "No signed upload URL returned" };
              upOk = false;
            } else {
              const put = await fetch(signedUrl, {
                method: "PUT",
                headers: putHeaders,
                body: uploadBlob,
              });
              if (!put.ok) {
                const putText = await put.text().catch(() => "");
                uj = {
                  error: `Direct storage upload failed (${put.status})${putText ? `: ${putText.slice(0, 120)}` : ""}`,
                };
                upOk = false;
              } else {
                uj = signJ;
                upOk = true;
              }
            }
          }
        }
      } catch (netErr) {
        uj = {
          error: netErr instanceof Error ? netErr.message : "Network error during upload",
        };
        upOk = false;
      }

      if (!upOk) {
        addPendingTake(taskId, {
          blob: uploadBlob,
          name: uploadName,
          durationMs,
          placementStartMs: placeMs,
          clipId: takeClipId,
        });
        setLayers((prev) =>
          prev.map((l) =>
            l.id === taskId
              ? mergeTakeOntoLayer(l, {
                  id: takeClipId,
                  startMs: placeMs,
                  endMs: placeMs + durationMs,
                  audioUrl: localUrl || l.audioUrl,
                  uploadFailed: true,
                })
              : l
          )
        );
        const detail =
          typeof uj.error === "string"
            ? uj.error
            : typeof uj.message === "string"
              ? uj.message
              : "Upload failed";
        setEditMsg(`${detail} — take still plays. Retry or Download below.`);
        clearTrackBusy(taskId);
        return;
      }
      const audioUrl =
        audioUrlFromUploadJson(uj);
      if (audioUrl) {
        // Prefer server URL; carry local peaks over by seeding cache under the new URL
        if (localUrl) {
          const localBuf = bufferCache.get(localUrl);
          if (localBuf) {
            bufferCache.set(audioUrl, localBuf);
            const hi = peakCache.get(`${localUrl}::2048`);
            if (hi) peakCache.set(`${audioUrl}::2048`, hi);
          }
        }
      }
      // Stamp the saved take into the CURRENT lane. The take is editable while it uploads, so a
      // move, trim or delete made meanwhile must survive (forcing the record-time position back
      // made dragged takes jump back on reload, and a deleted take could return).
      const serverRecId =
        typeof uj.recording?.id === "string" && uj.recording.id ? uj.recording.id : null;
      const serverClipId = serverRecId || takeClipId;
      if (serverClipId !== takeClipId) {
        clipIdRemapRef.current.set(takeClipId, {
          id: serverClipId,
          startMs: placementStartMs,
          endMs: placementStartMs + durationMs,
          audioUrl: audioUrl || localUrl,
          recordingId: serverRecId,
        });
        const drag = dragRef.current;
        if (drag && drag.id === `${taskId}::${takeClipId}`) drag.id = `${taskId}::${serverClipId}`;
      }
      const stampSavedTake = (l: ProducerLayer): { layer: ProducerLayer; present: boolean } => {
        if (l.clips && l.clips.length > 0) {
          let present = false;
          const clips = l.clips.map((c) => {
            if (c.id !== takeClipId && c.id !== serverClipId) return c;
            present = true;
            return {
              ...c,
              id: serverClipId,
              audioUrl: audioUrl || c.audioUrl,
              recordingId: serverRecId || c.recordingId || null,
            };
          });
          const sorted = [...clips].sort((x, y) => x.startMs - y.startMs);
          return {
            present,
            layer: {
              ...l,
              clips: sorted,
              audioUrl: sorted[0]?.audioUrl ?? l.audioUrl,
              recordingId: sorted[0]?.recordingId ?? l.recordingId,
              uploadFailed: false,
            },
          };
        }
        // Single region: only stamp it if it is still this take (not undone / replaced)
        if (localUrl && l.audioUrl === localUrl) {
          return {
            present: true,
            layer: {
              ...l,
              audioUrl: audioUrl || l.audioUrl,
              recordingId: serverRecId || l.recordingId,
              uploadFailed: false,
            },
          };
        }
        return { present: false, layer: l };
      };
      setLayers((prev) => prev.map((l) => (l.id === taskId ? stampSavedTake(l).layer : l)));
      setSelectedClipId((cur) => (cur === takeClipId ? serverClipId : cur));
      const currentLayer = layersRef.current.find((l) => l.id === taskId);
      if (currentLayer) {
        const { layer: nextLayer, present } = stampSavedTake(currentLayer);
        // Persist what is on the lane now. The upload made this take the only selected one;
        // saving the lane re-selects exactly the clips that are still there.
        persistLayerStructure(nextLayer);
        if (!present && !(nextLayer.clips && nextLayer.clips.length > 0) && nextLayer.recordingId) {
          // Take deleted/undone during upload on a single-region lane: restore its selection
          void fetch(`/api/recording-tasks/${taskId}/recordings/${nextLayer.recordingId}/select`, {
            method: "POST",
          }).catch(() => undefined);
        }
      }
      clearTrackBusy(taskId);
      setArmedTrackId(taskId);
      setSelectedTrackId(taskId);
      onLayersChanged?.();
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Save failed");
      clearTrackBusy(taskId);
    }
  }

  async function playTempoCountIn(plan: NonNullable<ReturnType<typeof makeCountInPlan>>) {
    const ctx = getCtx();
    if (!ctx) return;
    if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
    const startAt = ctx.currentTime + 0.06;
    for (let i = 0; i < plan.beats; i++) {
      const when = startAt + plan.clickOffsetsMs[i]! / 1000;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = i === 0 ? 1320 : 880;
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.exponentialRampToValueAtTime(0.22, when + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.075);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(when);
      osc.stop(when + 0.08);
      window.setTimeout(() => setCountInBeat(i + 1), Math.max(0, (when - ctx.currentTime) * 1000));
    }
    setEditMsg(`Count-in: ${plan.beats} beats at ${Math.round(plan.bpm)} BPM`);
    await new Promise((resolve) => window.setTimeout(resolve, plan.durationMs + 60));
    setCountInBeat(null);
  }

  /**
   * While the mic is open, browsers switch audio to call/voice mode (echo cancellation,
   * Bluetooth headset profile, iOS play-and-record, Windows communications ducking). A
   * playback engine created or running in that mode can stay there after the mic closes.
   * Rebuild it once the mic is released so playback is back on normal speaker output.
   */
  function resetPlaybackAfterMic() {
    try {
      const nav = navigator as Navigator & { audioSession?: { type?: string } };
      if (nav.audioSession && typeof nav.audioSession.type === "string") nav.audioSession.type = "auto";
    } catch {
      /* ignore */
    }
    if (playingRef.current) return;
    const old = audioCtxRef.current;
    if (!old) return;
    previewBusRef.current?.bus.dispose();
    previewBusRef.current = null;
    audioCtxRef.current = null;
    try {
      void old.close().catch(() => undefined);
    } catch {
      /* ignore */
    }
  }

  async function startConsoleRecord() {
    if (!projectId) {
      setEditMsg("Missing project");
      return;
    }
    if (isConsoleRecording) return;
    setEditMsg(null);
    const taskId = await ensureRecordTargetTask();
    if (!taskId) return;

    try {
      const opened = await openRecordingStream({
        preferredInputId: selectedMicId || "",
        outputPreference: selectedSpeakerId || "__headphones__",
      });
      const { recorder, mimeType } = createVocalRecorder(opened.recordStream);
      // DAW-grade source of truth: uncompressed PCM straight from the mic (raw stream,
      // before any downmix gain). MediaRecorder keeps running as a fallback only.
      const pcm = await createPcmCapture(opened.stream).catch(() => null);
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      // Intended musical position — captured after mic is ready, before playback starts
      const intendedMs = Math.max(0, Math.round(playheadMs));
      setPlayheadMs(intendedMs);
      setArmedTrackId(taskId);
      setSelectedTrackId(taskId);
      setEditMsg("Preparing recording…");

      const countPlan = countInEnabled ? makeCountInPlan(tempoBpm, 4) : null;
      if (countPlan) await playTempoCountIn(countPlan);

      // Start arrangement first so the artist hears the beat at the intended position
      try {
        await startPlayback(intendedMs);
      } catch {
        /* playback monitor best-effort */
      }
      // Song position advances from here; measure when capture really begins.
      const playStartWall = performance.now();

      // Capture begins only after the arrangement clock is running.
      // Clip start = intended position. No second latency guess.
      consoleRecRef.current = {
        recorder,
        chunks,
        stream: opened.stream,
        dispose: opened.dispose,
        taskId,
        startedAt: Date.now(),
        recordStartMs: intendedMs,
        pcm,
      };
      // Place the take where capture actually started, not where record was pressed.
      // Device output latency (what the artist hears late) is read from the audio
      // context instead of a fixed guess for every device.
      recorder.onstart = () => {
        const rec = consoleRecRef.current;
        if (!rec || rec.recorder !== recorder) return;
        const elapsed = Math.max(0, performance.now() - playStartWall);
        const ctx = getCtx() as (AudioContext & { outputLatency?: number }) | null;
        const deviceLatencyMs = ctx
          ? Math.max(0, ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000)
          : 0;
        const latencyMs = Math.min(250, deviceLatencyMs || getCaptureLatencyCompMs());
        rec.recordStartMs = Math.max(0, Math.round(intendedMs + elapsed - latencyMs));
        // Start the lossless tap at the same moment placement is measured.
        rec.pcm?.start();
      };
      recorder.start(250);
      setIsConsoleRecording(true);
      setRecordSeconds(0);
      startLiveMeter(opened.stream);
      recordTickRef.current = setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
      const micNote = opened.info?.inputLabel || micSummaryLabel(selectedMicId);
      const rawWarn = opened.info?.rawMic?.warning ? ` · ${opened.info.rawMic.warning}` : "";
      const routeWarn =
        rawWarn ||
        (opened.fellBack || opened.info?.routingStatus === "FALLBACK"
          ? " · Browser opened a different mic than selected — re-pick the interface"
          : opened.info?.routingNote
            ? ` · ${opened.info.routingNote}`
            : opened.info?.routingStatus === "OS_OVERRIDE"
              ? " · OS may be routing audio through another device"
              : "");
      setEditMsg(
        `Recording from ${Math.floor(intendedMs / 60000)}:${String(Math.floor((intendedMs % 60000) / 1000)).padStart(2, "0")} · ${micNote}${routeWarn}`
      );
    } catch (e) {
      try {
        consoleRecRef.current?.pcm?.dispose();
      } catch {
        /* ignore */
      }
      setEditMsg(formatMicOpenError(e));
      setIsConsoleRecording(false);
      stopLiveMeter();
    }
  }


  function getEditAudioCtx(): AudioContext | null {
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      if (!audioCtxRef.current || audioCtxRef.current.state === "closed") audioCtxRef.current = new AC();
      return audioCtxRef.current;
    } catch {
      return null;
    }
  }

  function pushTakeUndo(buf: AudioBuffer) {
    takeUndoStackRef.current = [...takeUndoStackRef.current.slice(-11), buf];
    takeRedoStackRef.current = [];
    setTakeUndoDepth(takeUndoStackRef.current.length);
  }

  function bumpHistory() {
    setHistoryTick((n) => n + 1);
  }

  function pushConsoleHistory(entry: ConsoleHistoryEntry) {
    consoleUndoRef.current = [...consoleUndoRef.current.slice(-39), entry];
    consoleRedoRef.current = [];
    bumpHistory();
  }

  function applyLayerGeo(
    id: string,
    startMs: number,
    endMs: number,
    persist: boolean,
    offsetMs?: number
  ) {
    // Undo/redo of a move or crop. The history id can be "trackId::clipId": the old code sent
    // that straight to /api/recording-tasks/<id> ("Task not found") and dropped the crop offset,
    // so undoing a left-edge trim shifted the audio.
    if (persist) persistClipGeometry(id, startMs, endMs, offsetMs);
    updateLocalLayer(id, startMs, endMs, offsetMs);
  }

  function applyFxSnapshot(id: string, fx: TrackFx, persist: boolean) {
    fxByIdRef.current = { ...fxByIdRef.current, [id]: { ...fx } };
    setFxById((prev) => ({ ...prev, [id]: { ...fx } }));
    const graph = fxGraphRef.current.get(id);
    if (graph) {
      try {
        const kind = tracks.find((x) => x.id === id)?.kind || "vocal";
        graph.apply(
          trackFxToLiveParams(fx as unknown as Record<string, number>),
          isAudible(id, kind)
        );
      } catch {
        /* */
      }
    }
    // Gate / denoise are buffer-preprocessed — re-cue playback so preview matches knobs
    if (
      persist &&
      playingRef.current &&
      ((Number(fx.gate) || 0) > 0.02 ||
        (Number(fx.noiseReduce) || 0) > 0.02 ||
        (Number(fx.phraseCleanup) || 0) > 0.02 ||
        (Number(fx.autoTuneEnabled) || 0) > 0 ||
        (Number((fxByIdRef.current[id] || {}).autoTuneEnabled) || 0) > 0 ||
        (Number((fxByIdRef.current[id] || {}).gate) || 0) > 0.02 ||
        (Number((fxByIdRef.current[id] || {}).noiseReduce) || 0) > 0.02 ||
        (Number((fxByIdRef.current[id] || {}).phraseCleanup) || 0) > 0.02)
    ) {
      const t = playheadMsRef.current;
      queueMicrotask(() => {
        if (playingRef.current) void startPlayback(t);
      });
    }
    if (persist) void persistFx(id, fx);
  }

  function cloneLayersSnap(list: ProducerLayer[]): ProducerLayer[] {
    return list.map((l) => ({
      ...l,
      clips: l.clips ? l.clips.map((c) => ({ ...c })) : undefined,
    }));
  }

  function persistLayerStructure(
    layer: ProducerLayer,
    opts?: { clearTakes?: boolean; restoreRecordingId?: string | null; backInPlan?: boolean }
  ) {
    if (isTrackLocked(layer.id)) return;
    const clips = layer.clips && layer.clips.length > 0 ? layer.clips : null;
    const body: Record<string, unknown> = {
      start_ms: layer.startMs,
      end_ms: layer.endMs,
      status:
        layer.audioUrl || layer.recordingId || (clips && clips.length)
          ? "completed"
          : "pending",
    };
    if (clips) {
      const payload = remapOutgoingClips(
        clips.map((c) => ({
          id: c.id,
          start_ms: c.startMs,
          end_ms: c.endMs,
          recording_id: c.recordingId || null,
          offset_ms: c.offsetMs || 0,
        }))
      );
      // Never persist split placeholders: the split's own save writes the layout once both
      // halves have their recording ids.
      if (hasLocalClipIds(payload)) return;
      body.console_clips = payload;
    } else {
      body.console_clips = [];
    }
    if (opts?.clearTakes) body.clear_takes = true;
    else if (!clips && opts?.restoreRecordingId) body.restore_recording_id = opts.restoreRecordingId;
    if (opts?.backInPlan) {
      body.selected_in_plan = true;
      body.active = true;
    }
    // Same per-track save chain as clip drags/splits: layout writes land in order (a raw
    // fetch here raced queued drag saves, and the older layout could win).
    return saveClipGeometry(layer.id, body);
  }

  function applyLayersSnapshot(
    snap: ProducerLayer[],
    persist: boolean,
    removable: Set<string> = new Set()
  ) {
    // History snapshots taken right after a split still hold "local-L/R" ids; swap in the
    // saved recording ids so undo/redo never writes placeholders back to the server.
    // A finished duplicate's "pending-dup" placeholder must never come back as a ghost track.
    const next = cloneLayersSnap(snap)
      .filter((l) => !l.id.startsWith("pending-dup-") || pendingDupRef.current.has(l.id))
      .map((l) => (l.clips && l.clips.length > 0 ? { ...l, clips: remapProducerClips(l.clips) } : l));
    // Keep tracks this entry did not remove: duplicates / new tracks made after the snapshot
    // (undoing an older edit used to take them off the plan) and copies still being created.
    for (const l of layersRef.current) {
      if (next.some((n) => n.id === l.id)) continue;
      if (isTrackLocked(l.id) || !removable.has(l.id)) next.push(l);
    }
    setLayers(next);
    if (persist) {
      // Undo/redo must also restore what is SELECTED on the server, or the reload brings back
      // a cleared take (redo) or drops a restored one (undo).
      const prevLayers = layersRef.current;
      const hasAudio = (x: ProducerLayer) =>
        Boolean(x.audioUrl || x.recordingId || (x.clips && x.clips.length));
      for (const l of next) {
        const prev = prevLayers.find((p) => p.id === l.id);
        if (l.id === "beat") continue;
        const clearTakes = Boolean(prev && hasAudio(prev) && !hasAudio(l));
        // Going back to a single region from a clip list (undo of a paste / split) must
        // reselect that take too, or the pasted / split takes stay selected after a reload.
        const prevHadClips = Boolean(prev?.clips && prev.clips.length);
        const restoreRecordingId =
          !clearTakes &&
          !(l.clips && l.clips.length) &&
          l.recordingId &&
          (!prev || !hasAudio(prev) || prevHadClips || prev.recordingId !== l.recordingId)
            ? l.recordingId
            : null;
        persistLayerStructure(l, { clearTakes, restoreRecordingId, backInPlan: !prev });
      }
      // Redo of "Remove track": take it off the plan again
      for (const prev of prevLayers) {
        if (prev.id === "beat" || next.some((l) => l.id === prev.id)) continue;
        void fetch(`/api/recording-tasks/${prev.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "skipped", selected_in_plan: false, active: false }),
        }).catch(() => null);
      }
      onLayersChanged?.();
    }
  }

  function consoleUndo() {
    // Prefer take-edit stack while a take is open
    if (takeEditId && takeUndoStackRef.current.length) {
      undoTakeEdit();
      return;
    }
    const entry = consoleUndoRef.current.pop();
    if (!entry) return;
    consoleRedoRef.current.push(entry);
    if (entry.kind === "layer-geo") {
      applyLayerGeo(entry.id, entry.before.startMs, entry.before.endMs, true, entry.before.offsetMs);
    } else if (entry.kind === "fx") {
      applyFxSnapshot(entry.id, entry.before, true);
    } else if (entry.kind === "layers") {
      const added = new Set(
        entry.after.map((l) => l.id).filter((x) => !entry.before.some((b) => b.id === x))
      );
      applyLayersSnapshot(entry.before, true, added);
      setSelectedClipId(null);
      setEditMsg(`Undid: ${entry.label}`);
    }
    bumpHistory();
  }

  function consoleRedo() {
    if (takeEditId && takeRedoStackRef.current.length) {
      redoTakeEdit();
      return;
    }
    const entry = consoleRedoRef.current.pop();
    if (!entry) return;
    consoleUndoRef.current.push(entry);
    if (entry.kind === "layer-geo") {
      applyLayerGeo(entry.id, entry.after.startMs, entry.after.endMs, true, entry.after.offsetMs);
    } else if (entry.kind === "fx") {
      applyFxSnapshot(entry.id, entry.after, true);
    } else if (entry.kind === "layers") {
      const removed = new Set(
        entry.before.map((l) => l.id).filter((x) => !entry.after.some((a) => a.id === x))
      );
      applyLayersSnapshot(entry.after, true, removed);
      setSelectedClipId(null);
      setEditMsg(`Redid: ${entry.label}`);
    }
    bumpHistory();
  }

  async function deleteLayer(id: string) {
    if (id === "beat") return;
    if (isTrackLocked(id)) {
      showLockedMsg();
      return;
    }
    if (!window.confirm("Remove this track from the plan? Your take stays in the library — you can undo this.")) return;
    const before = cloneLayersSnap(layers);
    // Optimistic remove so AI plan slots cannot flash back while PATCH is in flight
    const after = before.filter((l) => l.id !== id);
    setLayers(after);
    if (selectedTrackId === id) setSelectedTrackId(null);
    if (armedTrackId === id) setArmedTrackId(null);
    setSelectedClipId(null);
    pushConsoleHistory({
      kind: "layers",
      label: "Remove track",
      before,
      after: cloneLayersSnap(after),
    });
    try {
      const res = await fetch(`/api/recording-tasks/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "skipped",
          selected_in_plan: false,
          active: false,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({})) as ApiJson;
        // Roll back if server refused
        setLayers(before);
        setEditMsg(typeof j.error === "string" ? j.error : "Could not remove track");
        return;
      }
      setEditMsg("Track removed from plan");
      onLayersChanged?.();
    } catch {
      setLayers(before);
      setEditMsg("Network error — track not removed");
    }
  }

  /**
   * Delete selected split clip, or clear the take without removing the track.
   * Empty lane stays on plan for a retake. Undo restores the recording.
   */
  async function deleteSelectedClipOrRecording(trackIdArg?: unknown, clipIdArg?: string | null) {
    const trackId = typeof trackIdArg === "string" && trackIdArg ? trackIdArg : selectedTrackId;
    if (!trackId || trackId === "beat") {
      setEditMsg("Select a vocal clip or track to delete");
      return;
    }
    if (isTrackLocked(trackId)) {
      showLockedMsg();
      return;
    }
    const layers = layersRef.current;
    const layer = layers.find((l) => l.id === trackId);
    if (!layer) return;

    const before = cloneLayersSnap(layers);
    const multi = layer.clips && layer.clips.length > 1 ? layer.clips : null;
    const rawClipId = clipIdArg !== undefined && clipIdArg !== null ? clipIdArg : selectedClipId;
    if (rawClipId && isClipLocked(rawClipId)) {
      setEditMsg("This pasted clip is still saving. Try again in a moment.");
      return;
    }
    // The selected / menu clip id may still be a split placeholder ("local-R-…") while the lane
    // already holds the saved recording id (or the other way round): match either form.
    const delTarget =
      multi && rawClipId
        ? multi.find(
            (c) =>
              c.id === rawClipId ||
              savedClipFor(c.id)?.id === rawClipId ||
              savedClipFor(rawClipId)?.id === c.id
          )
        : undefined;

    if (multi && delTarget) {
      const nextClips = multi.filter((c) => c.id !== delTarget.id);
      if (nextClips.length > 0) {
        const nextLayer: ProducerLayer = {
          ...layer,
          clips: nextClips,
          startMs: Math.min(...nextClips.map((c) => c.startMs)),
          endMs: Math.max(...nextClips.map((c) => c.endMs)),
          audioUrl: nextClips[0]?.audioUrl ?? layer.audioUrl,
          recordingId: nextClips[0]?.recordingId ?? layer.recordingId,
        };
        const after = layers.map((l) => (l.id === trackId ? nextLayer : l));
        setLayers(cloneLayersSnap(after));
        setSelectedClipId(nextClips[0]?.id ?? null);
        persistLayerStructure(nextLayer);
        pushConsoleHistory({
          kind: "layers",
          label: "Delete clip",
          before,
          after: cloneLayersSnap(after),
        });
        setEditMsg("Clip deleted — Undo to restore");
        return;
      }
    }

    const hasAudio =
      Boolean(layer.audioUrl) ||
      Boolean(layer.recordingId) ||
      Boolean(layer.clips && layer.clips.length);

    if (hasAudio) {
      const cleared: ProducerLayer = {
        ...layer,
        audioUrl: null,
        recordingId: null,
        clips: undefined,
        endMs: Math.max(layer.startMs + 500, layer.startMs + 1000),
      };
      const after = layers.map((l) => (l.id === trackId ? cleared : l));
      setLayers(cloneLayersSnap(after));
      setSelectedClipId(null);
      // Through the per-track save queue: a raw PATCH could land before a queued drag save,
      // which then re-wrote the clips and brought the cleared take back.
      void Promise.resolve(
        saveClipGeometry(trackId, {
          start_ms: cleared.startMs,
          end_ms: cleared.endMs,
          status: "pending",
          console_clips: [],
          clear_takes: true,
        })
      )
        .then(() => onLayersChanged?.())
        .catch(() => null);
      pushConsoleHistory({
        kind: "layers",
        label: "Clear recording",
        before,
        after: cloneLayersSnap(after),
      });
      setEditMsg("Recording cleared — track kept for retake. Undo to restore.");
      return;
    }

    await deleteLayer(trackId);
  }



  function redoTakeEdit() {
    const next = takeRedoStackRef.current.pop();
    if (!next || !takeEditId) return;
    const cur = takeWorkingRef.current;
    if (cur) {
      takeUndoStackRef.current = [...takeUndoStackRef.current.slice(-11), cur];
      setTakeUndoDepth(takeUndoStackRef.current.length);
    }
    takeWorkingRef.current = next;
    refreshTakePeaks(next);
    setTakeSel(null);
    const dur = bufferDurationMs(next);
    setLayers((prevL) =>
      prevL.map((l) =>
        l.id === takeEditId ? { ...l, endMs: l.startMs + Math.max(400, dur) } : l
      )
    );
    bumpHistory();
  }

  function refreshTakePeaks(buf: AudioBuffer) {
    const durMs = bufferDurationMs(buf);
    setTakeDurationMs(durMs);
    // Same peak path as the rest of Console — not a different "edit" waveform look
    const buckets = Math.min(2048, Math.max(64, Math.floor((timelineW || 480) / 2) || 256));
    const peaks = computePeaks(buf, buckets);
    setTakePeaks(Array.from(peaks)); // kept for duration-only consumers; UI uses peaksById
    if (takeEditId) {
      setPeaksById((prev) => ({ ...prev, [takeEditId]: peaks }));
    }
  }

  async function beginTakeEdit(taskId: string, audioUrl: string | null | undefined) {
    if (!audioUrl || takeEditBusy) return;
    if (isTrackLocked(taskId)) {
      showLockedMsg();
      return;
    }
    const ctx = getEditAudioCtx();
    if (!ctx) {
      setEditMsg("Audio not available in this browser");
      return;
    }
    setTakeEditBusy(true);
    setEditMsg(null);
    try {
      if (ctx.state === "suspended") await ctx.resume();
      const buf = await decodeAudioUrl(ctx, audioUrl);
      takeWorkingRef.current = buf;
      takeUndoStackRef.current = [];
    takeRedoStackRef.current = [];
       setTakeUndoDepth(0);
      setTakeSel(null);
      setRetakeTarget(null);
      refreshTakePeaks(buf);
      setTakeEditId(taskId);
      setExpandedId(taskId);
      setSelectedTrackId(taskId);
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Could not open take for editing");
    } finally {
      setTakeEditBusy(false);
    }
  }

  async function selectTakeForClip(taskId: string, take: ConsoleTake): Promise<boolean> {
    const layer = layers.find((l) => l.id === taskId);
    if (!layer) return false;
    const audioUrl = `/api/recordings/${take.id}/audio`;
    const existing = clipsForLayer(layer);
    const targetId = selectedClipId && existing.some((c) => c.id === selectedClipId)
      ? selectedClipId
      : existing[0]?.id;
    const nextClips = existing.map((clip) =>
      clip.id === targetId
        ? { ...clip, id: take.id, recordingId: take.id, audioUrl, offsetMs: 0 }
        : clip
    );
    setTakeEditBusy(true);
    try {
      const res = await fetch(`/api/recording-tasks/${taskId}/recordings/${take.id}/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Single region: also drop the old clip layout / crop on the server, or a reload
        // brings back the previous half (or crops the new take with the old offset).
        body: JSON.stringify(
          nextClips.length <= 1 ? { exclusive: true, reset_console_clips: true } : { exclusive: false }
        ),
      });
      if (!res.ok) throw new Error("Could not select this take");
      const nextLayer: ProducerLayer = {
        ...layer,
        clips: nextClips.length > 1 ? nextClips : undefined,
        audioUrl,
        recordingId: take.id,
        mediaOffsetMs: 0,
      };
      setLayers((prev) => prev.map((l) => l.id === taskId ? nextLayer : l));
      setSelectedClipId(take.id);
      if (nextClips.length > 1) persistLayerStructure(nextLayer);
      else void saveClipGeometry(taskId, { metadata: { media_offset_ms: 0 } });
      setEditMsg(
        take.take_number ? `Take ${take.take_number} is now on the timeline` : "That take is now on the timeline"
      );
      onLayersChanged?.();
      return true;
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Could not select this take");
      return false;
    } finally {
      setTakeEditBusy(false);
    }
  }

  async function openTakePicker(taskId: string, chooseBest = false) {
    if (isTrackLocked(taskId)) {
      showLockedMsg();
      return;
    }
    // Explicit entry only (menu tile / clip tools) — never on select or drag.
    setSelectedTrackId(taskId);
    setArmedTrackId(taskId);
    setTakePicker({
      taskId,
      takes: [],
      busy: true,
      choosingBest: chooseBest,
      error: null,
      bestTakeId: chooseBest ? null : undefined,
      applyingId: null,
    });
    try {
      const res = await fetch(`/api/recording-tasks/${taskId}/recordings`);
      const j = (await res.json().catch(() => ({}))) as { recordings?: ConsoleTake[]; error?: string };
      if (!res.ok) throw new Error(j.error || "Could not load takes");
      const takes = (j.recordings || []).filter((take) => take.id && take.audio_url);
      // Empty is a state, not a failure: panel shows the record next action.
      setTakePicker({
        taskId,
        takes,
        busy: false,
        choosingBest: chooseBest && takes.length > 1,
        error: null,
        bestTakeId: chooseBest ? null : undefined,
        applyingId: null,
      });
      if (!chooseBest || takes.length <= 1) return;
      const ranked = await Promise.all(
        takes.map(async (take) => {
          try {
            const ar = await fetch(`/api/recording-tasks/${taskId}/recordings/${take.id}/analyze`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({}),
            });
            const aj = (await ar.json().catch(() => ({}))) as {
              analysis?: { quality?: { clippingDetected?: boolean; silenceDetected?: boolean }; timing?: { onsetDeviationMs?: number } };
              recommendation?: { action?: string; confidence?: number };
            };
            return {
              take,
              score: scoreTakeAssessment({
                action: aj.recommendation?.action,
                confidence: aj.recommendation?.confidence,
                clippingDetected: aj.analysis?.quality?.clippingDetected,
                silenceDetected: aj.analysis?.quality?.silenceDetected,
                onsetDeviationMs: aj.analysis?.timing?.onsetDeviationMs,
              }),
            };
          } catch {
            return { take, score: 0 };
          }
        })
      );
      ranked.sort((a, b) => b.score - a.score);
      // Highlight the winner only — the artist taps Use; nothing auto-applies.
      const bestId =
        ranked[0] && ranked[1] && ranked[0].score > ranked[1].score ? ranked[0].take.id : null;
      setTakePicker((prev) =>
        prev && prev.taskId === taskId
          ? { ...prev, choosingBest: false, bestTakeId: bestId }
          : prev
      );
      if (!bestId) setEditMsg("Takes look evenly matched — audition them and tap Use on your favourite");
    } catch (e) {
      // Keep the panel open with Retry instead of toast-and-close.
      setTakePicker((prev) =>
        prev && prev.taskId === taskId
          ? {
              ...prev,
              busy: false,
              choosingBest: false,
              error: e instanceof Error ? e.message : "Could not load takes",
            }
          : prev
      );
    }
  }

  /** Use from the takes panel: same selectTakeForClip semantics, panel closes on success. */
  async function useTakeFromPicker(taskId: string, take: ConsoleTake) {
    setTakePicker((prev) => (prev ? { ...prev, applyingId: take.id } : prev));
    const ok = await selectTakeForClip(taskId, take);
    setTakePicker((prev) => {
      if (!prev || prev.taskId !== taskId) return prev;
      return ok ? null : { ...prev, applyingId: null };
    });
  }

  /**
   * One-tap purpose correction from the takes panel. Purpose is track-level
   * metadata AP uses when producing/mixing; writes through the existing
   * relabel PATCH (type only — section/scope preserved).
   */
  async function changeTakePurpose(taskId: string, purpose: TakePurposeId): Promise<boolean> {
    const layer = layersRef.current.find((l) => l.id === taskId);
    const option = TAKE_PURPOSES.find((o) => o.id === purpose);
    if (!layer || !option) return false;
    // Confirming an inferred harmony keeps low_harmony instead of flipping it high.
    const type = (
      purpose === "harmony" && layer.role === "low_harmony" ? "low_harmony" : option.relabelType
    ) as RelabelTaskType;
    const result = await relabelTake(taskId, {
      type,
      vocalScope: layer.vocalScope === "full_song" ? "full_song" : "section",
      sectionLabel: layer.purposeSection ?? null,
      purposeOnly: true,
    });
    if (!result.ok) {
      setEditMsg(result.error);
      return false;
    }
    setLayers((prev) =>
      prev.map((l) =>
        l.id === taskId
          ? {
              ...l,
              role: type,
              purposeConfirmed: true,
              label: result.title || l.label,
              sectionLabel:
                inferTakePurpose(l).fullSong ? "Full song" : l.purposeSection || l.sectionLabel,
            }
          : l
      )
    );
    onLayersChanged?.();
    return true;
  }

  function editOlderTake(take: ConsoleTake) {
    if (!takePicker) return;
    const taskId = takePicker.taskId;
    setTakePicker(null);
    void beginTakeEdit(taskId, `/api/recordings/${take.id}/audio`).then(() => {
      setEditMsg("Highlight the best phrase, then tap Keep and Done to drop it into this section");
    });
  }

  function cancelTakeEdit() {
    takeWorkingRef.current = null;
    takeUndoStackRef.current = [];
    takeRedoStackRef.current = [];
       setTakeUndoDepth(0);
    setTakeEditId(null);
    setTakeSel(null);
    setTakePeaks([]);
    setTakeDurationMs(0);
    setRetakeTarget(null);
    setEditMsg(null);
  }

  function applyTakeDelete() {
    const ctx = getEditAudioCtx();
    const buf = takeWorkingRef.current;
    if (!ctx || !buf || !isValidRegion(takeSel, bufferDurationMs(buf))) return;
    const region = normalizeRegion(takeSel!, bufferDurationMs(buf));
    pushTakeUndo(buf);
    const next = deleteRegionFromBuffer(ctx, buf, region);
    takeWorkingRef.current = next;
    refreshTakePeaks(next);
    setTakeSel(null);
    // Shrink timeline clip to match edited take length (position unchanged)
    if (takeEditId) {
      const dur = bufferDurationMs(next);
      setLayers((prev) =>
        prev.map((l) =>
          l.id === takeEditId ? { ...l, endMs: l.startMs + Math.max(400, dur) } : l
        )
      );
    }
  }

  function applyTakeKeep() {
    const ctx = getEditAudioCtx();
    const buf = takeWorkingRef.current;
    if (!ctx || !buf || !isValidRegion(takeSel, bufferDurationMs(buf))) return;
    const region = normalizeRegion(takeSel!, bufferDurationMs(buf));
    pushTakeUndo(buf);
    const next = keepRegionFromBuffer(ctx, buf, region);
    takeWorkingRef.current = next;
    refreshTakePeaks(next);
    setTakeSel(null);
    if (takeEditId) {
      const dur = bufferDurationMs(next);
      setLayers((prev) =>
        prev.map((l) =>
          l.id === takeEditId ? { ...l, endMs: l.startMs + Math.max(400, dur) } : l
        )
      );
    }
  }

  function undoTakeEdit() {
    const prev = takeUndoStackRef.current.pop();
    if (!prev) return;
    const cur = takeWorkingRef.current;
    if (cur) {
      takeRedoStackRef.current = [...takeRedoStackRef.current.slice(-11), cur];
    }
    takeWorkingRef.current = prev;
    setTakeUndoDepth(takeUndoStackRef.current.length);
    refreshTakePeaks(prev);
    setTakeSel(null);
    if (takeEditId) {
      const dur = bufferDurationMs(prev);
      setLayers((prevL) =>
        prevL.map((l) =>
          l.id === takeEditId ? { ...l, endMs: l.startMs + Math.max(400, dur) } : l
        )
      );
    }
    bumpHistory();
  }

  function playTakeSelection() {
    const ctx = getEditAudioCtx();
    const buf = takeWorkingRef.current;
    if (!ctx || !buf) return;
    stopSources();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    sourcesRef.current.push(src);
    if (takeSel && isValidRegion(takeSel, bufferDurationMs(buf))) {
      const r = normalizeRegion(takeSel, bufferDurationMs(buf));
      const start = r.startMs / 1000;
      const dur = (r.endMs - r.startMs) / 1000;
      src.start(ctx.currentTime, start, dur);
    } else {
      src.start(ctx.currentTime);
    }
  }

  function startRetakeRegion() {
    const buf = takeWorkingRef.current;
    if (!takeEditId || !buf || !takeSel || !isValidRegion(takeSel, bufferDurationMs(buf))) return;
    const r = normalizeRegion(takeSel, bufferDurationMs(buf));
    setRetakeTarget({ taskId: takeEditId, startMs: r.startMs, endMs: r.endMs });
    setArmedTrackId(takeEditId);
    setSelectedTrackId(takeEditId);
    setEditMsg(
      `Retake ${Math.round(r.startMs)}–${Math.round(r.endMs)} ms — tap Record when ready`
    );
  }

  async function commitTakeEdit() {
    if (!takeEditId || !takeWorkingRef.current || takeEditBusy) return;
    const buf = takeWorkingRef.current;
    setTakeEditBusy(true);
    setEditMsg("Saving edited take…");
    try {
      const blob = encodeWavBlob(buf);
      const fd = new FormData();
      fd.append("file", blob, "edited-take.wav");
      fd.append("source", "take_edit");
      const up = await fetch(`/api/recording-tasks/${takeEditId}/recordings`, {
        method: "POST",
        body: fd,
      });
      const uj = (await up.json().catch(() => ({}))) as RecordingUploadJson;
      if (!up.ok) {
        throw new Error(
          typeof uj.error === "string" ? uj.error : "Could not save edited take"
        );
      }
      const newId = uj?.recording?.id as string | undefined;
      if (newId) {
        await fetch(`/api/recording-tasks/${takeEditId}/recordings/${newId}/select`, {
          method: "POST",
        }).catch(() => undefined);
      }
      await fetch(`/api/recording-tasks/${takeEditId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "completed" }),
      }).catch(() => null);

      const audioUrl =
        audioUrlFromUploadJson(uj);
      if (audioUrl) {
        setLayers((prev) =>
          prev.map((l) =>
            l.id === takeEditId
              ? {
                  ...l,
                  audioUrl,
                  endMs: l.startMs + bufferDurationMs(buf),
                }
              : l
          )
        );
        // clear decode cache for old url
        bufferCache.clear();
      }
      cancelTakeEdit();
      setEditMsg("Edited take saved — original recording kept");
      onLayersChanged?.();
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Could not save edited take");
    } finally {
      setTakeEditBusy(false);
    }
  }

  /** Upload a WAV buffer as a take on a task; returns audio_url. */
  async function uploadBufferAsTake(
    taskId: string,
    buf: AudioBuffer,
    source: string,
    opts?: {
      select?: boolean;
      placementStartMs?: number;
      placementEndMs?: number;
      /** Local clip id for this upload (stored as recordings.metadata.client_clip_id). */
      clientClipId?: string;
      /** Recording the split was cut from; the server rejects it (409) if it is not this task's. */
      splitParentRecordingId?: string | null;
    }
  ): Promise<{ audioUrl: string | null; recordingId: string | null }> {
    const blob = encodeWavBlob(buf);
    const fd = new FormData();
    fd.append("file", blob, `${source}.wav`);
    fd.append("source", source);
    if (opts?.clientClipId) fd.append("client_clip_id", opts.clientClipId);
    if (opts?.splitParentRecordingId && !isLocalClipId(opts.splitParentRecordingId)) {
      fd.append("split_parent_recording_id", opts.splitParentRecordingId);
    }
    fd.append("duration_ms", String(bufferDurationMs(buf)));
    if (opts?.placementStartMs != null) {
      fd.append("placement_start_ms", String(Math.round(opts.placementStartMs)));
    }
    if (opts?.placementEndMs != null) {
      fd.append("timeline_end_ms", String(Math.round(opts.placementEndMs)));
    }
    // Split clips must both stay active — never run exclusive /select
    if (opts?.select === false) {
      fd.append("keep_unselected", "1");
    }
    // Vercel rejects request bodies over ~4.5MB (413, no JSON -> "Upload failed"). A split
    // half of a 30s+ stereo take is bigger than that, so large halves go straight to storage
    // with a signed URL, exactly like a fresh recording does.
    let uj: RecordingUploadJson;
    if (blob.size > 3_200_000) {
      const signRes = await fetch(`/api/recording-tasks/${taskId}/recordings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          duration_ms: bufferDurationMs(buf),
          content_type: "audio/wav",
          size: blob.size,
          ...(opts?.placementStartMs != null
            ? { placement_start_ms: Math.round(opts.placementStartMs) }
            : {}),
          recording_offset_ms: 0,
          source,
          ...(opts?.clientClipId ? { client_clip_id: opts.clientClipId } : {}),
          ...(opts?.splitParentRecordingId && !isLocalClipId(opts.splitParentRecordingId)
            ? { split_parent_recording_id: opts.splitParentRecordingId }
            : {}),
        }),
      });
      const signJ = (await signRes.json().catch(() => ({}))) as RecordingUploadJson;
      if (!signRes.ok) {
        throw new Error(
          typeof signJ.error === "string" ? signJ.error : `Could not start upload (${signRes.status})`
        );
      }
      const signedUrl = signJ.upload?.signedUrl || signJ.signedUrl || signJ.upload_url || null;
      if (!signedUrl) throw new Error("No signed upload URL returned");
      const putHeaders =
        (signJ.upload?.headers as Record<string, string> | undefined) || { "Content-Type": "audio/wav" };
      const put = await fetch(signedUrl, { method: "PUT", headers: putHeaders, body: blob });
      if (!put.ok) throw new Error(`Storage upload failed (${put.status})`);
      uj = signJ;
    } else {
      const up = await fetch(`/api/recording-tasks/${taskId}/recordings`, {
        method: "POST",
        body: fd,
      });
      uj = (await up.json().catch(() => ({}))) as RecordingUploadJson;
      if (!up.ok) {
        throw new Error(
          typeof uj.error === "string"
            ? uj.error
            : up.status === 413
              ? "Clip too large to upload"
              : `Upload failed (${up.status})`
        );
      }
    }
    const newId = (uj?.recording?.id as string | undefined) || null;
    if (newId && opts?.select !== false) {
      await fetch(`/api/recording-tasks/${taskId}/recordings/${newId}/select`, {
        method: "POST",
      }).catch(() => undefined);
    }
    // Mark both split recordings selected without exclusive deselect
    if (newId && opts?.select === false) {
      try {
        await fetch(`/api/recording-tasks/${taskId}/recordings/${newId}/select`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ exclusive: false }),
        }).catch(() => undefined);
      } catch {
        /* */
      }
    }
    const audioUrl =
      audioUrlFromUploadJson(uj);
    return { audioUrl: audioUrl ? String(audioUrl) : null, recordingId: newId };
  }

  /**
   * Copy the selected clip (or the clip under the playhead) of a track. Stores the clip's
   * source take id + trim, never audio bytes. Returns true when something was copied.
   */
  function copySelectedClip(trackIdArg?: unknown): boolean {
    const id = typeof trackIdArg === "string" && trackIdArg ? trackIdArg : selectedTrackId;
    if (!id || id === "beat") {
      setEditMsg("Select a vocal clip to copy");
      return false;
    }
    if (isTrackLocked(id)) {
      showLockedMsg();
      return false;
    }
    const layer = layersRef.current.find((l) => l.id === id);
    if (!layer) {
      setEditMsg("Select a vocal clip to copy");
      return false;
    }
    const clips = remapProducerClips(clipsForLayer(layer));
    if (clips.length === 0) {
      setEditMsg("This track has no clip to copy");
      return false;
    }
    const ph = playheadMsRef.current || playheadMs || 0;
    const selId = selectedClipId ? savedClipFor(selectedClipId)?.id ?? selectedClipId : null;
    const clip =
      (selId ? clips.find((c) => c.id === selId) : undefined) ||
      clips.find((c) => ph >= c.startMs && ph <= c.endMs) ||
      (clips.length === 1 ? clips[0] : undefined);
    if (!clip) {
      setEditMsg("Select a clip (or put the playhead inside one) to copy");
      return false;
    }
    const recId = clip.recordingId && !isLocalClipId(clip.recordingId) ? clip.recordingId : null;
    if (isClipLocked(clip.id) || !recId) {
      setEditMsg("This clip is still saving. Try again in a moment.");
      return false;
    }
    const durationMs = Math.round(clip.endMs - clip.startMs);
    if (!(durationMs > 0)) {
      setEditMsg("This clip is empty");
      return false;
    }
    const cb: ConsoleClipClipboard = {
      sourceTaskId: id,
      sourceRecordingId: recId,
      sourceClipId: clip.id,
      offsetMs: Math.max(0, Math.round(clip.offsetMs || 0)),
      durationMs,
      audioUrl: clip.audioUrl && !clip.audioUrl.startsWith("blob:") ? clip.audioUrl : clip.audioUrl ?? null,
      copiedAt: Date.now(),
    };
    setClipClipboard(cb);
    try {
      window.sessionStorage.setItem(clipClipboardKey, JSON.stringify(cb));
    } catch {
      /* sessionStorage unavailable — clipboard still works for this page */
    }
    setEditMsg("Clip copied");
    return true;
  }

  /**
   * Paste the copied clip at the playhead on a track (same or different track). The server
   * copies the source audio into a NEW take owned by the target track; until it returns, the
   * pasted clip has a local id ("local-P-…"), is locked against edits, and is never persisted.
   */
  async function pasteClipAtPlayhead(trackIdArg?: unknown) {
    const id = typeof trackIdArg === "string" && trackIdArg ? trackIdArg : selectedTrackId;
    const cb = clipClipboard;
    if (!cb) {
      setEditMsg("Copy a clip first");
      return;
    }
    if (!id || id === "beat" || !projectId) {
      setEditMsg("Select a vocal track to paste into");
      return;
    }
    if (isTrackLocked(id)) {
      showLockedMsg();
      return;
    }
    const layer = layersRef.current.find((l) => l.id === id);
    if (!layer) {
      setEditMsg("Select a vocal track to paste into");
      return;
    }
    const durMs = Math.max(50, Math.round(cb.durationMs));
    let startMs = Math.max(0, Math.round(playheadMsRef.current || playheadMs || 0));
    // Never stack a paste on top of existing audio (doubled, messy choir): if the playhead spot
    // overlaps a clip on this lane, drop the paste right after the clips it would cover.
    {
      const laneClips = [...clipsForLayer(layer)].sort((a, b) => a.startMs - b.startMs);
      for (let guard = 0; guard < 64; guard++) {
        const hit = laneClips.find((c) => c.startMs < startMs + durMs && c.endMs > startMs);
        if (!hit) break;
        startMs = Math.round(hit.endMs);
      }
    }
    const localId = `local-P-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const pending: ProducerClip = {
      id: localId,
      startMs,
      endMs: startMs + durMs,
      audioUrl: cb.audioUrl ?? null,
      recordingId: null,
      offsetMs: Math.max(0, Math.round(cb.offsetMs || 0)),
    };
    pendingPasteRef.current.add(localId);
    const before = cloneLayersSnap(layersRef.current);
    const beforeLayer = before.find((l) => l.id === id);
    const after = layersRef.current.map((l): ProducerLayer => {
      if (l.id !== id) return l;
      // Overlaps are allowed (existing Console overlap behaviour); nothing is removed.
      const next = [...clipsForLayer(l), pending].sort((a, b) => a.startMs - b.startMs);
      return {
        ...l,
        clips: next,
        startMs: next[0].startMs,
        endMs: next[next.length - 1].endMs,
        audioUrl: l.audioUrl || next[0].audioUrl || null,
        recordingId: l.recordingId ?? null,
        uploadFailed: false,
      };
    });
    setLayers(after);
    pushConsoleHistory({
      kind: "layers",
      label: "Paste clip",
      before,
      after: cloneLayersSnap(after),
    });
    setSelectedTrackId(id);
    setSelectedClipId(localId);
    setDurationById((prev) => {
      const src = prev[cb.sourceClipId] ?? prev[cb.sourceRecordingId];
      return src != null ? { ...prev, [localId]: src } : prev;
    });
    setPeaksById((prev) => {
      const src = prev[cb.sourceClipId] ?? prev[cb.sourceRecordingId];
      return src != null ? { ...prev, [localId]: src } : prev;
    });
    setEditMsg("Pasting clip…");

    let saved: ProducerClip | null = null;
    try {
      const res = await fetch(`/api/recording-tasks/${id}/recordings/copy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source_recording_id: cb.sourceRecordingId, client_clip_id: localId }),
      });
      const j = (await res.json().catch(() => ({}))) as ApiJson;
      const recId = j && j.recording && typeof j.recording.id === "string" ? (j.recording.id as string) : "";
      if (!res.ok || !recId) {
        throw new Error(typeof j?.error === "string" ? j.error : "Paste failed");
      }
      const url = audioUrlFromUploadJson(j as RecordingUploadJson);
      saved = { ...pending, id: recId, recordingId: recId, audioUrl: url || pending.audioUrl || null };
    } catch (e) {
      pendingPasteRef.current.delete(localId);
      // Layout saves for this lane (e.g. a split) were skipped while the placeholder existed:
      // write the lane again once the rollback has landed.
      setTimeout(() => {
        const cur = layersRef.current.find((l) => l.id === id);
        if (cur?.clips && cur.clips.length > 0 && !cur.clips.some((c) => c.id === localId)) {
          void persistLayerStructure(cur);
        }
      }, 80);
      // Take the pending clip back off the lane (never leave a local id to be autosaved).
      setLayers((prev) =>
        prev.map((l): ProducerLayer => {
          if (l.id !== id || !l.clips || !l.clips.some((c) => c.id === localId)) return l;
          const rest = l.clips.filter((c) => c.id !== localId);
          if (!beforeLayer?.clips && rest.length <= 1 && beforeLayer) {
            return {
              ...l,
              clips: beforeLayer.clips,
              startMs: rest[0]?.startMs ?? beforeLayer.startMs,
              endMs: rest[0]?.endMs ?? beforeLayer.endMs,
              audioUrl: beforeLayer.audioUrl,
              recordingId: beforeLayer.recordingId,
              mediaOffsetMs: rest[0]?.offsetMs ?? beforeLayer.mediaOffsetMs,
            };
          }
          return {
            ...l,
            clips: rest,
            startMs: rest[0]?.startMs ?? l.startMs,
            endMs: rest[rest.length - 1]?.endMs ?? l.endMs,
          };
        })
      );
      setSelectedClipId((cur) => (cur === localId ? null : cur));
      setEditMsg(`Paste failed${e instanceof Error ? `: ${e.message}` : ""}`);
      return;
    }

    if (!saved) {
      pendingPasteRef.current.delete(localId);
      return;
    }
    const savedClip: ProducerClip = saved;
    pendingPasteRef.current.delete(localId);
    clipIdRemapRef.current.set(localId, savedClip);
    if (cb.audioUrl && savedClip.audioUrl) {
      const cached = bufferCache.get(cb.audioUrl);
      if (cached) bufferCache.set(savedClip.audioUrl, cached);
    }
    // Undo/redo snapshots hold the local id: swap it so history never writes it to the server.
    const remapEntry = remapHistoryEntry;
    consoleUndoRef.current = consoleUndoRef.current.map(remapEntry);
    consoleRedoRef.current = consoleRedoRef.current.map(remapEntry);
    setDurationById((prev) => (prev[localId] != null ? { ...prev, [savedClip.id]: prev[localId] } : prev));
    setPeaksById((prev) => (prev[localId] != null ? { ...prev, [savedClip.id]: prev[localId] } : prev));
    const drag = dragRef.current;
    if (drag && drag.id === `${id}::${localId}`) drag.id = `${id}::${savedClip.id}`;
    setSelectedClipId((cur) => (cur === localId ? savedClip.id : cur));

    const current = layersRef.current.find((l) => l.id === id);
    const stillOnTimeline = Boolean(current?.clips?.some((c) => c.id === localId));
    const nextClips = remapProducerClips(current?.clips || []).sort((a, b) => a.startMs - b.startMs);
    setLayers((prev) =>
      prev.map((l): ProducerLayer => {
        if (l.id !== id) return l;
        return {
          ...l,
          clips: l.clips ? remapProducerClips(l.clips) : l.clips,
          audioUrl: l.audioUrl === pending.audioUrl && !beforeLayer?.audioUrl ? savedClip.audioUrl : l.audioUrl,
          recordingId: l.recordingId || savedClip.recordingId,
        };
      })
    );

    if (!stillOnTimeline) {
      // Paste was undone (or the clip deleted) while saving: re-save the current layout so the
      // new take is not left selected on the server.
      if (current && nextClips.length > 0) {
        await saveClipGeometry(id, {
          start_ms: nextClips[0].startMs,
          end_ms: nextClips[nextClips.length - 1].endMs,
          console_clips: nextClips.map((c) => ({
            id: c.id,
            start_ms: c.startMs,
            end_ms: c.endMs,
            recording_id: c.recordingId || null,
            offset_ms: c.offsetMs || 0,
          })),
        });
      } else if (current && !current.audioUrl && !current.recordingId) {
        persistLayerStructure(current, { clearTakes: true });
      }
      setEditMsg("Paste undone — nothing to save");
      return;
    }

    // Same per-track save chain as clip drags/splits, so saves land in order.
    await saveClipGeometry(id, {
      start_ms: nextClips[0].startMs,
      end_ms: nextClips[nextClips.length - 1].endMs,
      status: "completed",
      console_clips: nextClips.map((c) => ({
        id: c.id,
        start_ms: c.startMs,
        end_ms: c.endMs,
        recording_id: c.recordingId || null,
        offset_ms: c.offsetMs || 0,
      })),
    });
    setEditMsg("Clip pasted");
  }

  /**
   * DAW split: cut the clip under the playhead into two regions on the SAME track.
   * Does not create a new track or rename anything.
   */
  async function splitSelectedAtPlayhead(trackIdArg?: unknown) {
    // Resolve the target from the track the user acted on. Menus used to call
    // setSelectedTrackId(x) and then this function, which still read the PREVIOUS
    // selectedTrackId from the render closure (e.g. the original right after Duplicate).
    // `unknown` so a bare handler reference (onClick={splitSelectedAtPlayhead}) still
    // type-checks; a non-string argument (e.g. a click event) falls back to the selection.
    const id = typeof trackIdArg === "string" && trackIdArg ? trackIdArg : selectedTrackId;
    if (!id || id === "beat" || !projectId) return;
    if (isTrackLocked(id)) {
      showLockedMsg();
      return;
    }
    // Live playhead (state is throttled on iOS, so it lagged the visible line)
    const ph = playheadMsRef.current || playheadMs;
    const layersNow = layersRef.current;
    const layer = layersNow.find((l) => l.id === id);
    if (!layer) {
      setEditMsg("Select a vocal track to split");
      return;
    }
    const existing = clipsForLayer(layer);
    // Only ever split a clip of the SELECTED track. selectedClipId is global, so it is used
    // only when it belongs to this layer's clips and the playhead is inside it.
    const selectedOnLayer = selectedClipId
      ? existing.find(
          (c) => c.id === selectedClipId && ph >= c.startMs && ph <= c.endMs
        )
      : undefined;
    const target =
      selectedOnLayer ||
      existing.find(
        (c) => ph > c.startMs + 200 && ph < c.endMs - 200
      ) ||
      existing.find((c) => ph >= c.startMs && ph <= c.endMs);
    if (!target?.audioUrl) {
      setEditMsg("Place the playhead inside a clip on this track to split");
      return;
    }
    if (isClipLocked(target.id)) {
      setEditMsg("This pasted clip is still saving. Try again in a moment.");
      return;
    }
    const localMs = ph - target.startMs;
    const clipDur = Math.max(0, target.endMs - target.startMs);
    if (localMs < 250 || localMs > clipDur - 250) {
      setEditMsg("Move the playhead inside the clip (not too close to the edges)");
      return;
    }
    const ctx = getEditAudioCtx() || getCtx();
    if (!ctx) {
      setEditMsg("Audio not available in this browser");
      return;
    }
    setTakeEditBusy(true);
    setEditMsg("Splitting…");
    try {
      if (ctx.state === "suspended") await ctx.resume();
      // Prefer already-decoded buffer (instant) over re-fetching the take
      let full = target.audioUrl ? bufferCache.get(target.audioUrl) : undefined;
      if (!full) {
        full = await decodeAudioUrl(ctx, target.audioUrl!);
        bufferCache.set(target.audioUrl!, full);
      }
      // Split only what the clip shows: its crop (offset) and trimmed end. Splitting the whole
      // take put trimmed-off audio back into both halves and cut at the wrong word.
      const cropOff = Math.max(0, Math.round(target.offsetMs || 0));
      const region = sliceBufferMs(ctx, full, cropOff, cropOff + clipDur);
      const { left, right } = splitBufferAtMs(ctx, region, localMs);
      const leftDur = bufferDurationMs(left);
      const rightDur = bufferDurationMs(right);
      // Placement must follow actual buffer cut (may differ slightly from playhead due to min-region clamp)
      const cutAtSongMs = target.startMs + leftDur;

      // Instant local clips via blob URLs — both halves visible immediately
      const leftBlob = encodeWavBlob(left);
      const rightBlob = encodeWavBlob(right);
      const leftLocalUrl = URL.createObjectURL(leftBlob);
      const rightLocalUrl = URL.createObjectURL(rightBlob);
      bufferCache.set(leftLocalUrl, left);
      bufferCache.set(rightLocalUrl, right);

      // Unique placeholder ids (sent to the server as client_clip_id so a layout saved before
      // the upload returned can still be mapped to the real recordings).
      const splitTag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const leftClip: ProducerClip = {
        id: `local-L-${splitTag}`,
        startMs: target.startMs,
        endMs: cutAtSongMs,
        audioUrl: leftLocalUrl,
        recordingId: null,
      };
      const rightClip: ProducerClip = {
        id: `local-R-${splitTag}`,
        startMs: cutAtSongMs,
        endMs: cutAtSongMs + rightDur,
        audioUrl: rightLocalUrl,
        recordingId: null,
      };

      const nextClipsLocal = [
        ...existing.filter((c) => c.id !== target.id),
        leftClip,
        rightClip,
      ].sort((a, b) => a.startMs - b.startMs);

      const beforeSplit = cloneLayersSnap(layersNow);
      const afterSplitLocal = layersRef.current.map((l) => {
          if (l.id !== id) return l;
          return {
            ...l,
            clips: nextClipsLocal,
            startMs: nextClipsLocal[0]?.startMs ?? l.startMs,
            endMs: nextClipsLocal[nextClipsLocal.length - 1]?.endMs ?? l.endMs,
            // Keep layer.audioUrl as left for single-url fallbacks; both clips have their own URLs
            audioUrl: leftLocalUrl,
            recordingId: l.recordingId,
          };
        });
      setLayers(afterSplitLocal);
      pushConsoleHistory({
        kind: "layers",
        label: "Split clip",
        before: beforeSplit,
        after: cloneLayersSnap(afterSplitLocal),
      });
      setSelectedClipId(rightClip.id);
      setDurationById((d) => {
        const next = { ...d, [leftClip.id]: leftDur, [rightClip.id]: rightDur };
        // Drop parent full-length duration so multi-clip geometry stays accurate
        delete next[id];
        return next;
      });
      // Immediate waveforms for both halves (don't wait on decode effect)
      try {
        const leftPeaks = peaksFromBuffer(left, Math.min(2048, Math.max(64, Math.floor((leftDur / 1000) * 40))));
        const rightPeaks = peaksFromBuffer(right, Math.min(2048, Math.max(64, Math.floor((rightDur / 1000) * 40))));
        setPeaksById((prev) => ({
          ...prev,
          [leftClip.id]: new Float32Array(leftPeaks),
          [rightClip.id]: new Float32Array(rightPeaks),
        }));
      } catch {
        /* decode effect will fill peaks */
      }
      setEditMsg("Split — both clips on this track. Saving…");
      setTakeEditBusy(false);

      // Background: upload both halves in parallel (do NOT exclusive-select — keeps both)
      // Both uploads target `id` — the track the user acted on — never a shared clip/source id.
      const splitParentRecordingId =
        target.recordingId && !isLocalClipId(target.recordingId) ? target.recordingId : null;
      void (async () => {
        try {
          // Await BOTH halves before any layout save (allSettled so one failure is handled
          // explicitly instead of leaving placeholder ids on the lane).
          const settled = await Promise.allSettled([
            uploadBufferAsTake(id, left, "split_left", {
              select: false,
              placementStartMs: leftClip.startMs,
              placementEndMs: leftClip.endMs,
              clientClipId: leftClip.id,
              splitParentRecordingId,
            }),
            uploadBufferAsTake(id, right, "split_right", {
              select: false,
              placementStartMs: rightClip.startMs,
              placementEndMs: rightClip.endMs,
              clientClipId: rightClip.id,
              splitParentRecordingId,
            }),
          ]);
          const [leftRes, rightRes] = settled;
          const failed = settled.find((s) => s.status === "rejected") as PromiseRejectedResult | undefined;
          const leftUpRaw = leftRes.status === "fulfilled" ? leftRes.value : null;
          const rightUpRaw = rightRes.status === "fulfilled" ? rightRes.value : null;
          if (failed || !leftUpRaw || !rightUpRaw || !leftUpRaw.recordingId || !rightUpRaw.recordingId) {
            // Put the original clip back so the lane never keeps unsaved placeholder halves
            // (autosave would otherwise try to persist "local-" ids).
            const hadClipsBefore = Boolean(beforeSplit.find((b) => b.id === id)?.clips?.length);
            setLayers((prev) =>
              prev.map((l) => {
                if (l.id !== id || !l.clips) return l;
                if (!l.clips.some((c) => c.id === leftClip.id || c.id === rightClip.id)) return l;
                const restored = [
                  ...l.clips.filter((c) => c.id !== leftClip.id && c.id !== rightClip.id),
                  target,
                ].sort((a, b) => a.startMs - b.startMs);
                const single = restored.length === 1 && !hadClipsBefore;
                return {
                  ...l,
                  clips: single ? undefined : restored,
                  startMs: restored[0]?.startMs ?? l.startMs,
                  endMs: restored[restored.length - 1]?.endMs ?? l.endMs,
                  audioUrl: restored[0]?.audioUrl ?? l.audioUrl,
                  recordingId: restored[0]?.recordingId ?? l.recordingId,
                };
              })
            );
            setSelectedClipId((cur) => (cur === leftClip.id || cur === rightClip.id ? target.id : cur));
            const reason = failed?.reason instanceof Error ? `: ${failed.reason.message}` : "";
            setEditMsg(`Split could not be saved${reason}. Clip restored, try again.`);
            return;
          }
          const leftUp = leftUpRaw;
          const rightUp = rightUpRaw;

          const leftSaved: ProducerClip = {
            ...leftClip,
            id: leftUp.recordingId || leftClip.id,
            // Prefer same-origin proxy so leaving Console does not lose the waveform
            audioUrl: leftUp.recordingId
              ? `/api/recordings/${leftUp.recordingId}/audio`
              : leftUp.audioUrl || leftLocalUrl,
            recordingId: leftUp.recordingId,
          };
          const rightSaved: ProducerClip = {
            ...rightClip,
            id: rightUp.recordingId || rightClip.id,
            audioUrl: rightUp.recordingId
              ? `/api/recordings/${rightUp.recordingId}/audio`
              : rightUp.audioUrl || rightLocalUrl,
            recordingId: rightUp.recordingId,
          };
          if (leftSaved.audioUrl) bufferCache.set(leftSaved.audioUrl, left);
          if (rightSaved.audioUrl) bufferCache.set(rightSaved.audioUrl, right);
          if (leftUp.audioUrl) bufferCache.set(leftUp.audioUrl, left);
          if (rightUp.audioUrl) bufferCache.set(rightUp.audioUrl, right);

          // Remap peaks + durations from local blob ids → saved recording ids
          setPeaksById((prev) => {
            const next = { ...prev };
            if (leftSaved.id !== leftClip.id && next[leftClip.id]) {
              next[leftSaved.id] = next[leftClip.id];
            }
            if (rightSaved.id !== rightClip.id && next[rightClip.id]) {
              next[rightSaved.id] = next[rightClip.id];
            }
            return next;
          });
          setDurationById((prev) => {
            const next = { ...prev };
            next[leftSaved.id] = leftDur;
            next[rightSaved.id] = rightDur;
            return next;
          });

          // Merge the saved ids into the CURRENT clips. The halves are editable while they upload,
          // so a drag, trim, delete or undo made meanwhile must survive the save (rebuilding from
          // the split-time positions snapped dragged pieces back and could restore deleted ones).
          const swap = new Map<string, ProducerClip>([
            [leftClip.id, leftSaved],
            [rightClip.id, rightSaved],
          ]);
          for (const [localId, saved] of swap) clipIdRemapRef.current.set(localId, saved);
          // Undo/redo snapshots taken at split time hold the placeholder ids: swap them too, so
          // an undo/redo can never write "local-" ids back to the server.
          const remapEntry = remapHistoryEntry;
          consoleUndoRef.current = consoleUndoRef.current.map(remapEntry);
          consoleRedoRef.current = consoleRedoRef.current.map(remapEntry);
          const remapClip = (c: ProducerClip): ProducerClip => {
            const saved = swap.get(c.id);
            return saved
              ? { ...c, id: saved.id, audioUrl: saved.audioUrl, recordingId: saved.recordingId }
              : c;
          };
          const current = layersRef.current.find((l) => l.id === id);
          const curClips = current?.clips || [];
          const stillOnTimeline = curClips.some((c) => swap.has(c.id));
          const nextClips = curClips.map(remapClip).sort((a, b) => a.startMs - b.startMs);

          // A drag in progress on a half keeps going under its saved id
          const drag = dragRef.current;
          if (drag) {
            for (const [localId, saved] of swap) {
              if (drag.id === `${id}::${localId}`) drag.id = `${id}::${saved.id}`;
            }
          }
          setSelectedClipId((cur) => (cur && swap.has(cur) ? swap.get(cur)!.id : cur));

          if (!stillOnTimeline || nextClips.length === 0) {
            // Split was undone or both halves deleted while uploading: do not re-apply it, but
            // the halves were just selected on the server, so write the lane as it is now.
            const cur = layersRef.current.find((l) => l.id === id);
            if (cur) {
              const curHasAudio = Boolean(cur.audioUrl || cur.recordingId || (cur.clips && cur.clips.length));
              void persistLayerStructure(
                cur,
                curHasAudio
                  ? { restoreRecordingId: cur.clips && cur.clips.length ? null : cur.recordingId ?? target.recordingId ?? null }
                  : { clearTakes: true }
              );
            }
            setEditMsg("Split undone — nothing to save");
            return;
          }

          setLayers((prev) =>
            prev.map((l) => {
              if (l.id !== id) return l;
              const clips = (l.clips || []).map(remapClip);
              return {
                ...l,
                clips,
                audioUrl: l.audioUrl === leftLocalUrl ? leftSaved.audioUrl || l.audioUrl : l.audioUrl,
                recordingId: leftSaved.recordingId || l.recordingId,
              };
            })
          );

          // Same per-track save chain as clip drags, so saves land in order
          await saveClipGeometry(id, {
            start_ms: nextClips[0].startMs,
            end_ms: nextClips[nextClips.length - 1].endMs,
            status: "completed",
            console_clips: nextClips.map((c) => ({
              id: c.id,
              start_ms: c.startMs,
              end_ms: c.endMs,
              recording_id: c.recordingId || null,
              offset_ms: c.offsetMs || 0,
            })),
          });
          setEditMsg("Split saved — both clips kept on this track");
        } catch (e) {
          setEditMsg(
            e instanceof Error
              ? `Split shown locally; save failed: ${e.message}`
              : "Split shown locally; save failed"
          );
        }
      })();
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Split failed");
      setTakeEditBusy(false);
    }
  }

    /** Snap clip start  /** Snap clip start to the nearest beat (or 1/2 beat). */
  /** The clip a timing edit applies to: the selected clip on a clip lane, else the region. */
  function clipForTimingEdit(layer: ProducerLayer): { geoId: string; clip: ProducerClip } | null {
    if (layer.clips && layer.clips.length > 0) {
      const selSaved = selectedClipId ? savedClipFor(selectedClipId)?.id : undefined;
      const sel = selectedClipId
        ? layer.clips.find((c) => c.id === selectedClipId || (selSaved != null && c.id === selSaved))
        : undefined;
      const pick = sel || (layer.clips.length === 1 ? layer.clips[0] : undefined);
      return pick ? { geoId: `${layer.id}::${pick.id}`, clip: pick } : null;
    }
    const c = clipsForLayer(layer)[0];
    return c ? { geoId: layer.id, clip: c } : null;
  }

  async function quantizeSelectedToBeat(subdivision = 1, trackIdArg?: unknown) {
    const id = typeof trackIdArg === "string" && trackIdArg ? trackIdArg : selectedTrackId;
    if (!id || id === "beat") return;
    if (isTrackLocked(id)) {
      showLockedMsg();
      return;
    }
    const layer = layersRef.current.find((l) => l.id === id);
    if (!layer) return;
    const bpm = tempoBpm != null && Number.isFinite(tempoBpm) ? Number(tempoBpm) : null;
    if (bpm == null || bpm <= 0) {
      setEditMsg("BPM is required to snap to the grid — analyze the beat or set project tempo first");
      return;
    }
    // Snap the selected clip (split lanes used to move only the lane bounds: nothing visible
    // changed, but the server stacked every half at the lane start).
    const target = clipForTimingEdit(layer);
    if (!target) {
      setEditMsg("Select a clip to snap");
      return;
    }
    if (isClipLocked(target.clip.id)) {
      setEditMsg("This clip is still saving. Try again in a moment.");
      return;
    }
    const { geoId, clip } = target;
    const len = Math.max(200, clip.endMs - clip.startMs);
    const newStart = Math.max(0, snapToBeatMs(clip.startMs, bpm, subdivision));
    const newEnd = newStart + len;
    if (Math.round(newStart) === Math.round(clip.startMs)) {
      setEditMsg("Already on the grid");
      return;
    }
    pushConsoleHistory({
      kind: "layer-geo",
      label: "Snap to beat",
      id: geoId,
      before: { startMs: clip.startMs, endMs: clip.endMs, offsetMs: clip.offsetMs || 0 },
      after: { startMs: newStart, endMs: newEnd, offsetMs: clip.offsetMs || 0 },
    });
    persistClipGeometry(geoId, newStart, newEnd);
    updateLocalLayer(geoId, newStart, newEnd);
    setEditMsg(`Snapped to ${subdivision === 2 ? "1/2 " : ""}beat grid (${Math.round(newStart)} ms)`);
  }

  /**
   * Detect vocal onset and shift the clip so the first word/hit lands on the nearest beat.
   * Fixes late/early takes without changing the audio content.
   */
  async function correctSelectedToBeat(trackIdArg?: unknown) {
    const id = typeof trackIdArg === "string" && trackIdArg ? trackIdArg : selectedTrackId;
    if (!id || id === "beat") return;
    if (isTrackLocked(id)) {
      showLockedMsg();
      return;
    }
    const layer = layersRef.current.find((l) => l.id === id);
    const target = layer ? clipForTimingEdit(layer) : null;
    const url = target ? target.clip.audioUrl || layer?.audioUrl || null : null;
    if (!layer || !target || !url) {
      setEditMsg("Select a vocal clip with audio to correct timing");
      return;
    }
    if (isClipLocked(target.clip.id)) {
      setEditMsg("This clip is still saving. Try again in a moment.");
      return;
    }
    const bpm = tempoBpm != null && Number.isFinite(tempoBpm) ? Number(tempoBpm) : null;
    if (bpm == null || bpm <= 0) {
      setEditMsg("BPM is required to correct timing");
      return;
    }
    const ctx = getEditAudioCtx() || getCtx();
    if (!ctx) {
      setEditMsg("Audio not available in this browser");
      return;
    }
    setTakeEditBusy(true);
    setEditMsg("Aligning vocal to the beat…");
    try {
      if (ctx.state === "suspended") await ctx.resume();
      let buf = bufferCache.get(url);
      if (!buf) {
        buf = await decodeAudioUrl(ctx, url);
        bufferCache.set(url, buf);
      }
      const { geoId, clip } = target;
      const len = Math.max(200, clip.endMs - clip.startMs);
      const off = Math.max(0, Math.round(clip.offsetMs || 0));
      // Onset inside what the clip actually plays (its crop), not the whole take
      const onset = detectOnsetMs(sliceBufferMs(ctx, buf, off, off + len));
      const songOnset = clip.startMs + onset;
      const snappedOnset = snapToBeatMs(songOnset, bpm, 1);
      let newStart = snappedOnset - onset;
      if (newStart < 0) newStart = 0;
      const newEnd = newStart + len;
      const shift = Math.round(newStart - clip.startMs);
      if (shift !== 0) {
        pushConsoleHistory({
          kind: "layer-geo",
          label: "Correct timing",
          id: geoId,
          before: { startMs: clip.startMs, endMs: clip.endMs, offsetMs: clip.offsetMs || 0 },
          after: { startMs: newStart, endMs: newEnd, offsetMs: clip.offsetMs || 0 },
        });
        persistClipGeometry(geoId, newStart, newEnd);
        updateLocalLayer(geoId, newStart, newEnd);
      }
      setEditMsg(
        shift === 0
          ? "Already on the grid"
          : `Timing corrected — shifted ${shift > 0 ? "+" : ""}${shift} ms so the vocal hits the beat`
      );
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Timing correction failed");
    } finally {
      setTakeEditBusy(false);
    }
  }


  async function finishRetakeWithBlob(taskId: string, blob: Blob) {
    const ctx = getEditAudioCtx();
    const working = takeWorkingRef.current;
    const region = retakeTarget;
    if (!ctx || !working || !region || region.taskId !== taskId) return false;
    try {
      const ab = await blob.arrayBuffer();
      const rep = await ctx.decodeAudioData(ab.slice(0));
      pushTakeUndo(working);
      const next = spliceReplacementIntoBuffer(ctx, working, region, rep);
      takeWorkingRef.current = next;
      refreshTakePeaks(next);
      setRetakeTarget(null);
      setTakeSel(null);
      setEditMsg("Retake applied — tap Done to save");
      return true;
    } catch {
      setEditMsg("Retake recorded but could not merge — try again");
      return false;
    }
  }

  async function toggleConsoleRecord() {
    if (isConsoleRecording) await stopConsoleRecord();
    else await startConsoleRecord();
  }

  async function uploadBeatAndPlan(file: File) {
    if (!projectId) {
      setEditMsg("Missing project");
      return;
    }
    setPlanBusy(true);
    setEditMsg("Uploading beat…");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const up = await fetch(`/api/projects/${projectId}/beat`, { method: "POST", body: fd });
      const uj = (await up.json().catch(() => ({}))) as RecordingUploadJson;
      if (!up.ok) {
        setEditMsg(typeof uj.error === "string" ? uj.error : "Beat upload failed");
        return;
      }
      setEditMsg("AP is planning your session…");
      const ar = await fetch(`/api/projects/${projectId}/console-plan`, { method: "POST" });
      const aj = await ar.json().catch(() => ({})) as ApiJson;
      if (!ar.ok) {
        setEditMsg(typeof aj.error === "string" ? aj.error : "Plan generation failed");
        return;
      }
      setEditMsg(
        aj.already
          ? "Your tracks are already set up"
          : `Plan ready: ${Number(aj.created) || 0} ${Number(aj.created) === 1 ? "track" : "tracks"}. Start with Lead vocal and press Record.`
      )
      onLayersChanged?.();
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Plan generation failed");
    } finally {
      setPlanBusy(false);
    }
  }

  /** Console plan: same planner as Booth, creates empty Console-owned tracks with guidance. */
  async function generatePlanOnly() {
    if (!projectId) {
      setEditMsg("Missing project");
      return;
    }
    if (!beatUrl) {
      setEditMsg("Upload a beat first");
      return;
    }
    setPlanBusy(true);
    setEditMsg("AP is planning your session…");
    try {
      const ar = await fetch(`/api/projects/${projectId}/console-plan`, { method: "POST" });
      const aj = await ar.json().catch(() => ({})) as ApiJson;
      if (!ar.ok) {
        setEditMsg(typeof aj.error === "string" ? aj.error : "Plan generation failed");
        return;
      }
      setEditMsg(
        aj.already
          ? "Your tracks are already set up"
          : `Plan ready: ${Number(aj.created) || 0} ${Number(aj.created) === 1 ? "track" : "tracks"}. Start with Lead vocal and press Record.`
      );
      onLayersChanged?.();
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Plan generation failed");
    } finally {
      setPlanBusy(false);
    }
  }

  /** Passive meter: parallel graph on a clone of the mic stream — never touches monitor or MediaRecorder */
  function startLiveMeter(sourceStream: MediaStream) {
    stopLiveMeter();
    livePeaksBufRef.current = [];
    setLivePeaks([]);
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      // Clone tracks so analyser graph cannot affect capture/monitor
      const clone = new MediaStream(sourceStream.getAudioTracks().map((tr) => tr.clone()));
      const ctx = new AC();
      liveMeterCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(clone);
      const analyser = ctx.createAnalyser();
      // Higher fftSize + denser sampling → live clip waveform closer to post-decode peaks
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.35;
      // analyser is a sink only — nothing connects after it to speakers
      src.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      let frame = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          const a = Math.abs(v);
          if (a > peak) peak = a;
        }
        // Capture-gate meter: peak dBFS mapped onto the −48…0 scale so the
        // marked green zone (−12…−6) means the same as in Booth.
        setLiveLevel(meterFraction(peak > 0 ? 20 * Math.log10(peak) : -Infinity));
        // Every animation frame (~60 Hz) — denser history for accurate live shape
        frame += 1;
        livePeaksBufRef.current.push(Math.min(1, peak));
        if (livePeaksBufRef.current.length > 4800) {
          livePeaksBufRef.current = livePeaksBufRef.current.slice(-4800);
        }
        if (frame % 2 === 0) {
          setLivePeaks(livePeaksBufRef.current.slice());
        }
        liveMeterRafRef.current = requestAnimationFrame(tick);
      };
      liveMeterRafRef.current = requestAnimationFrame(tick);
    } catch {
      /* visualization optional */
    }
  }

  function stopLiveMeter() {
    if (liveMeterRafRef.current != null) {
      cancelAnimationFrame(liveMeterRafRef.current);
      liveMeterRafRef.current = null;
    }
    if (liveMeterCtxRef.current) {
      try {
        void liveMeterCtxRef.current.close();
      } catch {
        /* ignore */
      }
      liveMeterCtxRef.current = null;
    }
    setLiveLevel(0);
    // keep livePeaks until save refreshes waveform; clear after stop handler
  }

  async function createTrack(file?: File | null) {
    if (!projectId) {
      setEditMsg("Missing project — cannot add track");
      return;
    }
    setAddBusy(true);
    setEditMsg(null);
    try {
      const startMs = Math.round(playheadMs);
      const res = await fetch(`/api/projects/${projectId}/recording-tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: addType,
          title: addTitle.trim() || undefined,
          start_ms: startMs,
          end_ms: startMs + 8000,
          plan_source: "console",
        }),
      });
      const j = await res.json().catch(() => ({})) as ApiJson;
      if (!res.ok) {
        setEditMsg(typeof j.error === "string" ? j.error : "Could not create track");
        return;
      }
      const task = j.task as {
        id: string;
        type?: string;
        title?: string;
        start_ms?: number;
        end_ms?: number;
      };
      if (!task?.id) {
        setEditMsg("Track created but no id returned");
        return;
      }

      let audioUrl: string | null = null;
      if (file) {
        const fd = new FormData();
        fd.append("file", file);
        const up = await fetch(`/api/recording-tasks/${task.id}/recordings`, {
          method: "POST",
          body: fd,
        });
        const uj = (await up.json().catch(() => ({}))) as RecordingUploadJson;
        if (!up.ok) {
          setEditMsg(
            typeof uj.error === "string"
              ? uj.error
              : "Track created; upload failed — record a take in the booth"
          );
        } else {
          audioUrl =
            audioUrlFromUploadJson(uj);
          // mark completed if upload ok
          await fetch(`/api/recording-tasks/${task.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "completed" }),
          }).catch(() => null);

          // Instant local peaks from the uploaded file (don't wait on R2 CORS decode)
          try {
            const ctx = getCtx();
            if (ctx && file) {
              const ab = await file.arrayBuffer();
              const audioBuf = await ctx.decodeAudioData(ab.slice(0));
              const localKey = audioUrl || `local-upload-${task.id}`;
              bufferCache.set(localKey, audioBuf);
              if (audioUrl) bufferCache.set(audioUrl, audioBuf);
              peaksForUrl(localKey, audioBuf, 2048);
              const hi = peaksForUrl(localKey, audioBuf, 512);
              setPeaksById((prev) => ({ ...prev, [task.id]: hi }));
              setDurationById((prev) => ({
                ...prev,
                [task.id]: Math.round(audioBuf.duration * 1000),
              }));
            }
          } catch (peakErr) {
            console.warn("[console] local upload peak decode failed", peakErr);
          }
        }
      }

      const named =
        (typeof task.title === "string" && task.title.trim()) ||
        (addTitle && addTitle.trim()) ||
        (task.type || addType).replace(/_/g, " ");
      setLayers((prev) => [
        ...prev,
        {
          id: task.id,
          label: named,
          role: task.type || addType,
          sectionLabel: named,
          startMs: Number(task.start_ms) || startMs,
          endMs: Number(task.end_ms) || startMs + 8000,
          audioUrl,
        },
      ]);
      setSelectedTrackId(task.id);
      setSelectedClipId(null);
      if (!file) {
        setArmedTrackId(task.id);
        setEditMsg(`${named} added — tap its lane where you want to start, then press Record`);
      }
      setShowAddTrack(false);
      setAddTitle("");
      setAddType("custom");
      onLayersChanged?.();
    } catch {
      setEditMsg("Network error creating track");
    } finally {
      setAddBusy(false);
    }
  }



  // Merge URLs from session-preview if projectId given
  useEffect(() => {
    // Soft parent refresh: keep audioUrls already resolved from session-preview
    setLayers((prev) => {
      const prevById = new Map(prev.map((l) => [l.id, l]));
      const merged: ProducerLayer[] = layersProp.map((l): ProducerLayer => {
        const local = prevById.get(l.id);
        const audioUrl = l.audioUrl || local?.audioUrl || null;
        // A soft reload can return console_clips saved before the newest take finished
        // persisting. Keep the local lane when it holds every server clip plus newer takes,
        // otherwise a second/third take vanishes until a full page refresh.
        const localIds = new Set((local?.clips || []).map((c) => c.id));
        const localIsNewer =
          !!local?.clips &&
          local.clips.length > (l.clips?.length || 0) &&
          (l.clips || []).every((c) => localIds.has(c.id) || (c.recordingId != null && local.clips!.some((lc) => lc.recordingId === c.recordingId)));
        const rawClips =
          l.clips && l.clips.length > 0 && !localIsNewer ? l.clips : local?.clips || l.clips;
        // Never resurrect split placeholder ids from either side of the merge.
        const clips = rawClips ? remapProducerClips(rawClips) : rawClips;
        // Keep free-record playhead placement when server still has plan window
        let startMs = l.startMs;
        let endMs = l.endMs;
        if (
          local &&
          audioUrl &&
          !l.audioUrl &&
          (local.startMs !== l.startMs || local.endMs !== l.endMs)
        ) {
          startMs = local.startMs;
          endMs = local.endMs;
        } else if (
          local &&
          local.clips &&
          local.clips.length > 0 &&
          (!(l.clips && l.clips.length > 0) || localIsNewer)
        ) {
          startMs = local.startMs;
          endMs = local.endMs;
        }
        return {
          ...l,
          audioUrl,
          clips,
          startMs,
          endMs,
          recordingId: l.recordingId || local?.recordingId || null,
        };
      });
      // Optimistic duplicates still in flight are not in layersProp yet — keep them.
      for (const l of prev) {
        if (pendingDupRef.current.has(l.id) && !merged.some((m) => m.id === l.id)) merged.push(l);
      }
      return merged;
    });
    setFxById((prev) => {
      const next = { ...prev };
      for (const l of layersProp) {
        if (l.trackFx) {
          const server = { ...DEFAULT_TRACK_FX, ...l.trackFx } as TrackFx;
          const local = next[l.id];
          // Prefer server as base, but keep local values that server dropped (0) while local is active
          if (local) {
            const merged = { ...server } as TrackFx;
            for (const k of Object.keys(DEFAULT_TRACK_FX) as (keyof TrackFx)[]) {
              const lv = Number(local[k]) || 0;
              const sv = Number(server[k]) || 0;
              if (Math.abs(lv) > 0.02 && Math.abs(sv) < 0.005) {
                (merged as any)[k] = local[k];
              }
            }
            next[l.id] = merged;
            fxByIdRef.current = { ...fxByIdRef.current, [l.id]: merged };
          } else {
            next[l.id] = server;
            fxByIdRef.current = { ...fxByIdRef.current, [l.id]: server };
          }
        } else if (!next[l.id]) {
          next[l.id] = { ...DEFAULT_TRACK_FX };
        }
      }
      return next;
    });
    setFxRackById((prev) => {
      const next = { ...prev };
      for (const l of layersProp) {
        if (next[l.id]?.length) continue;
        const fx = l.trackFx
          ? ({ ...DEFAULT_TRACK_FX, ...l.trackFx } as TrackFx)
          : next[l.id]
            ? undefined
            : DEFAULT_TRACK_FX;
        if (l.trackFx) {
          next[l.id] = rackFromFx({ ...DEFAULT_TRACK_FX, ...l.trackFx } as TrackFx);
        }
      }
      return next;
    });
    setColorById((prev) => {
      const next = { ...prev };
      for (const l of layersProp) {
        if (l.color) next[l.id] = l.color;
      }
      return next;
    });
  }, [layersProp]);

  // session-preview returns { layers: [{ task_id, audio_url, ... }] } — same as Booth preview
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}/session-preview`);
        if (!res.ok) return;
        const j = await res.json();
        const recs: { task_id?: string; audio_url?: string; id?: string }[] =
          j.layers || j.recordings || j.takes || [];
        if (!Array.isArray(recs) || cancelled) return;
        const byTask = new Map<string, string>();
        for (const r of recs) {
          const tid = r.task_id || r.id;
          if (tid && r.audio_url) byTask.set(tid, r.audio_url);
        }
        if (byTask.size === 0) return;
        setLayers((prev) =>
          prev.map((l) => {
            if (l.audioUrl) return l;
            const url = byTask.get(l.id);
            return url ? { ...l, audioUrl: url } : l;
          })
        );
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-merge when parent soft-reloads tasks (layersProp loses audioUrl until preview attaches)
  }, [projectId, layersProp]);

  /** Farthest real content on the arrangement (beat, clips, sections) — no artificial 60s floor */
  const contentMs = useMemo(() => {
    let max = durationMs || 0;
    for (const s of sections) {
      max = Math.max(max, Number(s.endMs) || 0, (Number(s.startMs) || 0) + 1000);
    }
    for (const l of layers) {
      const start = Number(l.startMs) || 0;
      const decoded = durationById[l.id];
      const end =
        typeof decoded === "number" && decoded > 0
          ? start + decoded
          : Number(l.endMs) || 0;
      max = Math.max(max, end, start + 500);
      if (l.clips) {
        for (const c of l.clips) {
          max = Math.max(max, Number(c.endMs) || 0);
        }
      }
    }
    // Beat lane decoded length if known
    const beatDecoded = durationById["beat"];
    if (typeof beatDecoded === "number" && beatDecoded > 0) {
      max = Math.max(max, beatDecoded);
    }
    return Math.max(0, max);
  }, [durationMs, sections, layers, durationById]);

  /**
   * Scrollable song length: content + short tail padding only.
   * Suno-style — not an infinite empty timeline (old floor was 60s always).
   */
  const totalMs = useMemo(() => {
    const PAD_MS = 3_000;
    const EMPTY_MS = 12_000;
    if (contentMs <= 0) return EMPTY_MS;
    return contentMs + PAD_MS;
  }, [contentMs]);

  // Explicit pixel width so iOS doesn't collapse absolute-positioned clip rows
  // +48px end gutter; no multi-minute dead zone beyond content
  // Effectively infinite: song + at least two screens of grid past the furthest point navigated.
  const timelineW = Math.max(
    320,
    Math.ceil((totalMs / 1000) * pxPerSec) + 48,
    Math.ceil((tlReachSec || 0) * pxPerSec),
    typeof window !== "undefined" ? Math.ceil(window.innerWidth * 3) : 0
  );
  const grid = timelineGrid(pxPerSec, tempoBpm);
  // Apply the zoom anchor scroll after the re-scaled timeline is in the DOM (no visible jump).
  useLayoutEffect(() => {
    const target = pendingZoomScrollRef.current;
    if (target == null) return;
    pendingZoomScrollRef.current = null;
    const el = timelineScrollRef.current;
    if (el) el.scrollLeft = target;
  }, [pxPerSec, timelineW]);
  const peakBuckets = Math.min(2048, Math.max(64, Math.floor(timelineW)));

  const tracks = useMemo(() => {
    const list: {
      id: string;
      label: string;
      kind: "beat" | "vocal";
      color: string;
      startMs: number;
      endMs: number;
      sub?: string;
      url?: string | null;
      recordingId?: string | null;
      clips?: ProducerClip[];
      mediaOffsetMs?: number;
    }[] = [];
    list.push({
      id: "beat",
      label: "Beat",
      kind: "beat",
      color: ROLE_COLORS.beat,
      startMs: 0,
      endMs: totalMs,
      url: beatUrl,
      recordingId: null,
    });
    for (const l of layers) {
      const multi = (l.clips && l.clips.length > 1) || false;
      const clips = clipsForLayer(l).map((c) => {
        // Per-clip duration only — never fall back to the parent layer's full-take
        // length (that stretched both halves after a split and broke waveforms).
        const decoded = durationById[c.id];
        const span = Math.max(0, c.endMs - c.startMs);
        let end: number;
        if (typeof decoded === "number" && decoded > 0) {
          // Prefer explicit placement span when present; only extend if decoded is close
          if (multi && span > 200) {
            end = c.endMs;
          } else {
            end = c.startMs + decoded;
          }
        } else {
          end = Math.max(c.endMs, c.startMs + 500);
        }
        return { ...c, endMs: end };
      });
      const spanStart = clips.length ? Math.min(...clips.map((c) => c.startMs)) : l.startMs;
      const spanEnd = clips.length ? Math.max(...clips.map((c) => c.endMs)) : l.endMs;
      list.push({
        id: l.id,
        label: l.label,
        kind: "vocal",
        color: colorById[l.id] || l.color || roleColor(l.role),
        startMs: spanStart,
        endMs: spanEnd,
        sub: l.sectionLabel || l.label,
        url: clips[0]?.audioUrl || l.audioUrl,
        recordingId: clips[0]?.recordingId || l.recordingId || null,
        clips,
        mediaOffsetMs: l.mediaOffsetMs || clips[0]?.offsetMs || 0,
      });
    }
    return list;
  }, [layers, totalMs, beatUrl, colorById, durationById]);

  const lyricTimeline = useMemo(() => buildLyricTimeline(layers), [layers]);
  const activeLyric = currentLyricLine(lyricTimeline, playheadMs);
  const nextLyric = lyricTimeline.find((line) => line.startMs > playheadMs) || null;
  const shownLyric = activeLyric || nextLyric;
  const lyricCueKey = shownLyric ? `${shownLyric.trackId}:${shownLyric.startMs}:${shownLyric.text}:${activeLyric ? "now" : "next"}` : null;
  useEffect(() => {
    if (!aiGuideEnabled || !lyricCueKey) { setLyricVisible(false); return; }
    setLyricVisible(true);
    const timer = window.setTimeout(() => setLyricVisible(false), GUIDE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [aiGuideEnabled, lyricCueKey, guideReplay]);

  const getCtx = useCallback(() => {
    // A closed context (e.g. after a remount) stays silent forever — replace it
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      const AC =
        typeof window !== "undefined"
          ? window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
          : null;
      if (!AC) return null;
      audioCtxRef.current = new AC();
    }
    return audioCtxRef.current;
  }, []);

  // Decode all tracks once; cache peaks at 2048 resolution
  useEffect(() => {
    let cancelled = false;
    const ctx = getCtx();
    if (!ctx) return;
    (async () => {
      setDecodeStatus("Loading waveforms…");
      type PeakJob = {
        partId: string;
        trackId: string;
        primary: string;
        fallback: string | null;
        isBeat: boolean;
        singleClipTrack: boolean;
      };
      const jobs: PeakJob[] = [];
      for (const tr of tracks) {
        const parts =
          tr.kind === "vocal" && tr.clips && tr.clips.length > 0
            ? tr.clips.map((c) => ({
                id: c.id,
                url: c.audioUrl || null,
                recordingId: c.recordingId || null,
              }))
            : [
                {
                  id: tr.id,
                  url: tr.url || null,
                  recordingId: tr.recordingId || null,
                },
              ];
        for (const part of parts) {
          const recordingProxy =
            tr.kind === "vocal" && part.recordingId
              ? `/api/recordings/${part.recordingId}/audio`
              : null;
          const vocalProxy =
            tr.kind === "vocal" && tr.id
              ? `/api/recording-tasks/${tr.id}/audio`
              : null;
          const beatProxy =
            tr.kind === "beat" && projectId
              ? `/api/projects/${projectId}/beat/download?preview=1`
              : null;
          // A clip part that is not saved yet (split/duplicate in progress) has its own
          // local audio; the task proxy would return the whole selected take instead.
          const unsavedClipPart =
            tr.kind === "vocal" &&
            Boolean(tr.clips && tr.clips.length > 0) &&
            !part.recordingId &&
            Boolean(part.url);
          // Prefer same-origin proxies so waveforms load on mobile Safari
          const primary =
            recordingProxy ||
            (unsavedClipPart ? part.url : null) ||
            vocalProxy ||
            beatProxy ||
            part.url ||
            null;
          if (!primary) continue;
          jobs.push({
            partId: part.id,
            trackId: tr.id,
            primary,
            fallback: part.url && part.url !== primary ? part.url : null,
            isBeat: tr.kind === "beat",
            singleClipTrack: !(tr.clips && tr.clips.length > 1),
          });
        }
      }
      const results = await Promise.all(
        jobs.map(async (job) => {
          const buf = await fetchDecode(ctx, job.primary, job.fallback);
          if (!buf) return null;
          return { job, buf };
        })
      );
      if (cancelled) return;
      const next: Record<string, Float32Array | null> = {};
      const durs: Record<string, number> = {};
      for (const row of results) {
        if (!row) continue;
        const { job, buf } = row;
        const durMs = Math.round(buf.duration * 1000);
        if (job.isBeat) {
          setDurationMs((d) => Math.max(d, durMs));
        }
        durs[job.partId] = durMs;
        peaksForUrl(job.primary, buf, 2048);
        next[job.partId] = peaksForUrl(job.primary, buf, peakBuckets);
        if (job.singleClipTrack) {
          next[job.trackId] = next[job.partId];
        }
      }
      setPeaksById((prev) => ({ ...prev, ...next }));
      setDurationById((prev) => ({ ...prev, ...durs }));
      setDecodeStatus("");
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tracks
      .map((t) => {
        if (t.clips && t.clips.length > 0) {
          return t.clips.map((c) => `${c.id}:${c.audioUrl || ""}`).join(",");
        }
        return `${t.id}:${t.url || ""}`;
      })
      .join("|"),
    getCtx,
  ]);

  // Re-bucket peaks when zoom settles (debounced so dragging the zoom slider stays smooth)
  useEffect(() => {
    const id = window.setTimeout(() => {
      setPeaksById((prev) => {
        const next: Record<string, Float32Array | null> = { ...prev };
        let changed = false;
        for (const tr of tracks) {
          const parts =
            tr.clips && tr.clips.length > 0
              ? tr.clips.map((c) => ({ id: c.id, url: c.audioUrl || null }))
              : [{ id: tr.id, url: tr.url || null }];
          for (const part of parts) {
            if (!part.url) continue;
            const buf = bufferCache.get(part.url);
            if (!buf) continue;
            const peaks = peaksForUrl(part.url, buf, peakBuckets);
            if (next[part.id] !== peaks) {
              next[part.id] = peaks;
              changed = true;
            }
          }
        }
        return changed ? next : prev;
      });
    }, 80);
    return () => window.clearTimeout(id);
  }, [peakBuckets, tracks]);

  function isAudible(id: string, kind: "beat" | "vocal") {
    const mutes = mutedRef.current;
    if (mutes[id]) return false;
    // Multi-solo: any selected solo tracks isolate the mix (beat not forced on)
    const solos = soloIdsRef.current;
    const soloList = Object.keys(solos).filter((k) => solos[k]);
    if (soloList.length > 0) return soloList.includes(id);
    // Legacy single soloId
    const solo = soloIdRef.current;
    if (solo) return id === solo;
    void kind;
    return true;
  }

  function applyGains(atMs?: number, force = false) {
    const tMs =
      typeof atMs === "number" && Number.isFinite(atMs)
        ? atMs
        : playheadMsRef.current;
    const autoDoc = automationDocRef.current;
    const hasAnyAutomation = (autoDoc?.lanes?.length || 0) > 0;
    for (const tr of tracks) {
      const on = isAudible(tr.id, tr.kind);
      const base = fxByIdRef.current[tr.id] || fxById[tr.id] || DEFAULT_TRACK_FX;
      // Only sample automation when lanes exist — avoids wiping static FX every frame
      const overlay =
        hasAnyAutomation || force
          ? sampleTrackAutomation(autoDoc, tr.id, tMs)
          : ({} as ReturnType<typeof sampleTrackAutomation>);
      const hasOverlay = Object.keys(overlay).length > 0;
      // Skip re-applying static FX every RAF tick (was starving setTargetAtTime ramps)
      if (!force && !hasOverlay && fxGraphRef.current.has(tr.id)) {
        // Still update mute/solo via output gain only
        const graph = fxGraphRef.current.get(tr.id)!;
        const gLin = on
          ? Math.pow(10, Math.max(-12, Math.min(12, Number(base.gainDb) || 0)) / 20)
          : 0;
        try {
          const now = audioCtxRef.current?.currentTime ?? 0;
          graph.gain.gain.cancelScheduledValues(now);
          // setValueAtTime for mute so RAF cannot leave a slow setTarget ramp audible
          if (!on) {
            graph.gain.gain.setValueAtTime(0, now);
          } else {
            graph.gain.gain.setTargetAtTime(Math.min(gLin, 2.5), now, 0.02);
          }
        } catch {
          /* */
        }
        continue;
      }
      const fx = { ...base, ...overlay } as TrackFx;
      const graph = fxGraphRef.current.get(tr.id);
      if (graph) {
        graph.apply(trackFxToLiveParams(fx as unknown as Record<string, number>), on);
        continue;
      }
      const g = gainsRef.current.get(tr.id);
      if (!g) continue;
      const lin = Math.pow(10, (fx.gainDb || 0) / 20);
      g.gain.setTargetAtTime(on ? lin : 0, audioCtxRef.current?.currentTime || 0, 0.02);
      const panNode = panNodesRef.current.get(tr.id);
      if (panNode) {
        const p = Math.max(-1, Math.min(1, Number(fx.pan) || 0));
        panNode.pan.setTargetAtTime(p, audioCtxRef.current?.currentTime || 0, 0.02);
      }
    }
    // HTMLAudio + graphs share one level path (mixer fader = track gainDb)
    syncMonitorLevels();
  }

  useEffect(() => {
    applyGains(undefined, true);
    try {
      syncMonitorLevels();
    } catch {
      /* */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [muted, soloId, tracks, fxById, masterGainDb]);

  /**
   * Stop buffer sources + RAF. By default KEEP live FX graphs so pause/resume
   * does not rebuild the mixer (AudioBufferSourceNodes are one-shot; graphs are not).
   * Pass disposeGraphs=true on project leave / hard reset.
   */
  function stopSources(opts?: { disposeGraphs?: boolean }) {
    playingRef.current = false;
    previewBusRef.current?.bus.stopLoudnessTracking();
    if (opts?.disposeGraphs) {
      previewBusRef.current?.bus.dispose();
      previewBusRef.current = null;
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    for (const s of sourcesRef.current) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      try {
        s.disconnect();
      } catch {
        /* */
      }
    }
    sourcesRef.current = [];
    if (opts?.disposeGraphs) {
      for (const g of fxGraphRef.current.values()) {
        try {
          g.dispose();
        } catch {
          /* */
        }
      }
      fxGraphRef.current.clear();
      gainsRef.current.clear();
      panNodesRef.current.clear();
    }
    try {
      // Always silence the HTMLAudio beat on stop/pause — including during record punch-out
      if (monitorAudioRef.current) {
        monitorAudioRef.current.pause();
        monitorAudioRef.current.currentTime = 0;
        monitorAudioRef.current = null;
      }
      for (const a of vocalAudioRefs.current) {
        try {
          a.pause();
          a.src = "";
        } catch {
          /* */
        }
      }
      vocalAudioRefs.current = [];
    } catch {
      /* */
    }
  }

  function disposeAllAudioGraphs() {
    stopSources({ disposeGraphs: true });
  }

  useEffect(() => {
    loopOnRef.current = loopOn;
  }, [loopOn]);

  // Resolve loop region from selected track / clip (or full song when none)
  useEffect(() => {
    if (!loopOn) {
      loopRangeRef.current = null;
      setLoopRange(null);
      return;
    }
    const tid = selectedTrackId || armedTrackId;
    let start = 0;
    let end = Math.max(totalMs || 0, 1);
    let scoped = false;
    if (tid) {
      const tr = tracks.find((x) => x.id === tid);
      if (tr) {
        if (tr.kind === "vocal" && selectedClipId && tr.clips?.length) {
          const clip = tr.clips.find((c) => c.id === selectedClipId);
          if (clip) {
            start = Math.max(0, clip.startMs);
            end = Math.max(start + 200, clip.endMs);
            scoped = true;
          }
        }
        if (!scoped) {
          start = Math.max(0, tr.startMs);
          end = Math.max(start + 200, tr.endMs || totalMs);
          // Beat defaults to full song unless user selected a narrow span
          if (tr.kind === "beat") {
            start = 0;
            end = Math.max(totalMs || 0, 1);
          } else {
            scoped = true;
          }
        }
      }
    }
    const region = { startMs: start, endMs: end };
    loopRangeRef.current = region;
    setLoopRange(scoped || loopOn ? region : null);
  }, [loopOn, selectedTrackId, armedTrackId, selectedClipId, tracks, totalMs]);

  // Keep needle aligned when zoom changes (transform is in px)
  useEffect(() => {
    pxPerSecRef.current = pxPerSec;
    const el = playheadElRef.current;
    if (el) {
      const ms = playheadMsRef.current;
      el.style.transform = `translate3d(${(ms / 1000) * pxPerSec}px, 0, 0)`;
    }
  }, [pxPerSec]);

  useEffect(() => {
    if (playingRef.current) return; // rAF owns the needle while playing
    playheadMsRef.current = playheadMs;
    const el = playheadElRef.current;
    if (el) {
      el.style.transform = `translate3d(${(playheadMs / 1000) * pxPerSecRef.current}px, 0, 0)`;
    }
  }, [playheadMs]);


  function tickPlayhead() {
    // Must use ref — React state in this closure stays true after pause
    if (!playingRef.current) {
      rafRef.current = 0;
      return;
    }
    const ctx = audioCtxRef.current;
    if (!ctx) {
      rafRef.current = 0;
      return;
    }
    // Prefer AudioContext clock (Web Audio graph). If only HTMLAudio beat fallback
    // is running, derive timeline from that element so the playhead matches audio.
    let elapsed: number;
    const htmlBeat = monitorAudioRef.current;
    if (htmlBeat && sourcesRef.current.length === 0 && !htmlBeat.paused) {
      elapsed = (htmlBeat.currentTime || 0) * 1000;
    } else {
      // Clamp so lookahead (t0 > currentTime) does not pull the needle backwards
      elapsed = Math.max(
        offsetRef.current,
        (ctx.currentTime - startedAtRef.current) * 1000 + offsetRef.current
      );
    }
    const songEnd = Math.max(totalMs || 0, 1);
    elapsed = Math.min(songEnd, Math.max(0, elapsed));
    // Visual only — offsetRef stays as the playback start anchor
    applyPlayheadVisual(elapsed, false);
    // Drive live FX automation from audio clock (not React render)
    try {
      applyGains(elapsed);
    } catch {
      /* */
    }
    const last = playheadStateThrottleRef.current;
    if (Math.abs(elapsed - last) >= 100) {
      playheadStateThrottleRef.current = elapsed;
      setPlayheadMs(elapsed);
    }

    // DAW-style follow: keep playhead visible while playing (esp. mobile)
    try {
      const el = timelineScrollRef.current;
      if (el && el.clientWidth > 0) {
        const x = (elapsed / 1000) * pxPerSecRef.current;
        const viewL = el.scrollLeft;
        const viewW = el.clientWidth;
        const viewR = viewL + viewW;
        // Keep playhead in the left third on mobile so it never drifts off-screen
        const lead = Math.min(120, Math.max(56, viewW * (viewW < 520 ? 0.32 : 0.28)));
        const rightPad = Math.min(80, Math.max(36, viewW * 0.18));
        if (x > viewR - rightPad || x < viewL + 16) {
          const target = Math.max(0, x - lead);
          el.scrollLeft = target;
        }
      }
    } catch {
      /* ignore */
    }

    {
      const region = loopOnRef.current ? loopRangeRef.current : null;
      const loopEnd = region ? region.endMs : totalMs;
      const loopStart = region ? region.startMs : 0;
      // Entered past loop end (or song end)
      if (elapsed >= loopEnd - 1) {
        if (loopOnRef.current && loopEnd > loopStart + 50) {
          void startPlayback(loopStart);
          return;
        }
        if (elapsed >= totalMs - 1) {
          playingRef.current = false;
          setPlaying(false);
          stopSources();
          return;
        }
      }
    }
    rafRef.current = requestAnimationFrame(tickPlayhead);
  }

  /** Same role mapping Produce uses for a layer (task type + section label). */
  function vocalRoleForTrack(trackId: string): VocalRole {
    const l = layers.find((x) => x.id === trackId);
    if (!l) return "lead";
    const blob = `${l.role || ""} ${l.sectionLabel || ""} ${l.label || ""}`.toLowerCase();
    if (/choir|ooh|ahh|bgv|backing|stack|pad/.test(blob) && !/lead|main|melody/.test(blob)) return "background";
    return resolveVocalRole(l.role || l.label, l.sectionLabel || null);
  }

  async function startPlayback(fromMs: number) {
    const ctx = getCtx();
    if (!ctx) return;
    const gen = ++playbackGenRef.current;
    if (ctx.state !== "running") {
      try { await ctx.resume(); } catch { /* user can retry Play */ }
    }
    if (gen !== playbackGenRef.current) return;

    stopSources();
    setTransportPhase("preparing");
    offsetRef.current = Math.max(0, fromMs);
    applyPlayheadVisual(fromMs, true);
    playingRef.current = false;
    setPlaying(false);

    const startSec = Math.max(0, fromMs) / 1000;
    const beatProxy = projectId && beatUrl
      ? `/api/projects/${projectId}/beat/download?preview=1`
      : null;
    type ClipSpec = {
      trackId: string;
      kind: "beat" | "vocal";
      startMs: number;
      endMs: number;
      offsetMs: number;
      loadUrl: string;
      fallback: string | null;
      fx: TrackFx;
      on: boolean;
    };
    const specs: ClipSpec[] = [];
    for (const tr of tracks) {
      const fx = (fxByIdRef.current[tr.id] || DEFAULT_TRACK_FX) as TrackFx;
      const on = isAudible(tr.id, tr.kind);
      if (tr.kind === "vocal") {
        for (const clip of clipsForLayer({
          id: tr.id,
          label: tr.label,
          role: tr.label,
          startMs: tr.startMs,
          endMs: tr.endMs,
          audioUrl: tr.url,
          recordingId: tr.recordingId,
          clips: tr.clips,
          mediaOffsetMs: tr.mediaOffsetMs,
        })) {
          const recordingProxy = clip.recordingId ? `/api/recordings/${clip.recordingId}/audio` : null;
          const loadUrl = recordingProxy || clip.audioUrl || `/api/recording-tasks/${tr.id}/audio`;
          specs.push({
            trackId: tr.id,
            kind: "vocal",
            startMs: Number(clip.startMs) || 0,
            endMs: Number(clip.endMs) || tr.endMs,
            offsetMs: Number(clip.offsetMs) || 0,
            loadUrl,
            fallback: clip.audioUrl && clip.audioUrl !== loadUrl ? clip.audioUrl : null,
            fx,
            on,
          });
        }
      } else if (tr.url) {
        specs.push({
          trackId: tr.id,
          kind: "beat",
          startMs: 0,
          endMs: 0,
          offsetMs: 0,
          loadUrl: beatProxy || tr.url,
          fallback: tr.url !== (beatProxy || tr.url) ? tr.url : null,
          fx,
          on,
        });
      }
    }

    // Decode only the beat and clips under the playhead before starting the clock.
    const essential = specs.filter((s) =>
      s.kind === "beat" || (s.startMs <= fromMs + 50 && s.endMs >= fromMs - 50)
    );
    const decoded = new Map<ClipSpec, AudioBuffer>();
    await Promise.all(essential.map(async (spec) => {
      if (gen !== playbackGenRef.current) return;
      let buf = bufferCache.get(spec.loadUrl) ||
        (spec.fallback ? bufferCache.get(spec.fallback) : null) || null;
      if (!buf) buf = await fetchDecode(ctx, spec.loadUrl, spec.fallback);
      if (buf) decoded.set(spec, buf);
      else if (spec.kind === "beat") setEditMsg("Could not load beat for playback");
    }));
    if (gen !== playbackGenRef.current) {
      setTransportPhase("paused");
      return;
    }

    // One AudioContext epoch drives beat, vocals, fades and the playhead. This avoids
    // independent HTMLAudio clocks drifting apart on slower phones.
    const t0 = ctx.currentTime + 0.035;
    // Shared preview master bus: track graphs sum into it (glue/EQ/loudness/
    // limiter approximating Produce) instead of straight to destination.
    // Rebuilt if the AudioContext was replaced (mic reset / remount).
    if (!previewBusRef.current || previewBusRef.current.ctx !== ctx) {
      previewBusRef.current?.bus.dispose();
      previewBusRef.current = {
        ctx,
        bus: createPreviewMasterBus(ctx, {
          genre: projectGenre ?? null,
          bpm: tempoBpm ?? null,
          mode: previewMasterModeRef.current,
        }),
      };
    } else {
      previewBusRef.current.bus.updateParams({
        genre: projectGenre ?? null,
        bpm: tempoBpm ?? null,
      });
      previewBusRef.current.bus.setMode(previewMasterModeRef.current);
    }
    const previewBus = previewBusRef.current.bus;
    const graphs = new Map<string, LiveFxHandles>();
    for (const spec of specs) {
      if (graphs.has(spec.trackId)) continue;
      let graph = fxGraphRef.current.get(spec.trackId);
      if (!graph) {
        graph = createLiveTrackFxGraph(ctx);
        fxGraphRef.current.set(spec.trackId, graph);
      }
      try {
        graph.output.disconnect();
        graph.output.connect(previewBus.input);
      } catch { /* a later Play retries the connection */ }
      graphs.set(spec.trackId, graph);
    }

    const scheduleBuf = (spec: ClipSpec, sourceBuf: AudioBuffer) => {
      if (gen !== playbackGenRef.current) return;
      const graph = graphs.get(spec.trackId);
      if (!graph) return;
      // Auto-Tune: play the same tuned take Produce makes (computed off-thread,
      // cached per take + settings). Until it is ready the raw take plays, then
      // playback re-cues on the tuned version.
      if (spec.kind === "vocal" && isAutoTuneOn(spec.fx as unknown as Record<string, unknown>)) {
        const fxRec = spec.fx as unknown as Record<string, unknown>;
        const role = vocalRoleForTrack(spec.trackId);
        const got = getTunedBuffer(spec.loadUrl, fxRec, role);
        if (got) {
          sourceBuf = got;
        } else {
          setAutoTunePreparing((n) => n + 1);
          void ensureTunedBuffer(ctx, spec.loadUrl, sourceBuf, fxRec, role).then((b) => {
            setAutoTunePreparing((n) => Math.max(0, n - 1));
            if (b && playingRef.current && gen === playbackGenRef.current) {
              const t = playheadMsRef.current;
              void startPlayback(t);
            }
          });
        }
      }
      let playBuf = sourceBuf;
      try {
        if ((Number(spec.fx.gate) || 0) > 0.02 || (Number(spec.fx.noiseReduce) || 0) > 0.02 || (Number(spec.fx.phraseCleanup) || 0) > 0.02) {
          // Denoise via the preview cleaner; de-ess runs in the live graph and the gate
          // uses the same detailed gate Produce uses, so the two match.
          playBuf = processPreviewBuffer(ctx, sourceBuf, {
            gate: 0,
            noiseReduce: Number(spec.fx.noiseReduce) || 0,
            deEss: 0,
            phraseCleanup: Number(spec.fx.phraseCleanup) || 0,
            matchProduce: true,
          });
          const rg = resolveFx(spec.fx as unknown as Record<string, unknown>);
          if (rg.gateOn) {
            if (playBuf === sourceBuf) {
              const copy = ctx.createBuffer(sourceBuf.numberOfChannels, sourceBuf.length, sourceBuf.sampleRate);
              for (let c = 0; c < sourceBuf.numberOfChannels; c++) copy.copyToChannel(sourceBuf.getChannelData(c), c);
              playBuf = copy;
            }
            const chans: Float32Array[] = [];
            for (let c = 0; c < playBuf.numberOfChannels; c++) chans.push(playBuf.getChannelData(c));
            gateLinked(chans, playBuf.sampleRate, {
              threshDb: rg.gateThreshDb,
              attackMs: rg.gateAttackMs,
              holdMs: rg.gateHoldMs,
              releaseMs: rg.gateReleaseMs,
              rangeDb: rg.gateRangeDb,
            });
          }
        }
      } catch { playBuf = sourceBuf; }

      const songNow = startSec + Math.max(0, ctx.currentTime - t0);
      let when = t0;
      let into = startSec;
      let playDuration = Math.max(0, playBuf.duration - into);
      if (spec.kind === "vocal") {
        const layerStart = spec.startMs / 1000;
        const layerEnd = Math.max(layerStart + 0.05, spec.endMs / 1000);
        const mediaOff = Math.max(0, spec.offsetMs / 1000);
        if (songNow >= layerEnd) return;
        if (songNow >= layerStart) {
          into = mediaOff + songNow - layerStart;
          playDuration = Math.min(layerEnd - songNow, playBuf.duration - into);
        } else {
          when = t0 + layerStart - startSec;
          into = mediaOff;
          playDuration = Math.min(layerEnd - layerStart, playBuf.duration - into);
        }
      }
      if (into < 0 || into >= playBuf.duration || playDuration <= 0.01) return;

      const src = ctx.createBufferSource();
      const edge = ctx.createGain();
      src.buffer = playBuf;
      src.connect(edge);
      edge.connect(graph.input);
      scheduleClipEdgeFades(edge.gain, when, playDuration);
      src.start(Math.max(ctx.currentTime, when), into, playDuration);
      sourcesRef.current.push(src);
    };

    for (const [spec, buf] of decoded) scheduleBuf(spec, buf);
    // Future clips decode in parallel and join the same transport epoch when ready.
    void Promise.all(specs.filter((s) => !decoded.has(s)).map(async (spec) => {
      let buf = bufferCache.get(spec.loadUrl) ||
        (spec.fallback ? bufferCache.get(spec.fallback) : null) || null;
      if (!buf) buf = await fetchDecode(ctx, spec.loadUrl, spec.fallback);
      if (buf && gen === playbackGenRef.current) scheduleBuf(spec, buf);
    })).catch(() => undefined);

    try { syncMonitorLevels(); } catch { /* static FX still applies */ }
    previewBus.startLoudnessTracking();
    playingRef.current = true;
    setPlaying(true);
    setTransportPhase("playing");
    startedAtRef.current = t0;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tickPlayhead);
  }

  function fitTimelineToView() {
    const el = timelineScrollRef.current;
    if (!el || totalMs <= 0) return;
    const usable = Math.max(160, el.clientWidth - 16);
    const sec = Math.max(0.5, totalMs / 1000);
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, usable / sec));
    setPxPerSec(next);
    el.scrollLeft = 0;
  }

  /**
   * Zoom engine. pxPerSecRef is the source of truth while a gesture runs, so rapid
   * calls (pinch frames, repeated taps) chain correctly instead of each reading a
   * stale zoom/scroll. The scroll target is applied in a layout effect after the
   * new width is in the DOM, so grid, clips and ruler re-scale in the same frame
   * with the anchor point (fingers, playhead or view centre) staying put.
   */
  const pendingZoomScrollRef = useRef<number | null>(null);
  function setTimelineZoom(nextRaw: number, clientX: number) {
    const el = timelineScrollRef.current;
    const z = pxPerSecRef.current;
    const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, nextRaw));
    if (Math.abs(next - z) < 0.01) return;
    if (el) {
      const rect = el.getBoundingClientRect();
      const cursorX = Math.max(0, Math.min(el.clientWidth, clientX - rect.left));
      const curScroll = pendingZoomScrollRef.current ?? el.scrollLeft;
      const timeSec = (curScroll + cursorX) / Math.max(1e-6, z);
      pendingZoomScrollRef.current = Math.max(0, timeSec * next - cursorX);
      extendTimelineReach((pendingZoomScrollRef.current + el.clientWidth * 3) / next);
    }
    pxPerSecRef.current = next;
    setPxPerSec(next);
  }
  /** Zoom timeline around a screen x position by a factor. */
  function applyTimelineZoom(factor: number, clientX: number) {
    setTimelineZoom(pxPerSecRef.current * factor, clientX);
  }

  /** -/+ buttons: zoom on press (no click delay on touch), keep zooming while held. */
  const zoomHoldRef = useRef<{ t: number; i: number } | null>(null);
  function stopZoomHold() {
    const h = zoomHoldRef.current;
    if (h) {
      window.clearTimeout(h.t);
      window.clearInterval(h.i);
      zoomHoldRef.current = null;
    }
  }
  function startZoomHold(factor: number, e: React.PointerEvent) {
    e.preventDefault();
    stopZoomHold();
    applyTimelineZoom(factor, timelineZoomAnchorX());
    const t = window.setTimeout(() => {
      const i = window.setInterval(() => applyTimelineZoom(Math.pow(factor, 0.35), timelineZoomAnchorX()), 50);
      if (zoomHoldRef.current) zoomHoldRef.current.i = i;
    }, 320);
    zoomHoldRef.current = { t, i: 0 };
  }

  /** Zoom anchor for the buttons: the playhead when it's on screen, else the middle of the view. */
  function timelineZoomAnchorX(): number {
    const el = timelineScrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const playX = (playheadMsRef.current / 1000) * pxPerSecRef.current - el.scrollLeft;
    if (playX >= 0 && playX <= el.clientWidth) return rect.left + playX;
    return rect.left + el.clientWidth / 2;
  }

  // Two-finger pinch on touch screens → zoom the timeline around the fingers (grid and clips together).
  // Native page pinch is already off on the timeline (touch-action: pan-x pan-y), so we own the gesture.
  useEffect(() => {
    const el = timelineScrollRef.current;
    if (!el) return;
    let lastDist = 0;
    let pendingFactor = 1;
    let pendingX = 0;
    let raf = 0;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const flush = () => {
      raf = 0;
      if (Math.abs(pendingFactor - 1) < 0.002) return;
      const f = pendingFactor;
      pendingFactor = 1;
      applyTimelineZoom(f, pendingX);
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        // Own the two-finger gesture from the start so the browser doesn't pan the canvas mid-pinch
        e.preventDefault();
        lastDist = dist(e.touches);
        pendingFactor = 1;
      }
    };
    const onMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || lastDist <= 0) return;
      e.preventDefault();
      const d = dist(e.touches);
      if (d <= 0) return;
      pendingFactor *= d / lastDist;
      lastDist = d;
      pendingX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        lastDist = 0;
        if (raf) {
          cancelAnimationFrame(raf);
          flush();
        }
      }
    };
    // iOS Safari: stop the page-level pinch gesture over the timeline
    const onGesture = (e: Event) => e.preventDefault();
    el.addEventListener("touchstart", onStart, { passive: false });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    el.addEventListener("gesturestart", onGesture as EventListener, { passive: false } as AddEventListenerOptions);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
      el.removeEventListener("gesturestart", onGesture as EventListener);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ctrl/Cmd+wheel or trackpad pinch over timeline → zoom (passive:false so preventDefault works)
  useEffect(() => {
    const el = timelineScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const pinch = e.ctrlKey || e.metaKey;
      // Ruler strip: always zoom on vertical wheel (no modifier required)
      const target = e.target as HTMLElement | null;
      const onRuler = Boolean(target?.closest?.("[data-console-ruler]"));
      if (!pinch && !onRuler) return;
      // Ignore pure horizontal pan gestures
      if (!pinch && onRuler && Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      const dy = e.deltaY !== 0 ? e.deltaY : e.deltaX;
      // Trackpad pinch (ctrl+wheel) uses smaller deltas; scale factor by magnitude for smoothness
      const magnitude = Math.min(40, Math.abs(dy));
      const step = 1 + magnitude * 0.004; // ~1.02–1.16
      const factor = dy > 0 ? 1 / step : step;
      applyTimelineZoom(factor, e.clientX);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // applyTimelineZoom closes over setPxPerSec/refs — stable enough for mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function togglePlay() {
    if (playingRef.current || playing || transportPhase === "preparing") {
      const ctx = audioCtxRef.current;
      if (ctx && playingRef.current) {
        const frozen =
          (ctx.currentTime - startedAtRef.current) * 1000 + offsetRef.current;
        const clamped = Math.min(Math.max(totalMs || 0, 1), Math.max(0, frozen));
        offsetRef.current = clamped;
        applyPlayheadVisual(clamped, true);
      }
      playbackGenRef.current += 1;
      playingRef.current = false;
      stopSources(); // keep FX graphs
      setPlaying(false);
      setTransportPhase("paused");
    } else {
      void startPlayback(playheadMs);
    }
  }


  function clearProducePoll() {
    if (producePollRef.current) {
      clearTimeout(producePollRef.current);
      producePollRef.current = null;
    }
    if (produceTimeoutRef.current) {
      clearTimeout(produceTimeoutRef.current);
      produceTimeoutRef.current = null;
    }
    produceActiveRef.current = false;
  }

  const pollProduceOnce = useCallback(async (): Promise<"complete" | "failed" | "pending" | "error"> => {
    if (!projectId) return "error";
    try {
      // Advance the job on the server (status route is read-only; worker may be offline).
      // GET /api/jobs/:id runs tickProduceJob for queued/processing PRODUCE_SONG.
      const pollJobId = produceJobIdRef.current || produceJobId;
      if (pollJobId) {
        try {
          const jr = await fetch(`/api/jobs/${pollJobId}`);
          const jj = await jr.json().catch(() => ({})) as ApiJson;
          if (jr.ok) {
            const stGate = String(jj.status || "").toLowerCase();
            if (jj.status) setProduceJobStatus(String(jj.status));
            // Only show engine stages after the worker has claimed the job.
            // Queued jobs must not display arranging@80% from stale/default progress.
            if (stGate === "queued" || stGate === "pending" || !stGate) {
              setProduceStage("queued");
              setProduceProgress(5);
            } else if (stGate === "processing" || stGate === "running") {
              if (jj.stage) setProduceStage(String(jj.stage));
              if (typeof jj.progress === "number" && Number.isFinite(jj.progress)) {
                setProduceProgress(Math.max(5, Math.min(99, Math.round(jj.progress))));
              }
            } else if (stGate === "complete" || stGate === "completed") {
              if (jj.stage) setProduceStage(String(jj.stage));
              if (typeof jj.progress === "number" && Number.isFinite(jj.progress)) {
                setProduceProgress(Math.max(0, Math.min(100, Math.round(jj.progress))));
              }
            }
            // Honest progress: detect stuck queue / dead processing (worker never advances)
            {
              const stNow = String(jj.status || "").toLowerCase();
              const stageNow = String(jj.stage || "").toLowerCase();
              const progNow =
                typeof jj.progress === "number" && Number.isFinite(jj.progress)
                  ? Math.round(jj.progress)
                  : produceLastChangeRef.current.progress;
              const prev = produceLastChangeRef.current;
              // Activity also counts the engine's message and heartbeat, not just progress %:
              // long vocal processing can sit at the same % while still working.
              const outNow = (jj.output_data || {}) as Record<string, unknown>;
              const beatNow = `${String(outNow.message || "")}|${String(outNow.tick_lock_at || "")}`;
              const changed =
                progNow !== prev.progress ||
                stageNow !== prev.stage ||
                stNow !== prev.status ||
                beatNow !== (prev.beat || "");
              if (changed) {
                produceLastChangeRef.current = {
                  at: Date.now(),
                  progress: progNow,
                  stage: stageNow,
                  status: stNow,
                  beat: beatNow,
                };
              } else if (prev.at > 0) {
                const idleMs = Date.now() - prev.at;
                // Queued too long → worker never claimed
                if (stNow === "queued" && idleMs > 90_000) {
                  // Do not clear ref mid-poll chain incorrectly; fail this run explicitly
                  produceJobIdRef.current = null;
                  setProduceJobId(null);
                  setProduceUi("failed");
                  setProduceStage("failed");
                  setProduceError(
                    "Production never started — the studio engine did not pick up this job. Tap Produce again. If it keeps happening, check the Railway worker."
                  );
                  setProduceProgress(0);
                  return "failed";
                }
                // Heavy mixing can block the worker's heartbeat for a while; keep
                // waiting with a calm note instead of abandoning a live job.
                if ((stNow === "processing" || stNow === "running") && idleMs > 4 * 60_000) {
                  setProduceStage("Still mixing — heavy section, hang tight…");
                }
                // Processing but no stage/progress change → worker died mid-job
                if (
                  (stNow === "processing" || stNow === "running") &&
                  idleMs > 20 * 60_000
                ) {
                  produceJobIdRef.current = null;
                  setProduceJobId(null);
                  setProduceUi("failed");
                  setProduceStage("failed");
                  setProduceError(
                    "Production stalled on the studio engine (no progress for several minutes). Your recordings are safe — cancel if needed, then tap Produce again."
                  );
                  return "failed";
                }
              }
            }
            if (jj.status === "failed" || jj.status === "FAILED") {
              setProduceJobId(null);
              setProduceError(humanProduceError(jj.error, jj.stage));
              setProduceUi("failed");
              setProduceProgress(100);
              return "failed";
            }
            if (
              (jj.status === "complete" || jj.status === "completed") &&
              (jj.output_data?.master_url ||
                jj.output_data?.master_path ||
                jj.output_data?.master_storage_path ||
                jj.output_data?.masterPath)
            ) {
              // Fall through to status for signed master URL
            }
          }
        } catch {
          /* still poll status */
        }
      }

      const sr = await fetch(`/api/projects/${projectId}/status`);
      const st = await sr.json().catch(() => ({})) as ApiJson;
      if (!sr.ok) return "error";

      const jobs = (st.jobs || []) as {
        id?: string;
        type?: string;
        status?: string;
        stage?: string;
        progress?: number;
        error?: string;
        output_data?: Record<string, unknown>;
      }[];
      // Strict tracking via REF (not React state) so Produce again cannot race and
      // complete against a previous job before setProduceJobId commits.
      const activeJobId = produceJobIdRef.current || produceJobId;
      const tracked =
        activeJobId ? jobs.find((j) => j.id === activeJobId) : undefined;
      const trackedStatus = String(tracked?.status || "").toLowerCase();

      if (activeJobId && tracked && trackedStatus === "failed") {
        setProduceError(humanProduceError(tracked.error, tracked.stage));
        setProduceUi("failed");
        setProduceProgress(100);
        return "failed";
      }

      let produceJob = tracked;
      if (!produceJob && !activeJobId) {
        // Resume path only (no active job id yet): prefer in-flight, never a completed old master
        produceJob = jobs.find(
          (j) =>
            j.type === "PRODUCE_SONG" &&
            ["queued", "processing", "running"].includes(String(j.status || "").toLowerCase())
        );
        if (produceJob?.id) {
          produceJobIdRef.current = String(produceJob.id);
          setProduceJobId(String(produceJob.id));
        }
      }

      const stGate2 = String(produceJob?.status || "").toLowerCase();
      if (produceJob?.status) setProduceJobStatus(String(produceJob.status));
      if (stGate2 === "queued" || stGate2 === "pending" || !stGate2) {
        setProduceStage("queued");
        setProduceProgress(5);
      } else if (stGate2 === "processing" || stGate2 === "running") {
        if (produceJob?.stage) setProduceStage(String(produceJob.stage));
        if (typeof produceJob?.progress === "number" && Number.isFinite(produceJob.progress)) {
          setProduceProgress(Math.max(5, Math.min(99, Math.round(produceJob.progress))));
        }
      } else {
        if (produceJob?.stage) setProduceStage(String(produceJob.stage));
        if (typeof produceJob?.progress === "number" && Number.isFinite(produceJob.progress)) {
          setProduceProgress(Math.max(0, Math.min(100, Math.round(produceJob.progress))));
        }
      }

      const jobStatus = (produceJob?.status || "").toLowerCase();

      if (jobStatus === "failed") {
        setProduceError(humanProduceError(produceJob?.error, produceJob?.stage));
        setProduceUi("failed");
        return "failed";
      }

      const masterReady =
        Boolean(st.master_url) ||
        (st.master?.audio_path &&
          typeof st.master.audio_path === "string" &&
          !String(st.master.audio_path).startsWith("http") &&
          !String(st.master.audio_path).startsWith("mock://"));

      // Complete only when THIS job is completed AND it looks like a real new finish
      // (not a stale completed row or project still pointing at the previous master).
      if (jobStatus === "complete" || jobStatus === "completed") {
        // Must be the job we started — never adopt another completed PRODUCE_SONG
        if (activeJobId && produceJob?.id && String(produceJob.id) !== String(activeJobId)) {
          return "pending";
        }
        if (!activeJobId) {
          // No intentional produce session — do not auto-complete from history
          return "pending";
        }
        const out = (produceJob?.output_data || {}) as Record<string, unknown>;
        // Worker writes master_storage_path (R2 key); legacy keys kept for older jobs
        const jobHasMaster = Boolean(
          out.master_storage_path ||
            out.master_path ||
            out.master_url ||
            out.masterPath ||
            out.mix_storage_path
        );
        const completedAtMs = (() => {
          const raw = (produceJob as { completed_at?: string } | undefined)?.completed_at
            || (out.completed_at as string | undefined);
          const n = raw ? Date.parse(String(raw)) : NaN;
          return Number.isFinite(n) ? n : 0;
        })();
        const started = produceStartedAtRef.current || 0;
        // Must have finished AFTER this Produce click (strict — no 5%→100% on old master)
        if (started) {
          if (!completedAtMs) {
            // Complete without completed_at is suspicious; keep waiting one more cycle
            return "pending";
          }
          if (completedAtMs < started - 2_000) {
            return "pending";
          }
        }
        if (!jobHasMaster) {
          return "pending";
        }
        // Prefer THIS job's signed master — avoid project-level previous master
        let url =
          (typeof out.master_url === "string" && out.master_url.startsWith("http")
            ? out.master_url
            : null) || null;
        if (!url) {
          try {
            // Resolve via status API with job context if possible
            url = await resolveMasterPlayUrl();
          } catch {
            url = null;
          }
        }
        // Only use project master_url if it changed after we started produce
        if (!url && st.master_url) {
          const masterCreated = st.master?.created_at
            ? Date.parse(String(st.master.created_at))
            : 0;
          if (!started || !masterCreated || masterCreated >= started - 2_000) {
            url = String(st.master_url);
          }
        }
        if (!url) {
          // Job finished with storage path but URL not ready — stay producing, not "complete" with old audio
          setProduceStage(String(produceJob?.stage || "export"));
          setProduceProgress(96);
          setProduceUi("producing");
          return "pending";
        }
        if (url) setMasterUrl(url);
        if (produceJob?.id) {
          setMasterJobId(String(produceJob.id));
          // Remember the open unlock modal so a refresh can reopen it.
          writeProduceModalFlag(projectId, String(produceJob.id));
        }
        setProduceStage("complete");
        setProduceProgress(100);
        setProduceUi("complete");
        setProduceError(null);
        return "complete";
      }

      if (jobStatus === "queued" || jobStatus === "processing" || jobStatus === "running") {
        setProduceUi("producing");
        return "pending";
      }

      // produceJobId set but not in list yet (just enqueued) — keep waiting
      return "pending";
    } catch {
      return "error";
    }
  }, [projectId, produceJobId]);

  const scheduleProducePoll = useCallback(() => {
    clearProducePoll();
    produceActiveRef.current = true;
    const PRODUCE_CLIENT_TIMEOUT_MS = 120 * 60 * 1000; // 120 min hard client timeout
  const PRODUCE_CLIENT_WARN_MS = 12 * 60 * 1000; // show stronger cancel hint
  const PRODUCE_POLL_MS = 4000;
    // Full AP engine often exceeds 10m (restore + arrange + mix + master). Align with worker ceiling.
    const PRODUCE_MAX_MS = 30 * 60 * 1000;
    const tick = async () => {
      if (!produceActiveRef.current) return;
      if (Date.now() - produceStartedAtRef.current > PRODUCE_MAX_MS) {
        // Soft timeout: re-check once. If worker still processing, keep waiting — do not mark failed.
        const result = await pollProduceOnce();
        if (result === "complete" || result === "failed") {
          produceActiveRef.current = false;
          return;
        }
        if (result === "pending") {
          // Extend another 15m while job is still alive on the server
          produceStartedAtRef.current = Date.now() - PRODUCE_MAX_MS + 15 * 60 * 1000;
          setProduceError(
            "Still producing on the server — this can take a while on longer songs. Leave this open; progress will update."
          );
          setProduceUi("producing");
          producePollRef.current = setTimeout(() => void tick(), PRODUCE_POLL_MS);
          return;
        }
        setProduceUi("failed");
        setProduceError(
          "This is taking longer than expected. Tap Produce again to start a fresh job — your recordings are safe."
        );
        produceActiveRef.current = false;
        return;
      }
      const result = await pollProduceOnce();
      if (result === "complete" || result === "failed") {
        produceActiveRef.current = false;
        return;
      }
      producePollRef.current = setTimeout(() => void tick(), PRODUCE_POLL_MS);
    };
    producePollRef.current = setTimeout(() => void tick(), PRODUCE_POLL_MS);
  }, [pollProduceOnce]);

  // Resume produce / master on open
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      try {
        const sr = await fetch(`/api/projects/${projectId}/status`);
        if (!sr.ok || cancelled) return;
        const st = await sr.json().catch(() => ({})) as ApiJson;
        const jobs = (st.jobs || []) as {
          id?: string;
          type?: string;
          status?: string;
          stage?: string;
          error?: string;
        }[];
        // Prefer newest in-flight PRODUCE_SONG; never pretend a dead job is actively producing
        const produceJobs = jobs.filter((j) => j.type === "PRODUCE_SONG");
        const inflight = produceJobs.find((j) => {
          const s = (j.status || "").toLowerCase();
          return s === "queued" || s === "processing" || s === "running";
        });
        const produceJob = inflight || produceJobs[0];
        const js = (produceJob?.status || "").toLowerCase();
        if (produceJob?.id) setProduceJobId(String(produceJob.id));
        if (js === "queued" || js === "processing" || js === "running") {
          // Judge by the engine's last heartbeat, not total job age: big sessions
          // legitimately run well past 8 min while layering many choir/double tracks.
          const pj = produceJob as {
            started_at?: string;
            created_at?: string;
            output_data?: { tick_lock_at?: string } | null;
          };
          const toMs = (v?: string | null) => {
            const n = v ? Date.parse(String(v)) : 0;
            return Number.isFinite(n) ? n : 0;
          };
          const anchorMs = Math.max(
            toMs(pj?.output_data?.tick_lock_at),
            toMs(pj?.started_at),
            toMs(pj?.created_at)
          );
          const idleMs = anchorMs ? Date.now() - anchorMs : 0;
          if (idleMs > 20 * 60_000 && js !== "queued") {
            setProduceUi("failed");
            setProduceStage("failed");
            setProduceError(
              "A previous produce run stalled. Your recordings are safe — tap Produce to start a fresh job."
            );
          } else {
            setProduceUi("producing");
            setProduceStage(js === "queued" ? "queued" : (produceJob?.stage || "queued"));
            produceStartedAtRef.current = Date.now();
            produceLastChangeRef.current = {
              at: Date.now(),
              progress: 0,
              stage: String(produceJob?.stage || js),
              status: js,
            };
            scheduleProducePoll();
          }
        } else if (js === "failed") {
          setProduceUi("failed");
          setProduceError(
            humanProduceError(
              (produceJob as { error?: string } | undefined)?.error,
              produceJob?.stage
            )
          );
          setProduceStage("failed");
        } else if (st.master_url) {
          setMasterUrl(String(st.master_url));
          if (produceJob?.id) {
          setMasterJobId(String(produceJob.id));
          // Remember the open unlock modal so a refresh can reopen it.
          writeProduceModalFlag(projectId, String(produceJob.id));
        }
          // Keep master available but do not force the result panel open on every visit
          setProduceStage("complete");
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
      clearProducePoll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function resolveMasterPlayUrl(): Promise<string | null> {
    if (!projectId) return null;
    for (let i = 0; i < 6; i++) {
      try {
        const sr = await fetch(`/api/projects/${projectId}/status`);
        const st = await sr.json().catch(() => ({})) as ApiJson;
        if (!sr.ok) break;
        if (st.master_url && typeof st.master_url === "string") {
          return st.master_url;
        }
        const alt = st.master?.url || st.audio_url;
        if (alt && typeof alt === "string") return alt;
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 900));
    }
    return null;
  }

  async function cancelProduce(reason: "user" | "timeout" = "user") {
    const jobId = produceJobIdRef.current || produceJobId;
    clearProducePoll();
    produceJobIdRef.current = null;
    setProduceJobId(null);
    setProduceUi("failed");
    setProduceError(
      reason === "timeout"
        ? "Production timed out after 120 minutes. Tap Produce again to start a new job — your recordings are safe."
        : "Production cancelled. Your recordings are safe — tap Produce when you want to try again."
    );
    setProduceStage("failed");
    if (projectId) {
      try {
        await fetch(`/api/projects/${projectId}/produce/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId }),
        });
      } catch {
        /* UI already exited producing */
      }
    }
  }

  /**
   * Produce entry point. `opts.fresh === true` (the modal's "Produce again") always starts a
   * brand-new job. A plain Produce tap first reopens the latest finished produce's unlock
   * modal, or resumes progress of an in-flight job, instead of starting another one.
   * `opts` is `unknown` so a bare onClick handler reference (event arg) still type-checks.
   */
  async function startConsoleProduce(opts?: unknown) {

    if (!projectId) return;
    const fresh = Boolean(
      opts && typeof opts === "object" && (opts as { fresh?: unknown }).fresh === true
    );
    if (!fresh) {
      // Job already running in this tab: keep it, just show its progress.
      if (produceUi === "producing" || produceUi === "starting") return;
      // Finished produce already loaded in this tab: reopen its modal.
      if (masterUrl && masterJobId) {
        produceJobIdRef.current = masterJobId;
        setProduceJobId(masterJobId);
        setProduceStage("complete");
        setProduceProgress(100);
        setProduceError(null);
        setProduceUi("complete");
        writeProduceModalFlag(projectId, masterJobId);
        return;
      }
      const latest = (await fetchLatestProduceJob(projectId)) || latestProduceJobRef.current;
      if (latest) latestProduceJobRef.current = latest;
      if (latest && isProduceJobActive(latest.status)) {
        // Resume the in-flight job instead of starting a parallel one.
        produceStartedAtRef.current = produceStartedAtRef.current || Date.now();
        produceJobIdRef.current = latest.jobId;
        setProduceJobId(latest.jobId);
        setProduceJobStatus(latest.status);
        setProduceStage(latest.status === "queued" ? "queued" : "producing");
        setProduceError(null);
        setProduceUi("producing");
        scheduleProducePoll();
        return;
      }
      if (latest && isProduceJobDone(latest.status) && latest.masterUrl) {
        produceJobIdRef.current = latest.jobId;
        setProduceJobId(latest.jobId);
        setMasterUrl(latest.masterUrl);
        setMasterJobId(latest.jobId);
        setProduceStage("complete");
        setProduceProgress(100);
        setProduceError(null);
        setProduceUi("complete");
        writeProduceModalFlag(projectId, latest.jobId);
        return;
      }
      // No finished produce (or the latest failed): produce as before.
    }
    clearProduceModalFlag(projectId);
    // Allow restart while stuck on producing: cancel in-flight UI + server job first
    if (produceUi === "producing" || produceUi === "starting") {
      try {
        await cancelProduce("user");
      } catch {
        /* continue to new job */
      }
    }

    setProduceUi("starting");
    setProduceError(null);
    setMasterUrl(null);
    setMasterJobId(null);
    setMasterPlaying(false);

    let planTasks: PlanTaskRow[] = [];
    const clipLayoutTaskIds = new Set<string>();
    try {
      const tr = await fetch(`/api/projects/${projectId}/recording-tasks?all=1`);
      const tj = await tr.json().catch(() => ({})) as ApiJson;
      if (tr.ok && Array.isArray(tj.tasks)) {
        for (const tk of tj.tasks as Record<string, unknown>[]) {
          const meta = (tk.metadata || {}) as Record<string, unknown>;
          if (Array.isArray(meta.console_clips) && meta.console_clips.length > 0) {
            clipLayoutTaskIds.add(String(tk.id));
          }
        }
        planTasks = (tj.tasks as Record<string, unknown>[]).map((tk) => ({
          id: String(tk.id),
          type: String(tk.type || "lead"),
          title: (tk.title as string) || null,
          status: String(tk.status || "pending"),
          start_ms: (tk.start_ms as number) ?? null,
          end_ms: (tk.end_ms as number) ?? null,
          required: (tk.required as boolean) ?? null,
          active: (tk.active as boolean) ?? null,
          selected_in_plan: (tk.selected_in_plan as boolean) ?? null,
        }));
        const ready = produceReadinessFromTasks(planTasks);
        if (!ready.canProduce) {
          setProduceUi("failed");
          setProduceError(ready.reason);
          return;
        }
      } else if (!layers.some((l) => Boolean(l.audioUrl))) {
        setProduceUi("failed");
        setProduceError("Record at least one selected part before producing.");
        return;
      }
    } catch {
      if (!layers.some((l) => Boolean(l.audioUrl))) {
        setProduceUi("failed");
        setProduceError("Record at least one selected part before producing.");
        return;
      }
    }

    // Fresh produce: stop polling the previous job and clear its id
    clearProducePoll();
    produceActiveRef.current = false;
    produceJobIdRef.current = null;
    setProduceJobId(null);
    setProduceJobStatus("queued");
    setProduceProgress(0);
    setProduceError(null);
    setProduceStage("queued");
    setProduceUi("producing");
    produceLastChangeRef.current = { at: Date.now(), progress: 0, stage: "queued", status: "queued" };

    // Shared prep (same as Booth) — originals kept; new WAV take selected when needed
    try {
      if (planTasks.length) {
        await prepareTakesForProduce({
          tasks: planTasks.map((t) => ({
            ...t,
            hasConsoleClips: clipLayoutTaskIds.has(t.id),
          })),
          onStage: (s) => setProduceStage(s),
        });
      }
    } catch {
      /* server normalizeToInternalPcm is still authoritative */
    }

    try {
      const res = await fetch(`/api/projects/${projectId}/produce`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Produce = everything audible in the Console: all non-muted clips/tracks,
        // with the mixer's mute/solo state applied explicitly on the server.
        body: JSON.stringify({
          force: true,
          muted_task_ids: Object.keys(mutedRef.current).filter(
            (id) => mutedRef.current[id] && id !== "beat"
          ),
          solo_task_ids: Object.keys(soloIdsRef.current).filter(
            (id) => soloIdsRef.current[id] && id !== "beat"
          ),
        }),
      });
      const j = await res.json().catch(() => ({})) as ApiJson;
      if (!res.ok) {
        const msg =
          typeof j.error === "string"
            ? j.error
            : typeof j.message === "string"
              ? j.message
              : "AP couldn’t start production.";
        throw new Error(String(msg).replace(/\bRoEx\b/gi, "AP"));
      }
      const jid = j.jobId || j.job_id;
      if (!jid) {
        throw new Error(
          "Production job was not created. Check your connection and try Produce again."
        );
      }
      // Always wait for THIS job — never short-circuit on a prior master_url.
      // Set ref BEFORE scheduleProducePoll so the first poll cannot match an old completed job.
      produceStartedAtRef.current = Date.now();
      produceJobIdRef.current = String(jid);
      setProduceJobId(String(jid));
      // Job exists but worker has not claimed yet — never show arrange progress here
      setProduceJobStatus("queued");
      setProduceStage("queued");
      setProduceProgress(5);
      if (j.deduped) {
        console.warn("[produce] unexpected dedupe on force Produce again", jid, j);
      }
      // Do not GET /api/jobs here — that can tick inline and race the worker. Polling handles status.
      if (produceTimeoutRef.current) clearTimeout(produceTimeoutRef.current);
      produceTimeoutRef.current = setTimeout(() => {
        if (produceActiveRef.current) void cancelProduce("timeout");
      }, PRODUCE_CLIENT_TIMEOUT_MS);
      scheduleProducePoll();
    } catch (e) {
      setProduceUi("failed");
      setProduceError(
        e instanceof Error
          ? e.message.replace(/\bRoEx\b/gi, "AP")
          : "AP couldn’t start production."
      );
    }
  }

  function dismissProducePanel() {
    try {
      masterAudioRef.current?.pause();
    } catch {
      /* */
    }
    setMasterPlaying(false);
    setProduceUi("idle");
    setProduceError(null);
    // User closed the modal: do not auto-reopen it after a refresh.
    clearProduceModalFlag(projectId);
  }

  // Escape closes the "Your song is ready" panel (same path as its Close button, so the
  // sessionStorage reopen flag is cleared). Latest dismiss fn kept in a ref so the
  // listener does not re-bind every render.
  const dismissProducePanelRef = useRef<() => void>(() => {});
  useEffect(() => {
    dismissProducePanelRef.current = dismissProducePanel;
  });
  useEffect(() => {
    if (produceUi !== "complete" || paywallOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismissProducePanelRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [produceUi, paywallOpen]);


  /** Artist finish: bounce timeline + FX + automation to WAV (does not run Produce). */
  async function exportSessionBounce() {
    if (exportBusy) return;
    // Same unlock flow as the Produce/download path: the Console mix export is
    // gated behind the song unlock (paywall / ?paywall=1 / ?unlocked=1).
    // Users with enough AP credits unlock via credits instead of the paywall.
    if (projectId && !songUnlocked) {
      const unlocked = await ensureSongUnlocked();
      if (!unlocked) {
        setPaywallOpen(true);
        setEditMsg("Unlock this song ($4.99) to export the mix.");
        return;
      }
    }
    setExportBusy(true);
    setEditMsg("Exporting your mix…");
    try {
      // Snapshot the current arrangement, not Booth takes or stale task selections.
      const exportLayers = layersRef.current;
      const exportFx = fxByIdRef.current;
      const mutes = mutedRef.current;
      const solo = soloIdRef.current;
      const bounceLayers: {
        id: string;
        kind: "beat" | "vocal";
        startMs: number;
        endMs?: number;
        offsetMs?: number;
        audioUrl: string;
        label?: string;
        fallbackUrl?: string | null;
        automationTrackId?: string;
        fx?: Record<string, number>;
        muted?: boolean;
        phraseCleanup?: number;
      }[] = [];

      // Beat
      if (beatUrl) {
        const beatMuted =
          !!mutes["beat"] || (!!solo && solo !== "beat");
        const fx = exportFx["beat"] || DEFAULT_TRACK_FX;
        bounceLayers.push({
          id: "beat",
          kind: "beat",
          startMs: 0,
          audioUrl: beatUrl,
          label: "Beat",
          automationTrackId: "beat",
          fallbackUrl: projectId
            ? `/api/projects/${projectId}/beat/download?preview=1`
            : null,
          fx: { ...(fx as unknown as Record<string, number>) },
          muted: beatMuted,
          phraseCleanup: 0,
        });
      }

      // Vocals — expand multi-clip tracks so splits are not dropped
      for (const l of exportLayers) {
        const fx = exportFx[l.id] || DEFAULT_TRACK_FX;
        const trackMuted =
          !!mutes[l.id] || (!!solo && solo !== l.id);
        // Same regions as playback: empty/deleted lanes have no clips.
        const clips = clipsForLayer(l);
        for (const c of clips) {
          const recProxy =
            c.recordingId != null
              ? `/api/recordings/${c.recordingId}/audio`
              : null;
          // Never ask a task for its selected/latest Booth take: only this region's audio.
          const primary = recProxy || c.audioUrl || "";
          bounceLayers.push({
            id: clips.length > 1 ? `${l.id}::${c.id}` : l.id,
            kind: "vocal",
            startMs: c.startMs || 0,
            endMs: c.endMs,
            offsetMs: c.offsetMs || 0,
            audioUrl: primary,
            label: `${l.label || l.id}${clips.length > 1 ? ` clip` : ""}`,
            // Parent task id so split clips still receive track automation / FX rides
            automationTrackId: l.id,
            fallbackUrl: c.audioUrl && c.audioUrl !== primary ? c.audioUrl : null,
            fx: { ...(fx as unknown as Record<string, number>) },
            muted: trackMuted,
            phraseCleanup: fx.phraseCleanup || 0,
          });
        }
      }

      if (!bounceLayers.length) {
        setEditMsg("Nothing to export — add a beat or vocal first.");
        setExportBusy(false);
        return;
      }

      // Content length: farthest clip end (not just totalMs scroll width)
      let contentEnd = Math.max(totalMs || 0, durationMs || 0, 5000);
      for (const l of exportLayers) {
        contentEnd = Math.max(contentEnd, Number(l.endMs) || 0);
        if (l.clips) {
          for (const c of l.clips) {
            contentEnd = Math.max(contentEnd, Number(c.endMs) || 0);
          }
        }
      }

      const result = await bounceSessionToWavDetailed({
        layers: bounceLayers,
        durationMs: contentEnd,
        automation: automationDocRef.current,
        strict: true,
        onProgress: (p) => {
          if (p < 1) setEditMsg(`Exporting your mix… ${Math.round(p * 100)}%`);
        },
      });
      // Master the bounced Console mix with the AP mastering agent
      // (same chain as the Produce master stage) before downloading.
      let exportBlob = result.blob;
      let mastered = false;
      if (result.pcm) {
        setEditMsg("Mastering your mix…");
        // Let the "Mastering…" message paint before the synchronous DSP pass.
        await new Promise((r) => setTimeout(r, 30));
        try {
          // Same master bus + genre loudness target as Produce; 24-bit WAV
          // like the produced master (was 16-bit, genre-blind −10 LUFS).
          const master = masterSessionPcm(result.pcm, {
            bpm: tempoBpm ?? null,
            genre: projectGenre ?? null,
          });
          exportBlob = encodeWavStereo(
            master.pcm.left,
            master.pcm.right,
            master.pcm.sampleRate || result.pcm.sampleRate,
            24
          );
          mastered = true;
        } catch (masterErr) {
          // Never lose the export to a mastering failure: fall back to the
          // unmastered bounce and say so.
          console.warn("[console-export] mastering failed, exporting bounce", masterErr);
          result.notes.push("mastering unavailable — exported unmastered mix");
        }
      }
      const name = `${(titleDraft || projectTitle || "session").replace(/[^\w\-]+/g, "_")}-export.wav`;
      downloadBlob(exportBlob, name);
      const note =
        result.notes.length > 0 ? ` (${result.notes[0]})` : "";
      setEditMsg(
        `Mix exported — ${result.included.length} track(s) rendered.${mastered ? " (mastered)" : ""}${note}`
      );
    } catch (e) {
      setEditMsg(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExportBusy(false);
    }
  }

  // Returning from checkout: the Whop callback sends buyers back here with ?unlocked=1 / ?pay=...
  useEffect(() => {
    if (typeof window === "undefined") return;
    const q = new URLSearchParams(window.location.search);
    if (q.get("pay")) trackProductEvent("checkout_return", { surface: "console", pay: q.get("pay") });
    if (q.get("unlocked") === "1") {
      setSongUnlocked(true);
      setPaywallOpen(false);
      setPayNotice("Payment received. Your song is unlocked: download WAV or MP3 below.");
    } else if (q.get("pay") === "pending") {
      setPayNotice("Payment is still confirming. Refresh in a minute; your download unlocks automatically.");
    } else if (q.get("pay") === "failed") {
      setPayNotice("Payment didn't go through. You haven't been charged for this song; try again below.");
    }
    if (q.get("paywall") === "1") setPaywallOpen(true);
  }, []);

  async function downloadMaster(format: "wav" | "mp3" = "wav") {
    if (!projectId) return;
    // If the song is not unlocked yet, try the credits unlock (charges credits)
    // before falling back to the paywall.
    if (!songUnlocked) {
      await ensureSongUnlocked();
    }
    setDownloadBusy(true);
    setProduceError(null);
    let result: Awaited<ReturnType<typeof forceDownloadFromApi>>;
    try {
      result = await forceDownloadFromApi(
        projectId,
        format,
        `${titleDraft || projectTitle || "song"}.${format}`
      );
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : "Download failed" };
    } finally {
      // Never leave the button stuck on "…"
      setDownloadBusy(false);
    }
    if (result.ok) setSongUnlocked(true);
    if (!result.ok) {
      if (result.code === "PAYWALL") {
        setPaywallOpen(true);
        setProduceError(null);
        return;
      }
      if (format === "mp3") {
        setProduceError(
          result.error || "MP3 is not ready yet — try Download WAV."
        );
      } else {
        setProduceError(result.error || "Download not available yet.");
      }
    }
  }

  function toggleMasterPlay() {
    const a = masterAudioRef.current;
    if (!a || !masterUrl) return;
    if (a.paused) {
      void a.play();
      setMasterPlaying(true);
    } else {
      a.pause();
      setMasterPlaying(false);
    }
  }

  /** Preview player: jump to a time (seconds), clamped to the song length. */
  function seekMaster(sec: number) {
    const a = masterAudioRef.current;
    if (!a || !masterUrl) return;
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : masterDur;
    const next = Math.max(0, Math.min(dur > 0 ? dur - 0.05 : sec, sec));
    try {
      a.currentTime = next;
    } catch {
      /* not seekable yet */
    }
    setMasterTime(next);
  }
  function skipMaster(deltaSec: number) {
    const a = masterAudioRef.current;
    seekMaster((a?.currentTime ?? masterTime) + deltaSec);
  }
  /** Tap or drag on the preview progress bar to scrub. */
  const masterScrubRef = useRef<HTMLDivElement | null>(null);
  function masterScrubAt(clientX: number) {
    const el = masterScrubRef.current;
    if (!el || !(masterDur > 0)) return;
    const r = el.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    seekMaster(f * masterDur);
  }

  /** Max seekable time — prefer real content length, never a short sticky default. */
  function seekCeilingMs(): number {
    return Math.max(totalMs || 0, durationMs || 0, contentMs || 0, 8_000);
  }

  /**
   * Move the playhead needle in the DOM.
   * CRITICAL: do NOT write offsetRef here during playback ticks.
   * offsetRef is the *start* anchor for: elapsed = (now - startedAt)*1000 + offsetRef
   * Writing current time into offsetRef every frame compounds and races the needle.
   */
  function applyPlayheadVisual(ms: number, syncReact: boolean) {
    const ceiling = Math.max(totalMs || 0, durationMs || 0, 1);
    const clamped = Math.max(0, Math.min(ceiling, ms));
    playheadMsRef.current = clamped;
    const el = playheadElRef.current;
    if (el) {
      el.style.transform = `translate3d(${(clamped / 1000) * pxPerSecRef.current}px, 0, 0)`;
    }
    if (syncReact) {
      setPlayheadMs(clamped);
      playheadStateThrottleRef.current = clamped;
    }
  }

  /**
   * Map a pointer's clientX to song time using the scroll container
   * (correct when scrolled — sticky ruler getBoundingClientRect alone is wrong).
   */
  function clientXToTimelineMs(clientX: number): number {
    const scroll = timelineScrollRef.current;
    if (scroll) {
      const rect = scroll.getBoundingClientRect();
      const x = clientX - rect.left + scroll.scrollLeft;
      return (x / pxPerSecRef.current) * 1000;
    }
    return 0;
  }

  function seekTo(ms: number) {
    const ceiling = Math.max(totalMs || 0, durationMs || 0, seekCeilingMs());
    const clamped = Math.max(0, Math.min(ceiling, ms));
    offsetRef.current = clamped;
    applyPlayheadVisual(clamped, true);
    if (playingRef.current || playing) {
      void startPlayback(clamped);
    }
  }

  function seekFromClientX(clientX: number) {
    seekTo(clientXToTimelineMs(clientX));
  }

  function nudgePan(trackId: string, delta: number) {
    if (!trackId) return;
    setFxById((prev) => {
      const cur = prev[trackId] || { ...DEFAULT_TRACK_FX };
      const nextPan = Math.max(-1, Math.min(1, (Number(cur.pan) || 0) + delta));
      const next = { ...cur, pan: Math.round(nextPan * 20) / 20 };
      if (next.pan !== cur.pan) {
        pushConsoleHistory({
          kind: "fx",
          label: "Pan",
          id: trackId,
          before: { ...cur },
          after: { ...next },
        });
      }
      void persistFx(trackId, next);
      return { ...prev, [trackId]: next };
    });
  }

  function setPan(trackId: string, value: number, commit = false) {
    if (!trackId) return;
    const pan = Math.max(-1, Math.min(1, Math.round(value * 100) / 100));
    setFxById((prev) => {
      const cur = prev[trackId] || { ...DEFAULT_TRACK_FX };
      const next = { ...cur, pan };
      if (commit && next.pan !== cur.pan) {
        pushConsoleHistory({
          kind: "fx",
          label: "Pan",
          id: trackId,
          before: { ...cur },
          after: { ...next },
        });
        void persistFx(trackId, next);
      }
      return { ...prev, [trackId]: next };
    });
  }

  /**
   * Console play uses HTMLAudio for beat + vocals (mobile-reliable).
   * Mixer faders and Track FX Gain both write the same trackFx.gainDb.
   *
   * DAW-style headroom: HTMLAudio.volume is capped at 1.0, so unity (0 dB)
   * is mapped below full scale. That way:
   *  - raising a vocal fader is audible over the beat
   *  - lowering the beat fader actually reduces level
   * Without headroom, 0 dB = volume 1 for every track and the hotter beat
   * always buries dry vocals (solo still sounds fine).
   */
  function syncMonitorLevels(opts?: { trackId?: string }) {
    const masterLin = Math.pow(
      10,
      Math.max(-24, Math.min(6, masterGainDbRef?.current ?? masterGainDb)) / 20
    );
    const only = opts?.trackId;
    // ~ -5.2 dB reference so +6 dB still fits in HTMLAudio 0–1
    const HEADROOM = 0.55;
    // When any vocal is in the mix, ease the beat slightly (common DAW balance)
    let anyVocalOn = false;
    try {
      for (const tr of tracks) {
        if (tr.kind === "vocal" && isAudible(tr.id, "vocal")) {
          anyVocalOn = true;
          break;
        }
      }
    } catch {
      anyVocalOn = false;
    }
    const beatMixPad = anyVocalOn ? 0.72 : 1; // extra ~ -2.8 dB on beat under vocals

    const levelFor = (trackId: string, kind: "beat" | "vocal") => {
      const fx = fxByIdRef.current[trackId] || DEFAULT_TRACK_FX;
      const audible = isAudible(trackId, kind);
      const gainDb = Math.max(-24, Math.min(12, Number(fx.gainDb) || 0));
      let linRaw = audible ? Math.pow(10, gainDb / 20) * masterLin : 0;
      if (kind === "beat" && audible) linRaw *= beatMixPad;
      // HTML element volume
      const lin = Math.max(0, Math.min(1, linRaw * HEADROOM));
      return { audible, gainDb, lin, linRaw };
    };

    // Beat HTMLAudio
    if ((!only || only === "beat") && monitorAudioRef.current) {
      try {
        const { audible, lin } = levelFor("beat", "beat");
        monitorAudioRef.current.volume = lin;
        monitorAudioRef.current.muted = !audible || lin <= 0.0001;
      } catch {
        /* */
      }
    }

    // Vocal HTMLAudio elements (tagged with data-track-id)
    for (const a of vocalAudioRefs.current) {
      if (!a) continue;
      let tid = "";
      try {
        tid = a.dataset.trackId || "";
      } catch {
        tid = "";
      }
      if (only && tid && tid !== only) continue;
      // If untagged but only one vocal element, still apply
      if (!tid) {
        if (only && only !== "beat") tid = only;
        else continue;
      }
      try {
        const { audible, lin } = levelFor(tid, "vocal");
        a.volume = lin;
        a.muted = !audible || lin <= 0.0001;
      } catch {
        /* */
      }
    }

    // Live Web Audio graphs (when present)
    const ctx = audioCtxRef.current;
    const now = ctx?.currentTime ?? 0;
    const ids =
      only != null
        ? [only]
        : Array.from(
            new Set([
              ...Array.from(fxGraphRef.current.keys()),
              ...Array.from(gainsRef.current.keys()),
              "beat",
              ...tracks.map((tr) => tr.id),
            ])
          );
    for (const trackId of ids) {
      const kind =
        tracks.find((x) => x.id === trackId)?.kind ||
        (trackId === "beat" ? "beat" : "vocal");
      const { audible, gainDb, linRaw } = levelFor(trackId, kind as "beat" | "vocal");
      const graph = fxGraphRef.current.get(trackId);
      if (graph) {
        try {
          const fx = {
            ...(fxByIdRef.current[trackId] || DEFAULT_TRACK_FX),
            gainDb,
          };
          graph.apply(
            trackFxToLiveParams(fx as unknown as Record<string, number>),
            audible
          );
          // Apply master as extra gain on graph output when possible
          if (graph.gain) {
            graph.gain.gain.cancelScheduledValues(now);
            graph.gain.gain.setTargetAtTime(
              audible ? Math.min(linRaw, 2.5) : 0,
              now,
              0.02
            );
          }
        } catch {
          /* */
        }
        continue;
      }
      const g = gainsRef.current.get(trackId);
      if (g && ctx) {
        try {
          g.gain.setTargetAtTime(audible ? Math.min(linRaw, 2.5) : 0, now, 0.02);
        } catch {
          /* */
        }
      }
    }
  }

  function applyGainNow(trackId: string, gainDb: number, audible: boolean) {
    void gainDb;
    void audible;
    syncMonitorLevels({ trackId });
  }

  function setGain(trackId: string, value: number, commit = false) {
    if (!trackId) return;
    const gainDb = Math.max(-12, Math.min(12, Math.round(value * 10) / 10));
    const cur = fxByIdRef.current[trackId] || { ...DEFAULT_TRACK_FX };
    const next = { ...cur, gainDb };
    fxByIdRef.current = { ...fxByIdRef.current, [trackId]: next };
    let audible = true;
    try {
      const kind = tracks.find((x) => x.id === trackId)?.kind || "vocal";
      audible = isAudible(trackId, kind);
    } catch {
      audible = true;
    }
    applyGainNow(trackId, gainDb, audible);
    setFxById((prev) => ({ ...prev, [trackId]: next }));
    if (commit) {
      if (next.gainDb !== cur.gainDb) {
        pushConsoleHistory({
          kind: "fx",
          label: "Gain",
          id: trackId,
          before: { ...cur },
          after: { ...next },
        });
      }
      void persistFx(trackId, next);
    }
  }

  // Console keyboard shortcuts. Never hijack keys from focused interactive
  // controls (Space/arrows belong to buttons/sliders/menus/dialogs) or while
  // a modal is open; Escape still dismisses panels.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (shouldIgnoreConsoleShortcut(e)) return;
      // Undo / Redo (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Ctrl+Y)
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) {
          e.preventDefault();
          consoleUndo();
          return;
        }
        if ((k === "z" && e.shiftKey) || k === "y") {
          e.preventDefault();
          consoleRedo();
          return;
        }
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      const sel = selectedTrackId;

      if (key === " " || key === "Spacebar") {
        e.preventDefault();
        if (isConsoleRecording) {
          void stopConsoleRecord();
          return;
        }
        togglePlay();
        return;
      }
      // R = arm/record on selected vocal track
      if ((key === "r" || key === "R") && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        if (selectedTrackId && selectedTrackId !== "beat") {
          setArmedTrackId(selectedTrackId);
          void toggleConsoleRecord();
        }
        return;
      }
      if (key === "ArrowLeft") {
        e.preventDefault();
        seekTo(playheadMs - (e.shiftKey ? 5000 : 1000));
        return;
      }
      if (key === "ArrowRight") {
        e.preventDefault();
        seekTo(playheadMs + (e.shiftKey ? 5000 : 1000));
        return;
      }
      if (key === "Home") {
        e.preventDefault();
        seekTo(0);
        return;
      }
      if (key === "End") {
        e.preventDefault();
        seekTo(totalMs);
        return;
      }
      if (key === "Escape") {
        if (fxOpenId) setFxOpenId(null);
        else if (colorPickerId) setColorPickerId(null);
        else if (promptBarOpen) setPromptBarOpen(false);
        return;
      }
      // Delete only — Backspace must never delete a clip.
      if (key === "Delete") {
        e.preventDefault();
        void deleteSelectedClipOrRecording();
        return;
      }
      if (!sel) return;
      if (key === "m" || key === "M") {
        e.preventDefault();
        setMuted((m) => ({ ...m, [sel]: !m[sel] }));
        return;
      }
      if (key === "s" || key === "S") {
        e.preventDefault();
        setSoloIds((prev) => {
          const next = { ...prev };
          if (next[sel]) delete next[sel];
          else next[sel] = true;
          soloIdsRef.current = next;
          const keys = Object.keys(next).filter((k) => next[k]);
          soloIdRef.current = keys[0] || null;
          setSoloId(soloIdRef.current);
          queueMicrotask(() => applyGains(undefined, true));
          return next;
        });
        return;
      }
      if (key === "l" || key === "L") {
        e.preventDefault();
        nudgePan(sel, -0.15);
        return;
      }
      if (key === "r" || key === "R") {
        if (e.shiftKey) {
          e.preventDefault();
          nudgePan(sel, 0.15);
          return;
        }
        const tr = tracks.find((t) => t.id === sel);
        if (tr?.kind === "vocal") {
          e.preventDefault();
          setArmedTrackId(sel);
          setSelectedTrackId(sel);
        }
        return;
      }
      if (key === "[") {
        e.preventDefault();
        nudgePan(sel, -0.15);
        return;
      }
      if (key === "]") {
        e.preventDefault();
        nudgePan(sel, 0.15);
        return;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTrackId, playheadMs, totalMs, playing, fxOpenId, colorPickerId, promptBarOpen, tracks]);

  useEffect(() => {
    return () => {
      stopSources();
      try {
        void audioCtxRef.current?.close().catch(() => undefined);
      } catch {
        /* */
      }
      audioCtxRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // historyTick forces button enabled state to update when stacks change (refs alone don't)
  void historyTick;
  const undoEnabled = takeEditId
    ? takeUndoStackRef.current.length > 0
    : consoleUndoRef.current.length > 0;
  const redoEnabled = takeEditId
    ? takeRedoStackRef.current.length > 0
    : consoleRedoRef.current.length > 0;

  const msToX = (ms: number) => (ms / 1000) * pxPerSec;

  const bg = C.bg || "#0a0a0c";
  const surface = C.surface || "rgba(255,255,255,0.06)";
  const border = C.border || "rgba(255,255,255,0.12)";
  const text = C.text || "#F4F1EC";
  const mutedText = C.textMuted || "#9B96A3";
  const faint = C.textFaint || "#5C5866";
  const brass = C.brass || "#C17A12";

  // Expanded rail must fit labels + M/S/FX without shrinking text (overflow, not scale)
  const sidebarW = sidebarCollapsed ? (isNarrow ? 48 : 60) : isNarrow ? 184 : 236;
  const toggleSidebar = () => {
    setSidebarCollapsed((c) => {
      const next = !c;
      try {
        sessionStorage.setItem("console_sidebar_collapsed", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };


  async function pollMusicJob(jobId: string, timeoutMs = 360_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await fetch(`/api/music/generate/${jobId}`, { method: "POST" });
      const j = await res.json().catch(() => ({})) as ApiJson;
      if (!res.ok) {
        throw new Error(typeof j.error === "string" ? j.error : "Generation failed");
      }
      const status = String(j.status || j.job?.status || "").toUpperCase();
      if (status === "COMPLETED" || status === "SUCCEEDED" || status === "COMPLETE") return;
      if (status === "FAILED" || status === "CANCELED" || status === "CANCELLED") {
        throw new Error(typeof j.error === "string" ? j.error : "Generation failed");
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
    throw new Error("Generation timed out — try again");
  }

  async function generateAiInstrument(instrument: string) {
    if (!projectId || aiInstrumentBusy) return;
    setAiInstrumentBusy(true);
    setAiInstrumentError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/add-instrument`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instrument }),
      });
      const j = await res.json().catch(() => ({})) as ApiJson;
      if (!res.ok) {
        throw new Error(typeof j.error === "string" ? j.error : "Could not start instrument generation");
      }
      const jobId = j.jobId || j.job_id;
      if (!jobId) throw new Error("No job id returned");
      await pollMusicJob(String(jobId));
      setShowAddTrack(false);
      // Reload so the new track appears from session data
      window.location.reload();
    } catch (e) {
      setAiInstrumentError(e instanceof Error ? e.message : "Instrument generation failed");
    } finally {
      setAiInstrumentBusy(false);
    }
  }

  async function buildAroundSelectedVocal() {
    if (!projectId || aiAroundBusy) return;
    const vocalLayer =
      layers.find(
        (l) =>
          l.id !== "beat" &&
          Boolean(l.recordingId) &&
          (l.role === "lead" ||
            l.role === "vocal" ||
            String(l.role || "").includes("harmony") ||
            String(l.role || "").includes("double"))
      ) || layers.find((l) => l.id !== "beat" && Boolean(l.recordingId));
    const recordingId = vocalLayer?.recordingId || undefined;
    setAiAroundBusy(true);
    setAiAroundError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/build-around-vocal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(recordingId ? { recordingId } : {}),
      });
      const j = await res.json().catch(() => ({})) as ApiJson;
      if (!res.ok) {
        throw new Error(typeof j.error === "string" ? j.error : "Could not build around vocal");
      }
      const jobId = j.jobId || j.job_id;
      if (!jobId) throw new Error("No job id returned");
      await pollMusicJob(String(jobId));
      window.location.reload();
    } catch (e) {
      setAiAroundError(e instanceof Error ? e.message : "Build around vocal failed");
    } finally {
      setAiAroundBusy(false);
    }
  }


  /** Loop toggle shared by the header button and the mobile overflow sheet. */
  function toggleLoopRegion() {
    setLoopOn((v) => {
      const next = !v;
      if (next) {
        // Prefer selected/armed track as the loop target
        const tid = selectedTrackId || armedTrackId;
        const tr = tid ? tracks.find((x) => x.id === tid) : null;
        if (tr && tr.kind === "vocal") {
          let s = tr.startMs;
          let e = tr.endMs;
          if (selectedClipId && tr.clips?.length) {
            const clip = tr.clips.find((c) => c.id === selectedClipId);
            if (clip) {
              s = clip.startMs;
              e = clip.endMs;
            }
          }
          const region = {
            startMs: Math.max(0, s),
            endMs: Math.max(s + 200, e),
          };
          loopRangeRef.current = region;
          setLoopRange(region);
          // Jump into the loop if playhead is outside
          const ph = playheadMsRef.current;
          if (ph < region.startMs - 20 || ph > region.endMs + 20) {
            setPlayheadMs(region.startMs);
            playheadMsRef.current = region.startMs;
            if (playingRef.current) {
              void startPlayback(region.startMs);
            }
          }
        } else {
          // No vocal selected — loop full session
          const region = { startMs: 0, endMs: Math.max(totalMs || 0, 1) };
          loopRangeRef.current = region;
          setLoopRange(region);
        }
      } else {
        loopRangeRef.current = null;
        setLoopRange(null);
      }
      return next;
    });
  }


  return (
    <div
      style={{
        "--ap-panel-bg": bg, "--ap-panel-surface": surface, "--ap-panel-border": border,
        "--ap-panel-text": text, "--ap-panel-muted": mutedText, "--ap-panel-accent": brass,
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        display: "flex",
        flexDirection: "column",
        height: "100dvh",
        width: "100vw",
        background: bg,
        color: text,
        fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, sans-serif",
        overflow: "hidden",
      } as React.CSSProperties}
    >
      {appBar}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
          background: "rgba(17,17,19,0.98)",
          borderBottom: `1px solid ${border}`,
          paddingTop: appBar ? 8 : "max(8px, env(safe-area-inset-top))",
          backdropFilter: "blur(18px)",
          boxShadow: "0 8px 30px rgba(0,0,0,0.18)",
        }}
      >
      {/* Stable transport and guidance rows on mobile. */}
      <div className={`ap-console-header${isNarrow && headerMoreOpen ? " ap-console-header--menu" : ""}`}
        style={{
          display: "flex",
          alignItems: "center",
          gap: isNarrow ? 8 : 8,
          padding: isNarrow ? "0 12px" : "0 12px",
          height: isNarrow ? 56 : 56,
          minHeight: isNarrow ? 56 : 56,
          maxHeight: isNarrow ? 56 : 56,
          flexWrap: "nowrap",
          overflowX: "auto",
          overflowY: "hidden",
          WebkitOverflowScrolling: "touch",
          scrollbarWidth: "none",
          msOverflowStyle: "none",
          boxSizing: "border-box",
        }}
      >
        {/* Brand + home live in the Console app bar above; this row is controls only. */}

        {/* Desktop: title inline */}
        {!isNarrow && (
          <div
            className="ap-console-title"
            style={{
              flex: 1,
              minWidth: 0,
              maxWidth: 300,
              display: "flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <input
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => void saveSongTitle()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
              aria-label="Song title"
              title={titleDraft}
              placeholder="Song name"
              style={{
                flex: 1,
                minWidth: 0,
                width: "100%",
                height: 36,
                background: "rgba(255,255,255,0.06)",
                border: `1px solid ${titleSavedFlash ? brass : border}`,
                borderRadius: 8,
                color: text,
                fontWeight: 600,
                fontSize: 14,
                padding: "0 10px",
                fontFamily: "inherit",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                lineHeight: 1,
                boxSizing: "border-box",
              }}
            />
            <button
              type="button"
              onClick={() => void saveSongTitle()}
              disabled={titleSaving}
              title="Save song name"
              style={{
                flexShrink: 0,
                height: 32,
                padding: "0 10px",
                borderRadius: 8,
                border: `1px solid ${border}`,
                background: surface,
                color: titleSavedFlash ? brass : mutedText,
                fontSize: 11,
                fontWeight: 700,
                cursor: titleSaving ? "wait" : "pointer",
                fontFamily: "inherit",
                whiteSpace: "nowrap",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                lineHeight: 1,
              }}
            >
              {titleSaving ? "…" : titleSavedFlash ? "Saved" : "Save"}
            </button>
          </div>
        )}

        {/* Mobile: push transport to the right of logo */}
        {isNarrow && <div style={{ flex: 1, minWidth: 4 }} />}

        {/* Undo/redo — desktop only (mobile: header ⋯ menu) */}
        {!isNarrow && (
        <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
          <button
            type="button"
            title="Undo (Ctrl/Cmd+Z)"
            disabled={!undoEnabled}
            onClick={() => consoleUndo()}
            style={{
              ...iconBtn(border, surface, text),
              width: isNarrow ? 34 : 36,
              height: isNarrow ? 34 : 36,
              minWidth: isNarrow ? 34 : 36,
              minHeight: isNarrow ? 34 : 36,
              flexShrink: 0,
              opacity: undoEnabled ? 1 : 0.35,
              cursor: undoEnabled ? "pointer" : "default",
              fontSize: 14,
              fontWeight: 700,
            }}
            aria-label="Undo"
          >
            ↺
          </button>
          <button
            type="button"
            title="Redo (Ctrl/Cmd+Shift+Z)"
            disabled={!redoEnabled}
            onClick={() => consoleRedo()}
            style={{
              ...iconBtn(border, surface, text),
              width: isNarrow ? 34 : 36,
              height: isNarrow ? 34 : 36,
              minWidth: isNarrow ? 34 : 36,
              minHeight: isNarrow ? 34 : 36,
              flexShrink: 0,
              opacity: redoEnabled ? 1 : 0.35,
              cursor: redoEnabled ? "pointer" : "default",
              fontSize: 14,
              fontWeight: 700,
            }}
            aria-label="Redo"
          >
            ↻
          </button>
        </div>
        )}


        {projectId && !isNarrow ? (
          <button
            type="button"
            onClick={() => setSessionsOpen(true)}
            title="AP Sessions — remote collaboration"
            style={{
              flexShrink: 0,
              height: 36,
              minHeight: 36,
              maxHeight: 36,
              padding: "0 12px",
              borderRadius: 999,
              border: `1px solid ${border}`,
              background: "rgba(0,0,0,0.35)",
              color: brass,
              fontWeight: 700,
              fontSize: isNarrow ? 11 : 12,
              cursor: "pointer",
              boxSizing: "border-box",
              whiteSpace: "nowrap",
              fontFamily: "inherit",
            }}
          >
            Sessions
          </button>
        ) : null}

        {projectId ? (
          <button
            type="button"
            onClick={() => setMixerOpen(true)}
            title="Mixer — levels, pan, Mix with AP, Auto-Tune"
            aria-label="Mixer"
            style={{
              ...iconBtn(border, surface, text),
              width: isNarrow ? 34 : "auto",
              height: isNarrow ? 34 : 38,
              minWidth: isNarrow ? 34 : 36,
              minHeight: isNarrow ? 34 : 38,
              padding: isNarrow ? 0 : "0 13px",
              gap: 7,
              flexShrink: 0,
              borderRadius: 999,
              border: mixerOpen ? `1px solid ${brass}` : `1px solid ${border}`,
              background: mixerOpen ? "rgba(193,122,18,0.15)" : "rgba(255,255,255,0.06)",
              color: mixerOpen ? brass : text,
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M6 4v16" />
              <path d="M12 8v12" />
              <path d="M18 4v16" />
              <circle cx="6" cy="10" r="2" fill="currentColor" stroke="none" />
              <circle cx="12" cy="14" r="2" fill="currentColor" stroke="none" />
              <circle cx="18" cy="8" r="2" fill="currentColor" stroke="none" />
            </svg>
            {!isNarrow && <span className="ap-hdr-label" style={{ fontSize: 12, fontWeight: 700 }}>Mixer</span>}
          </button>
        ) : null}

        {projectId && !isNarrow ? (
          <button
            type="button"
            onClick={() => void exportSessionBounce()}
            disabled={exportBusy || produceUi === "producing" || produceUi === "starting"}
            title="Finish and download your mix (timeline, effects, automation). WAV — does not run Produce."
            style={{
              flexShrink: 0,
              height: 36,
              minHeight: 36,
              maxHeight: 36,
              padding: isNarrow ? "0 10px" : "0 12px",
              borderRadius: 999,
              border: `1px solid ${border}`,
              boxSizing: "border-box",
              background: "rgba(255,255,255,0.06)",
              color: text,
              fontWeight: 700,
              fontSize: isNarrow ? 11 : 12,
              cursor: exportBusy ? "default" : "pointer",
              fontFamily: "inherit",
              whiteSpace: "nowrap",
            }}
          >
            {exportBusy ? "Exporting…" : "Export"}
          </button>
        ) : null}

        {projectId ? (
          <button
            type="button"
            onClick={() => void startConsoleProduce()}
            disabled={produceUi === "producing" || produceUi === "starting"}
            title="Let AP produce your song — analysis, mix, and master"
            style={{
              flexShrink: 0,
              height: 36,
              minHeight: 36,
              maxHeight: 36,
              padding: isNarrow ? "0 12px" : "0 14px",
              borderRadius: 999,
              border: "none",
              boxSizing: "border-box",
              background:
                produceUi === "producing"
                  ? "rgba(255,255,255,0.1)"
                  : produceUi === "complete"
                    ? "rgba(52,211,153,0.2)"
                    : `${brass}`,
              color:
                produceUi === "producing"
                  ? mutedText
                  : produceUi === "complete"
                    ? "#6EE7B7"
                    : "#1A1208",
              fontWeight: 800,
              fontSize: isNarrow ? 12 : 13,
              cursor: produceUi === "producing" || produceUi === "starting" ? "default" : "pointer",
              fontFamily: "inherit",
              letterSpacing: "0.02em",
              whiteSpace: "nowrap",
            }}
          >
            {produceUi === "starting"
              ? "Starting…"
              : produceUi === "producing"
                ? "Producing…"
                : produceUi === "complete"
                  ? "Produce again"
                  : produceUi === "failed"
                    ? "Try again"
                    : "Produce"}
          </button>
        ) : null}

        {!isNarrow && (
        <button
          type="button"
          title="Audio interface / microphone"
          onClick={() => setAudioSetupOpen((o) => !o)}
          disabled={isConsoleRecording}
          style={{
            ...iconBtn(border, surface, text),
            width: 36,
            height: 36,
            minWidth: 36,
            minHeight: 36,
            maxHeight: 36,
            flexShrink: 0,
            borderRadius: 999,
            boxSizing: "border-box",
            border: audioSetupOpen ? `1px solid ${brass}` : `1px solid ${border}`,
            color: audioSetupOpen ? brass : mutedText,
            fontSize: 14,
            fontWeight: 700,
          }}
          aria-label="Audio interface"
          aria-expanded={audioSetupOpen}
        >
          🎙
        </button>
        )}
        <button
          type="button"
          title={isConsoleRecording ? "Stop recording" : "Record vocal into selected track (raw capture, same as Booth)"}
          onClick={() => void toggleConsoleRecord()}
          style={{
            ...iconBtn(border, surface, text),
            width: 36,
            height: 36,
            minWidth: 36,
            minHeight: 36,
            maxHeight: 36,
            flexShrink: 0,
            borderRadius: 999,
            boxSizing: "border-box",
            color: "#F07167",
            boxShadow: isConsoleRecording ? "0 0 0 3px rgba(240,113,103,0.35)" : undefined,
            background: isConsoleRecording ? "rgba(240,113,103,0.2)" : undefined,
          }}
          aria-label={isConsoleRecording ? "Stop recording" : "Record vocal"}
        >
          <span
            style={{
              width: isConsoleRecording ? 10 : 12,
              height: isConsoleRecording ? 10 : 12,
              borderRadius: isConsoleRecording ? 2 : 999,
              background: "#F07167",
              display: "inline-block",
            }}
          />
        </button>
        {isConsoleRecording && !isNarrow && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: "#F07167", fontVariantNumeric: "tabular-nums" }}>
              {Math.floor(recordSeconds / 60)}:{String(recordSeconds % 60).padStart(2, "0")}
            </span>
            {/* Live input level — passive analyser (not in monitor/capture path) */}
            <div
              title="Input level — loudest notes should land in the green (−12 to −6 dBFS). Headphones keep the beat out of the mic."
              style={{
                position: "relative",
                width: isNarrow ? 56 : 72,
                height: 8,
                borderRadius: 4,
                background: "rgba(255,255,255,0.08)",
                overflow: "hidden",
                flexShrink: 0,
              }}
            >
              <div
                aria-hidden
                style={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: `${meterFraction(LEVEL_GREEN_ZONE_DBFS.min) * 100}%`,
                  width: `${(meterFraction(LEVEL_GREEN_ZONE_DBFS.max) - meterFraction(LEVEL_GREEN_ZONE_DBFS.min)) * 100}%`,
                  background: "rgba(126,224,161,0.4)",
                }}
              />
              <div
                style={{
                  position: "relative",
                  width: `${Math.round(liveLevel * 100)}%`,
                  height: "100%",
                  borderRadius: 4,
                  background: (() => {
                    const db = liveLevel * 48 - 48;
                    const zone = levelZone(db);
                    return zone === "clip"
                      ? "#F07167"
                      : zone === "green"
                        ? "#7ee0a1"
                        : zone === "hot"
                          ? "#ffb35c"
                          : brass;
                  })(),
                  transition: "width 50ms linear",
                }}
              />
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={togglePlay}
          style={{
            width: isNarrow ? 44 : "auto",
            height: isNarrow ? 44 : 40,
            minWidth: isNarrow ? 44 : 40,
            minHeight: isNarrow ? 44 : 40,
            maxHeight: isNarrow ? 44 : 40,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 7,
            borderRadius: 999,
            border: "none",
            background: `${brass}`,
            color: "#0B0A0F",
            fontWeight: 800,
            fontSize: isNarrow ? 16 : 14,
            cursor: "pointer",
            flexShrink: 0,
            boxSizing: "border-box",
            padding: isNarrow ? 0 : "0 15px",
            boxShadow: isNarrow ? `0 0 0 3px rgba(193,122,18,0.25)` : `0 5px 18px rgba(193,122,18,0.2)`,
          }}
          aria-label={
            transportPhase === "preparing"
              ? "Preparing"
              : playing
                ? "Pause"
                : "Play"
          }
          disabled={transportPhase === "preparing"}
          title={
            transportPhase === "preparing"
              ? "Loading essential audio…"
              : playing
                ? "Pause"
                : "Play"
          }
        >
          <span aria-hidden="true">{transportPhase === "preparing" ? "…" : playing ? "❚❚" : "▶"}</span>
          {!isNarrow && transportPhase !== "preparing" && (
            <span className="ap-hdr-label" style={{ fontSize: 12, fontWeight: 800 }}>{playing ? "Pause" : "Play"}</span>
          )}
        </button>
        {/* Preview A/B: Master approximates Produce mastering; Raw is the
            unmastered mix at the same loudness. Always visible (not
            .ap-console-secondary) so it stays reachable on mobile. */}
        <div
          role="group"
          aria-label="Preview master bus"
          style={{
            display: "inline-flex",
            flexShrink: 0,
            borderRadius: 999,
            border: `1px solid ${border}`,
            background: "rgba(255,255,255,0.045)",
            padding: 2,
            boxSizing: "border-box",
          }}
        >
          {(["master", "raw"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={previewMasterMode === m}
              title={
                m === "master"
                  ? "Master preview — glue, master EQ, loudness and limiter approximating Produce"
                  : "Raw preview — unmastered mix at matched loudness (safety limiter only)"
              }
              onClick={() => {
                previewMasterModeRef.current = m;
                setPreviewMasterMode(m);
                previewBusRef.current?.bus.setMode(m);
              }}
              style={{
                minHeight: isNarrow ? 40 : 32,
                padding: isNarrow ? "0 10px" : "0 12px",
                borderRadius: 999,
                border: "none",
                background: previewMasterMode === m ? brass : "transparent",
                color: previewMasterMode === m ? "#0B0A0F" : mutedText,
                fontSize: 11,
                fontWeight: 800,
                fontFamily: "inherit",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {m === "master" ? "Master" : "Raw"}
            </button>
          ))}
        </div>
        {transportPhase === "preparing" ? (
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: brass,
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            Preparing…
          </span>
        ) : autoTunePreparing > 0 ? (
          <span
            role="status"
            title="Auto-Tune is being applied to this take; playback switches to the tuned version as soon as it is ready."
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: brass,
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            Tuning vocals…
          </span>
        ) : null}

        <div className="ap-console-position" aria-label="Playback position" style={{ fontVariantNumeric: "tabular-nums", fontSize: 13, color: text, minWidth: 88, fontWeight: 650, padding: "5px 10px", borderRadius: 10, background: "rgba(255,255,255,0.045)", border: `1px solid ${border}` }}>
          <span className="ap-hdr-caption" style={{ display: "block", fontSize: 8, letterSpacing: "0.12em", color: faint, marginBottom: 2 }}>POSITION</span>
          {formatPlayhead(playheadMs)}
          {typeof window !== "undefined" &&
          (() => {
            try {
              return window.localStorage?.getItem("studio_console_debug") === "1";
            } catch {
              return false;
            }
          })() ? (
            <span
              style={{
                display: "block",
                fontSize: 10,
                fontFamily: "ui-monospace, monospace",
                color: "#E8A87C",
                marginTop: 2,
                lineHeight: 1.35,
              }}
              title="Dev only: localStorage.studio_console_debug=1"
            >
              {`PH ${Math.round(playheadMs)}ms${playing ? " ▶" : " ⏸"}`}
            </span>
          ) : null}
        </div>

        {!isNarrow && (
        <div
          style={{ fontSize: 12, color: tempoBpm != null ? text : faint, fontWeight: 600, minWidth: 64, padding: "4px 8px", borderRadius: 6, border: `1px solid ${border}`, background: "rgba(255,255,255,0.04)", flexShrink: 0 }}
          title={tempoBpm != null ? "Project tempo" : "BPM not detected for this project yet"}
        >
          {tempoBpm != null && Number.isFinite(tempoBpm) ? `${Math.round(tempoBpm)} BPM` : "— BPM"}
        </div>
        )}

        <button
          type="button"
          aria-pressed={countInEnabled}
          className="ap-console-secondary ap-console-count-in"
          aria-label="Tempo count-in"
          title={tempoBpm ? `Four-click count-in at ${Math.round(tempoBpm)} BPM` : "Set a project BPM to use count-in"}
          disabled={!makeCountInPlan(tempoBpm, 4)}
          onClick={() => setCountInEnabled((v) => !v)}
          style={{
            ...iconBtn(border, surface, text),
            color: countInBeat != null || countInEnabled ? brass : text,
            borderColor: countInEnabled ? brass : border,
            background: countInEnabled ? "rgba(193,122,18,0.15)" : surface,
            opacity: makeCountInPlan(tempoBpm, 4) ? 1 : 0.45,
            width: "auto", minWidth: "max-content", padding: "0 12px", whiteSpace: "nowrap", flexShrink: 0, fontSize: 12, fontWeight: 700,
          }}
        >
          {countInBeat != null ? `${countInBeat} / 4` : "Count-in"}
        </button>

        <button
          type="button"
          aria-pressed={aiGuideEnabled}
          className="ap-console-secondary ap-console-guide"
          aria-label="AI recording guide"
          title={aiGuideEnabled ? "AI guidance on — tap a vocal track for how to record it" : "AI guidance off"}
          onClick={toggleAiGuide}
          style={{
            ...iconBtn(border, surface, text),
            color: aiGuideEnabled ? brass : text,
            borderColor: aiGuideEnabled ? brass : border,
            width: "auto", minWidth: "max-content", padding: "0 12px", whiteSpace: "nowrap", flexShrink: 0, fontSize: 12, fontWeight: 700,
          }}
        >
          AI guide
        </button>

        <button
          type="button"
          onClick={toggleLoopRegion}
          style={{
            ...iconBtn(border, surface, text),
            color: loopOn ? brass : text,
            borderColor: loopOn ? brass : border,
            background: loopOn ? "rgba(193,122,18,0.15)" : surface,
          }}
          aria-label={
            loopOn
              ? loopRange && selectedTrackId
                ? "Track loop on"
                : "Session loop on"
              : "Loop off"
          }
          title={
            loopOn
              ? loopRange
                ? `Looping ${formatMs(loopRange.startMs)}–${formatMs(loopRange.endMs)} — click to disable`
                : "Loop on — click to disable"
              : selectedTrackId && selectedTrackId !== "beat"
                ? "Loop selected track"
                : "Loop full session (select a track to loop that part)"
          }
          className="ap-console-secondary ap-console-loop"
          aria-pressed={loopOn}
        >
          <LoopIcon />
        </button>

        {/* Mobile: undo/redo live in the ⋯ sheet, not this row */}
        {/* Mobile: one overflow control instead of a scrolling toolbar */}
        {isNarrow && (
          <button
            type="button"
            onClick={() => setHeaderMoreOpen((o) => !o)}
            style={{
              ...iconBtn(border, surface, text),
              width: 36,
              height: 36,
              borderRadius: 999,
              border: headerMoreOpen ? `1px solid ${brass}` : `1px solid ${border}`,
              color: headerMoreOpen ? brass : text,
              fontSize: 18,
              fontWeight: 800,
              letterSpacing: 0.04,
            }}
            aria-label="More tools"
            aria-expanded={headerMoreOpen}
            title="More"
          >
            ⋯
          </button>
        )}

        {!isNarrow && (
          <a
            href={libraryHref || "/app"}
            className="ap-console-dup-library"
            style={{
              ...iconBtn(border, surface, text),
              textDecoration: "none",
              fontSize: 12,
              fontWeight: 700,
              padding: "0 12px",
              width: "auto",
              minWidth: 72,
              height: 40,
              maxWidth: 100,
              color: text,
              flexShrink: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              lineHeight: 1,
            }}
            title="Library"
          >
            Library
          </a>
        )}
        {(boothHref || onClose) && !isNarrow && (
          <button
            type="button"
            onClick={() => {
              if (boothHref) window.location.href = boothHref;
              else onClose?.();
            }}
            style={{
              ...iconBtn(border, surface, text),
              width: "auto",
              minWidth: 64,
              height: 40,
              padding: "0 12px",
              fontSize: 12,
              fontWeight: 700,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              lineHeight: 1,
            }}
          >
            Booth
          </button>
        )}
      </div>


      {/* Mobile overflow sheet — Sessions, undo, mic, zoom, etc. */}
      {isNarrow && headerMoreOpen && (
        <div
          style={{
            borderBottom: `1px solid ${border}`,
            background: "rgba(12,10,14,0.98)",
            padding: "10px 12px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              onClick={() => setAudioSetupOpen((o) => !o)}
              disabled={isConsoleRecording}
              style={{
                ...iconBtn(border, surface, text),
                border: audioSetupOpen ? `1px solid ${brass}` : `1px solid ${border}`,
                color: audioSetupOpen ? brass : text,
              }}
              aria-label="Mic"
            >
              🎙
            </button>
            {projectId ? (
              <button
                type="button"
                onClick={() => {
                  setHeaderMoreOpen(false);
                  setSessionsOpen(true);
                }}
                style={{
                  height: 36,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: `1px solid ${border}`,
                  background: "rgba(0,0,0,0.35)",
                  color: brass,
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: "pointer",
                  fontFamily: "inherit",
                }}
              >
                Sessions
              </button>
            ) : null}
            {projectId ? (
              <button
                type="button"
                disabled={exportBusy || produceUi === "producing" || produceUi === "starting"}
                onClick={() => {
                  setHeaderMoreOpen(false);
                  void exportSessionBounce();
                }}
                style={{
                  height: 36,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: `1px solid ${border}`,
                  background: surface,
                  color: text,
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: exportBusy ? "wait" : "pointer",
                  fontFamily: "inherit",
                }}
              >
                {exportBusy ? "Exporting…" : "Export WAV"}
              </button>
            ) : null}
            {(boothHref || onClose) && (
              <button
                type="button"
                onClick={() => {
                  setHeaderMoreOpen(false);
                  if (boothHref) window.location.href = boothHref;
                  else onClose?.();
                }}
                style={{
                  height: 36,
                  padding: "0 14px",
                  borderRadius: 999,
                  border: `1px solid ${border}`,
                  background: surface,
                  color: text,
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: "pointer",
                  fontFamily: "inherit",
                }}
              >
                Booth
              </button>
            )}
            <a
              href={libraryHref || "/app"}
              style={{
                height: 36,
                padding: "0 14px",
                borderRadius: 999,
                border: `1px solid ${border}`,
                background: surface,
                color: text,
                fontWeight: 700,
                fontSize: 12,
                textDecoration: "none",
                display: "inline-flex",
                alignItems: "center",
              }}
            >
              Library
            </a>
          </div>
          {/* Second group: controls that no longer fit the minimal mobile header row */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <button
              type="button"
              aria-pressed={countInEnabled}
              disabled={!makeCountInPlan(tempoBpm, 4)}
              onClick={() => setCountInEnabled((v) => !v)}
              title={tempoBpm ? `Four-click count-in at ${Math.round(tempoBpm)} BPM` : "Set a project BPM to use count-in"}
              style={{
                ...iconBtn(border, surface, text),
                width: "auto", minWidth: "max-content", padding: "0 14px", whiteSpace: "nowrap",
                fontSize: 12, fontWeight: 700,
                color: countInEnabled ? brass : text,
                borderColor: countInEnabled ? brass : border,
                background: countInEnabled ? "rgba(193,122,18,0.15)" : surface,
                opacity: makeCountInPlan(tempoBpm, 4) ? 1 : 0.45,
              }}
            >
              {countInBeat != null ? `${countInBeat} / 4` : "Count-in"}
            </button>
            <button
              type="button"
              aria-pressed={aiGuideEnabled}
              aria-label="AI recording guide"
              onClick={toggleAiGuide}
              style={{
                ...iconBtn(border, surface, text),
                width: "auto", minWidth: "max-content", padding: "0 14px", whiteSpace: "nowrap",
                fontSize: 12, fontWeight: 700,
                color: aiGuideEnabled ? brass : text,
                borderColor: aiGuideEnabled ? brass : border,
                background: aiGuideEnabled ? "rgba(193,122,18,0.15)" : surface,
              }}
            >
              AI guide
            </button>
            <button
              type="button"
              aria-pressed={loopOn}
              onClick={toggleLoopRegion}
              title={loopOn ? "Loop on — click to disable" : "Loop the selected part, or the whole song"}
              style={{
                ...iconBtn(border, surface, text),
                width: "auto", minWidth: "max-content", padding: "0 14px", whiteSpace: "nowrap",
                fontSize: 12, fontWeight: 700,
                color: loopOn ? brass : text,
                borderColor: loopOn ? brass : border,
                background: loopOn ? "rgba(193,122,18,0.15)" : surface,
              }}
            >
              Loop
            </button>
            <button
              type="button"
              disabled={!undoEnabled}
              onClick={() => consoleUndo()}
              aria-label="Undo"
              title="Undo"
              style={{
                ...iconBtn(border, surface, text),
                width: "auto", minWidth: "max-content", padding: "0 14px", whiteSpace: "nowrap",
                fontSize: 12, fontWeight: 700, opacity: undoEnabled ? 1 : 0.35,
              }}
            >
              ↺ Undo
            </button>
            <button
              type="button"
              disabled={!redoEnabled}
              onClick={() => consoleRedo()}
              aria-label="Redo"
              title="Redo"
              style={{
                ...iconBtn(border, surface, text),
                width: "auto", minWidth: "max-content", padding: "0 14px", whiteSpace: "nowrap",
                fontSize: 12, fontWeight: 700, opacity: redoEnabled ? 1 : 0.35,
              }}
            >
              ↻ Redo
            </button>
          </div>
        </div>
      )}

      {/* Row 2 (mobile) — song name + edit dot */}
      {isNarrow && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "4px 12px 10px",
            minHeight: 36,
          }}
        >
          <span
            aria-hidden
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: titleSavedFlash ? brass : mutedText,
              flexShrink: 0,
              opacity: titleSavedFlash ? 1 : 0.55,
            }}
            title="Edit song name"
          />
          <input
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => void saveSongTitle()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                (e.target as HTMLInputElement).blur();
              }
            }}
            aria-label="Song title"
            title="Tap to edit song name"
            placeholder="Song name"
            style={{
              flex: 1,
              minWidth: 0,
              height: 32,
              background: "transparent",
              border: "none",
              borderBottom: `1px solid ${titleSavedFlash ? brass : "transparent"}`,
              borderRadius: 0,
              color: text,
              fontWeight: 650,
              fontSize: 15,
              padding: "0 2px",
              fontFamily: "inherit",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              lineHeight: 1.2,
              outline: "none",
            }}
          />
          {titleSaving ? (
            <span style={{ fontSize: 11, color: mutedText, flexShrink: 0 }}>…</span>
          ) : titleSavedFlash ? (
            <span style={{ fontSize: 11, color: brass, fontWeight: 700, flexShrink: 0 }}>Saved</span>
          ) : (
            <span style={{ fontSize: 11, color: faint, flexShrink: 0 }}>edit</span>
          )}
        </div>
      )}
      </div>
      <style>{`
        @keyframes apTrackShimmer {
          0% { background-position: 100% 0; }
          100% { background-position: -100% 0; }
        }
        @keyframes apTrackSpin {
          to { transform: rotate(360deg); }
        }
      `}</style>
      {/* Floating toast — keeps the header clean; errors are short & dismissible */}
      {(editMsg || layers.some((l) => l.uploadFailed)) && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "fixed",
            left: "50%",
            bottom: "max(20px, env(safe-area-inset-bottom))",
            transform: "translateX(-50%)",
            zIndex: 12000,
            width: "min(420px, calc(100vw - 24px))",
            pointerEvents: "auto",
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              padding: "12px 14px",
              borderRadius: 16,
              background: "rgba(18,18,24,0.94)",
              border: `1px solid ${
                editMsg && /fail|error|could not|denied|missing|not found|busy|permission/i.test(editMsg)
                  ? "rgba(248,113,113,0.45)"
                  : "rgba(255,255,255,0.12)"
              }`,
              boxShadow: "0 16px 48px rgba(0,0,0,0.55)",
              backdropFilter: "blur(12px)",
            }}
          >
            {editMsg && (
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                <span
                  style={{
                    marginTop: 3,
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    flexShrink: 0,
                    background: /fail|error|could not|denied|missing|not found|busy|permission/i.test(
                      editMsg
                    )
                      ? "#F87171"
                      : /…$|Building|Exporting|Aligning|Merging|Uploading|Saving/.test(editMsg)
                        ? brass
                        : "#34D399",
                    boxShadow: "0 0 10px currentColor",
                  }}
                />
                <p
                  style={{
                    margin: 0,
                    flex: 1,
                    fontSize: 13,
                    fontWeight: 600,
                    lineHeight: 1.4,
                    color: "#F4F1EC",
                  }}
                >
                  {editMsg}
                </p>
                <button
                  type="button"
                  aria-label="Dismiss"
                  onClick={() => setEditMsg(null)}
                  style={{
                    flexShrink: 0,
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    border: "none",
                    background: "rgba(255,255,255,0.06)",
                    color: mutedText,
                    cursor: "pointer",
                    fontSize: 16,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </div>
            )}
            {layers.some((l) => l.uploadFailed) && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {layers
                  .filter((l) => l.uploadFailed)
                  .map((l) => (
                    <React.Fragment key={l.id}>
                      <button
                        type="button"
                        onClick={() => void retryPendingUpload(l.id)}
                        style={{
                          padding: "7px 11px",
                          borderRadius: 999,
                          border: "none",
                          background: brass,
                          color: "#0B0A0F",
                          fontWeight: 700,
                          fontSize: 11,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        Retry · {l.label}
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadPendingTake(l.id)}
                        style={{
                          padding: "7px 11px",
                          borderRadius: 999,
                          border: `1px solid ${brass}88`,
                          background: "transparent",
                          color: brass,
                          fontWeight: 700,
                          fontSize: 11,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        Download · {l.label}
                      </button>
                    </React.Fragment>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
      {/* Track save/FX progress shows on the timeline lane — not in the header */}


      
      {!beatUrl && projectId && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            top: "42%",
            transform: "translate(-50%, -50%)",
            zIndex: 20,
            width: "min(360px, 92vw)",
            padding: 20,
            borderRadius: 16,
            background: surface,
            border: `1px solid ${border}`,
            textAlign: "center",
          }}
        >
          <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 8 }}>Start in Console</div>
          <p style={{ color: mutedText, fontSize: 13, lineHeight: 1.45, marginBottom: 14 }}>
            Upload a beat to run the same AI plan Booth uses, then record vocals here or switch to Booth.
          </p>
          <label
            style={{
              display: "inline-block",
              padding: "12px 18px",
              borderRadius: 999,
              background: `${brass}`,
              color: "#0B0A0F",
              fontWeight: 800,
              cursor: planBusy ? "wait" : "pointer",
              opacity: planBusy ? 0.7 : 1,
            }}
          >
            {planBusy ? "Working…" : "Upload beat"}
            <input
              type="file"
              accept="audio/*"
              hidden
              disabled={planBusy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void uploadBeatAndPlan(f);
              }}
            />
          </label>
        </div>
      )}

      {beatUrl && projectId && layers.length === 0 && (
        <div
          data-testid="console-empty-state"
          style={{
            margin: "8px 12px",
            padding: "14px 16px",
            borderRadius: 14,
            border: `1px solid ${border}`,
            background: surface,
          }}
        >
          <div style={{ color: text, fontWeight: 700, fontSize: 15, marginBottom: 4 }}>Start your session</div>
          <div style={{ color: mutedText, fontSize: 13, lineHeight: 1.45, marginBottom: 12, overflowWrap: "anywhere" }}>
            Let AP plan the song and set up empty tracks (verse, hook, ad-libs) with tips for each, or add a track and record your own way.
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              disabled={planBusy}
              onClick={() => void generatePlanOnly()}
              style={{
                flex: "1 1 140px",
                padding: "11px 16px",
                borderRadius: 999,
                border: "none",
                background: `${brass}`,
                color: "#0B0A0F",
                fontWeight: 800,
                cursor: planBusy ? "wait" : "pointer",
                fontFamily: "inherit",
                opacity: planBusy ? 0.7 : 1,
              }}
            >
              {planBusy ? "Planning…" : "Let AP plan it"}
            </button>
            <button
              type="button"
              disabled={planBusy}
              onClick={() => void ensureRecordTargetTask()}
              style={{
                flex: "1 1 120px",
                padding: "11px 16px",
                borderRadius: 999,
                border: `1px solid ${border}`,
                background: "transparent",
                color: text,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              Add empty track
            </button>
          </div>
        </div>
      )}

      {(() => {
        const guidanceLayer = layers.find((l) => l.id === guidanceTrackId);
        if (
          projectId &&
          guidanceLayer &&
          shouldShowTrackGuidance({
            enabled: aiGuideEnabled,
            guidanceTrackId,
            dismissedTrackId: dismissedGuidanceTrackId,
            isRecording: isConsoleRecording,
            isCountingIn: countInBeat != null,
            isPlaying: playing,
          })
        ) {
          return (
            <TrackVocalGuidancePanel
              projectId={projectId}
              track={{
                id: guidanceLayer.id,
                label: guidanceLayer.label,
                role: guidanceLayer.role,
                sectionLabel: guidanceLayer.sectionLabel,
                lyric: guidanceLayer.lyric,
              }}
              tempoBpm={tempoBpm}
              onDismiss={() => setDismissedGuidanceTrackId(guidanceLayer.id)}
              onDisable={toggleAiGuide}
            />
          );
        }
        const sel = layers.find((l) => l.id === selectedTrackId);
        const guide = sel && !sel.audioUrl && !(sel.clips && sel.clips.length) ? sel.lyric : null;
        if (!sel || !guide) return null;
        return (
          <div
            data-testid="console-track-guide"
            style={{
              margin: "6px 12px",
              padding: "10px 12px",
              borderRadius: 12,
              border: `1px solid ${brass}55`,
              background: "rgba(193,122,18,0.08)",
              fontSize: 12.5,
              lineHeight: 1.45,
              color: text,
              overflowWrap: "anywhere",
            }}
          >
            <span style={{ color: brass, fontWeight: 800 }}>{sel.sectionLabel || sel.label}</span>
            <span style={{ color: mutedText }}>{` · ${guide} `}</span>
            <span style={{ color: mutedText, fontStyle: "italic" }}>Press Record when ready.</span>
          </div>
        );
      })()}

      {/* Takes identification — in-flow beside guidance on desktop, bottom
          sheet on mobile (producer-panels.css). Explicit entry only. */}
      {takePicker
        ? (() => {
            const layer = layers.find((l) => l.id === takePicker.taskId);
            if (!layer) return null;
            return (
              <ConsoleTakesPanel
                layer={layer}
                takes={takePicker.takes}
                clips={clipsForLayer(layer)}
                selectedClipId={selectedClipId}
                highlightBestId={takePicker.bestTakeId}
                loading={takePicker.busy}
                comparingBest={takePicker.choosingBest}
                error={takePicker.error}
                applyingTakeId={takePicker.applyingId}
                onUse={(take) => void useTakeFromPicker(takePicker.taskId, take)}
                onTrim={(take) => editOlderTake(take)}
                onRetry={() => void openTakePicker(takePicker.taskId)}
                onClose={() => setTakePicker(null)}
                onEmptyAction={() => {
                  setTakePicker(null);
                  void startConsoleRecord();
                }}
                onRelabelTrack={
                  onRelabelTrack
                    ? (taskId) => {
                        setTakePicker(null);
                        onRelabelTrack(taskId);
                      }
                    : undefined
                }
                onPurposeChange={(purpose) => changeTakePurpose(takePicker.taskId, purpose)}
                onAuditionStart={() => {
                  if (playingRef.current || playing) togglePlay();
                }}
              />
            );
          })()
        : null}

      {audioSetupOpen && (
        <section
          aria-labelledby="console-audio-setup-title"
          style={{
            flexShrink: 0,
            margin: "0 12px 8px",
            padding: "12px 14px 14px",
            borderRadius: 18,
            border: `1px solid ${border}`,
            background: surface,
            boxShadow: "0 12px 32px -16px rgba(0,0,0,0.6)",
            maxHeight: "46vh",
            overflowY: "auto",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
            <h2 id="console-audio-setup-title" style={{ margin: 0, fontSize: 15, fontWeight: 700, color: text }}>
              Audio setup
            </h2>
            <button
              type="button"
              aria-label="Close audio setup"
              onClick={() => setAudioSetupOpen(false)}
              style={{
                width: 44,
                height: 44,
                marginRight: -10,
                border: "none",
                borderRadius: 999,
                background: "transparent",
                color: mutedText,
                cursor: "pointer",
                fontSize: 20,
                lineHeight: 1,
              }}
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>
          <div style={{ fontSize: 12, fontWeight: 600, color: mutedText, margin: "0 0 6px" }}>Input</div>
          <MicInputPicker
            selectedDeviceId={selectedMicId}
            disabled={isConsoleRecording}
            compact
            minimal
            onSelect={(id) => {
              setSelectedMicId(id);
              writePreferredMicId(id);
            }}
          />
          <div style={{ height: 1, background: border, margin: "14px 0 2px" }} />
          <SpeakerOutputPicker
            selectedDeviceId={selectedSpeakerId}
            disabled={isConsoleRecording}
            onSelect={(id) => {
              setSelectedSpeakerId(id);
              writePreferredSpeakerId(id);
            }}
          />
        </section>
      )}


      {/* Shared beat picker for empty state + Add Track when no beat */}
      <input
        ref={beatFileInputRef}
        type="file"
        accept="audio/*"
        hidden
        disabled={planBusy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void uploadBeatAndPlan(f);
        }}
      />

      {/* Suno-style dual scroller: pinned headers | timeline, synced vertical scroll */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "row",
          background: bg,
          overflow: "hidden",
        }}
      >
        {/* LEFT: track headers — collapsible sidebar */}
        <div
          ref={headerScrollRef}
          onScroll={onHeaderScroll}
          className={`ap-side-panel${sidebarCollapsed ? " is-collapsed" : ""}${isNarrow ? " is-narrow" : ""}`}
          aria-label="Tracks panel"
          style={{
            width: sidebarW,
            minWidth: sidebarW,
            maxWidth: sidebarW,
            flexShrink: 0,
            flexGrow: 0,
            transition: "width 0.15s ease",
            overflowY: "auto",
            overflowX: trackMenu ? "visible" : "hidden",
            WebkitOverflowScrolling: "touch",
            borderRight: `1px solid ${border}`,
            background: bg,
            overscrollBehavior: "none",
          }}
        >
          <div
            data-console-ruler=""
            className="ap-side-panel-head"
            style={{
              position: "sticky",
              top: 0,
              zIndex: 5,
              height: TRACK_RULER_H,
              minHeight: TRACK_RULER_H,
              maxHeight: TRACK_RULER_H,
              boxSizing: "border-box",
              display: "flex",
              alignItems: "center",
              gap: 4,
              padding: isNarrow ? "0 4px 0 6px" : "0 8px",
              background: bg,
              borderBottom: `1px solid ${border}`,
              overflow: "visible",
              flexShrink: 0,
            }}
          >
            {/* Collapse always first + flexShrink 0 so it never clips behind badges */}
            <button
              type="button"
              className="ap-side-collapse"
              aria-expanded={!sidebarCollapsed}
              onClick={toggleSidebar}
              style={{
                background: sidebarCollapsed ? "rgba(255,255,255,0.06)" : "rgba(193,122,18,0.12)",
                border: `1px solid ${sidebarCollapsed ? border : brass + "66"}`,
                borderRadius: 8,
                color: sidebarCollapsed ? mutedText : brass,
                cursor: "pointer",
                padding: isNarrow ? "4px 8px" : "4px 10px",
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: "0.04em",
                fontFamily: "inherit",
                flexShrink: 0,
                lineHeight: 1,
                minWidth: 36,
              }}
              title={sidebarCollapsed ? "Expand tracks" : "Collapse tracks"}
              aria-label={sidebarCollapsed ? "Expand tracks" : "Collapse tracks"}
            >
              {sidebarCollapsed ? "»" : "«"}
            </button>
            {!sidebarCollapsed && (
              <div
                style={{
                  display: "flex",
                  gap: 4,
                  marginLeft: "auto",
                  flexShrink: 0,
                  alignItems: "center",
                }}
              >
                <span
                  style={{
                    fontSize: 9,
                    fontWeight: 800,
                    color: brass,
                    border: `1px solid ${brass}88`,
                    borderRadius: 6,
                    padding: "3px 6px",
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                  title="Console"
                >
                  CONSOLE
                </span>
                {(boothHref || onClose) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (boothHref) window.location.href = boothHref;
                      else onClose?.();
                    }}
                    style={{
                      fontSize: 9,
                      fontWeight: 700,
                      color: mutedText,
                      border: `1px solid ${border}`,
                      borderRadius: 6,
                      padding: "3px 6px",
                      background: "transparent",
                      cursor: "pointer",
                      fontFamily: "inherit",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                    title="Open Booth"
                  >
                    BOOTH
                  </button>
                )}
              </div>
            )}
          </div>
          {tracks.length === 0 && !sidebarCollapsed && (
            <div
              style={{
                padding: isNarrow ? "10px 8px" : "12px 10px",
                borderBottom: `1px solid rgba(255,255,255,0.06)`,
                boxSizing: "border-box",
              }}
            >
              <button
                type="button"
                onClick={() => setShowAddTrack(true)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  padding: isNarrow ? "10px 12px" : "12px 14px",
                  borderRadius: 10,
                  border: `1px dashed ${brass}99`,
                  background: "rgba(193,122,18,0.08)",
                  color: brass,
                  fontWeight: 700,
                  fontSize: isNarrow ? 12 : 13,
                  cursor: "pointer",
                  fontFamily: "inherit",
                }}
                title="Add MIDI or vocal track"
              >
                <span style={{ fontSize: 16, lineHeight: 1 }}>+</span>
                Add track
              </button>
              <div style={{ marginTop: 6, fontSize: 10.5, color: faint, lineHeight: 1.35, textAlign: "center" }}>
                Empty session — add a vocal or audio track to start
              </div>
            </div>
          )}
          {tracks.map((tr, trackIdx) => {
            const isMuted = muted[tr.id];
            const isSolo = Boolean(soloIds[tr.id]) || soloId === tr.id;
            const isExpanded = expandedId === tr.id;
            const isTakeEditingSide = takeEditId === tr.id;
            const stackOpen = stackMenuId === tr.id;
            const colorOpen = colorPickerId === tr.id;
            const rowH = trackRowHeight({
              expanded: isExpanded,
              stackOpen,
              colorOpen,
              takeEditing: isTakeEditingSide,
              isNarrow,
              customHeight: trackHeightPx[tr.id] ?? null,
            });
            return (
              <div
                key={`h-${tr.id}`}
                className={`ap-track-card${selectedTrackId === tr.id ? " is-selected" : ""}${armedTrackId === tr.id ? " is-armed" : ""}${isExpanded ? " is-expanded" : ""}${isMuted ? " is-muted" : ""}`}
                onContextMenu={(e) => openTrackContextMenu(e, tr.id)}
                style={{
                  position: "relative",
                  height: rowH,
                  minHeight: rowH,
                  maxHeight: rowH,
                  boxSizing: "border-box",
                  borderBottom: `1px solid rgba(255,255,255,0.06)`,
                  borderLeft: `2px solid ${tr.color}`,
                  padding: sidebarCollapsed ? "6px 4px" : isExpanded || stackOpen ? "8px 10px" : "6px 8px",
                  background:
                    selectedTrackId === tr.id || armedTrackId === tr.id
                      ? "rgba(255,255,255,0.06)"
                      : isExpanded || stackOpen
                        ? "rgba(255,255,255,0.03)"
                        : "transparent",
                  overflow:
                    stackOpen || colorOpen || trackMenu?.trackId === tr.id
                      ? "visible"
                      : "hidden",
                  zIndex: stackOpen || colorOpen || trackMenu?.trackId === tr.id ? 12 : 1,
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  gap: isNarrow ? 3 : 4,
                  boxShadow:
                    armedTrackId === tr.id ? `inset 0 0 0 1px ${brass}` : undefined,
                  transition: "height 0.15s ease, background 0.15s ease",
                }}
                onClick={
                  sidebarCollapsed
                    ? () => {
                        setSelectedTrackId(tr.id);
                        if (tr.kind === "vocal") { setArmedTrackId(tr.id); noteGuidanceTrackClick(tr.id); }
                        setExpandedId(tr.id);
                        setSidebarCollapsed(false);
                      }
                    : undefined
                }
              >
                {/* Name row — double-click (or Rename when expanded) to rename vocal tracks */}
                {renamingTrackId === tr.id && tr.kind === "vocal" ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      width: "100%",
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        color: faint,
                        fontSize: 10,
                        fontVariantNumeric: "tabular-nums",
                        minWidth: 14,
                        flexShrink: 0,
                      }}
                    >
                      {trackIdx + 1}
                    </span>
                    <input
                      autoFocus
                      value={renameDraft}
                      disabled={renameBusy}
                      maxLength={80}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void commitRenameTrack();
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingTrackId(null);
                        }
                      }}
                      onBlur={() => void commitRenameTrack()}
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 13,
                        fontWeight: 700,
                        fontFamily: "inherit",
                        color: text,
                        background: "rgba(255,255,255,0.06)",
                        border: `1px solid ${brass}`,
                        borderRadius: 6,
                        padding: "4px 8px",
                        outline: "none",
                      }}
                      aria-label="Rename track"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      // Toggle expand for sidebar + timeline together (same rowH)
                      if (isExpanded) {
                        setExpandedId(null);
                      } else {
                        setExpandedId(tr.id);
                      }
                      setSelectedTrackId(tr.id);
                      if (tr.kind === "vocal") { setArmedTrackId(tr.id); noteGuidanceTrackClick(tr.id); }
                    }}
                    className="ap-track-name"
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      beginRenameTrack(tr);
                    }}
                    style={{
                      background: "none",
                      border: "none",
                      color: text,
                      fontWeight: 700,
                      fontSize: sidebarCollapsed ? 10 : isExpanded ? 14 : 13,
                      lineHeight: 1.25,
                      padding: 0,
                      textAlign: "left",
                      cursor: "pointer",
                      width: "100%",
                      minWidth: 0,
                      height: sidebarCollapsed ? "100%" : undefined,
                      fontFamily: "inherit",
                      display: "flex",
                      flexDirection: sidebarCollapsed ? "column" : "row",
                      alignItems: "center",
                      justifyContent: sidebarCollapsed ? "center" : "flex-start",
                      gap: sidebarCollapsed ? 2 : 6,
                      overflow: "hidden",
                      flexShrink: 0,
                    }}
                    title={tr.label || (tr.kind === "beat" ? "Beat" : "Vocal")}
                  >
                    {!sidebarCollapsed && (
                      <span
                        style={{
                          color: faint,
                          fontSize: 10,
                          fontVariantNumeric: "tabular-nums",
                          minWidth: 14,
                          flexShrink: 0,
                        }}
                      >
                        {trackIdx + 1}
                      </span>
                    )}
                    <span
                      style={
                        sidebarCollapsed
                          ? {
                              writingMode: "vertical-rl",
                              transform: "rotate(180deg)",
                              fontSize: 10,
                              fontWeight: 700,
                              letterSpacing: 0.04,
                              color: text,
                              maxHeight: "100%",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              lineHeight: 1.1,
                            }
                          : {
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                              flex: 1,
                              minWidth: 0,
                            }
                      }
                    >
                      {tr.label || (tr.kind === "beat" ? "Beat" : "Vocal")}
                    </span>
                    {!sidebarCollapsed &&
                      (isExpanded ? (
                        <span style={{ color: faint, fontSize: 10, flexShrink: 0 }}>▾</span>
                      ) : (
                        <span style={{ color: faint, fontSize: 10, flexShrink: 0 }}>▸</span>
                      ))}
                  </button>
                )}
                {!sidebarCollapsed && isExpanded && renamingTrackId !== tr.id && (tr.sub || tr.kind === "vocal") ? (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 11,
                      color: faint,
                      maxWidth: "100%",
                      paddingLeft: 20,
                      flexShrink: 0,
                      minWidth: 0,
                    }}
                  >
                    {tr.sub ? (
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          minWidth: 0,
                        }}
                      >
                        {tr.sub}
                      </span>
                    ) : null}
                    {tr.kind === "vocal" ? (
                      <button
                        type="button"
                        aria-label={`Takes for ${tr.label || "track"}`}
                        title="Takes — what each take is for, audition, use or trim"
                        disabled={takeEditBusy || isTrackLocked(tr.id)}
                        onClick={(e) => {
                          e.stopPropagation();
                          void openTakePicker(tr.id);
                        }}
                        style={{
                          flexShrink: 0,
                          minHeight: 28,
                          padding: "3px 10px",
                          borderRadius: 999,
                          border: `1px solid ${brass}66`,
                          background: "transparent",
                          color: brass,
                          fontSize: 11,
                          fontWeight: 700,
                          fontFamily: "inherit",
                          cursor: "pointer",
                        }}
                      >
                        Takes
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {/* rename: double-click title or ⋮ → Rename — keeps expander compact */}
                {!sidebarCollapsed ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    marginTop: 2,
                    width: "100%",
                    minWidth: 0,
                    flexShrink: 0,
                  }}
                >
                  {/* Volume — primary Suno-style control */}
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={fxById[tr.id]?.gainDb ?? 0}
                    aria-label={`Volume ${tr.label}`}
                    title={`Gain ${(fxById[tr.id]?.gainDb ?? 0) >= 0 ? "+" : ""}${(fxById[tr.id]?.gainDb ?? 0).toFixed(1)} dB`}
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedTrackId(tr.id);
                    }}
                    onInput={(e) => {
                      setSelectedTrackId(tr.id);
                      setGain(tr.id, parseFloat((e.target as HTMLInputElement).value), false);
                    }}
                    onChange={(e) => {
                      setSelectedTrackId(tr.id);
                      setGain(tr.id, parseFloat(e.target.value), false);
                    }}
                    onPointerUp={(e) => {
                      setSelectedTrackId(tr.id);
                      setGain(tr.id, parseFloat((e.target as HTMLInputElement).value), true);
                    }}
                    onMouseUp={(e) => {
                      setSelectedTrackId(tr.id);
                      setGain(tr.id, parseFloat((e.target as HTMLInputElement).value), true);
                    }}
                    onTouchEnd={(e) => {
                      const el = e.target as HTMLInputElement;
                      setSelectedTrackId(tr.id);
                      setGain(tr.id, parseFloat(el.value), true);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setSelectedTrackId(tr.id);
                      setGain(tr.id, 0, true);
                    }}
                    style={{
                      flex: 1,
                      minWidth: 48,
                      maxWidth: 110,
                      height: 28,
                      margin: 0,
                      accentColor: brass,
                      cursor: "pointer",
                      touchAction: "none",
                    }}
                  />
                  <button
                    type="button"
                    title={isMuted ? "Unmute" : "Mute"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setMuted((m) => {
                        const next = { ...m, [tr.id]: !m[tr.id] };
                        mutedRef.current = next;
                        // Apply immediately so the in-flight RAF loop cannot un-mute
                        queueMicrotask(() => applyGains(undefined, true));
                        return next;
                      });
                    }}
                    style={{ ...miniChip(border, brass, isMuted, text, true), fontSize: 10 }}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    title={isSolo ? "Unsolo (multi-solo supported)" : "Solo — click multiple tracks to solo several"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSoloIds((prev) => {
                        const next = { ...prev };
                        if (next[tr.id]) delete next[tr.id];
                        else next[tr.id] = true;
                        soloIdsRef.current = next;
                        const keys = Object.keys(next).filter((k) => next[k]);
                        soloIdRef.current = keys.length === 1 ? keys[0] : keys.length ? keys[0] : null;
                        setSoloId(soloIdRef.current);
                        queueMicrotask(() => applyGains(undefined, true));
                        return next;
                      });
                    }}
                    style={miniChip(border, brass, isSolo, text, true)}
                  >
                    S
                  </button>
                    <div
                      role="separator"
                      aria-label="Resize track height"
                      title="Drag to resize track height"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                        const startH = trackHeightPx[tr.id] || rowH;
                        heightDragRef.current = { id: tr.id, startY: e.clientY, startH };
                        const onMove = (ev: PointerEvent) => {
                          const d = heightDragRef.current;
                          if (!d) return;
                          ev.preventDefault();
                          const next = d.startH + (ev.clientY - d.startY);
                          setTrackHeightPx((prev) => ({
                            ...prev,
                            [d.id]: Math.max(64, Math.min(560, next)),
                          }));
                        };
                        const onUp = (ev: PointerEvent) => {
                          heightDragRef.current = null;
                          try {
                            (e.currentTarget as HTMLElement).releasePointerCapture?.(ev.pointerId);
                          } catch {
                            /* */
                          }
                          window.removeEventListener("pointermove", onMove);
                          window.removeEventListener("pointerup", onUp);
                          window.removeEventListener("pointercancel", onUp);
                        };
                        window.addEventListener("pointermove", onMove, { passive: false });
                        window.addEventListener("pointerup", onUp);
                        window.addEventListener("pointercancel", onUp);
                      }}
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: isNarrow ? 22 : 14,
                        cursor: "ns-resize",
                        touchAction: "none",
                        zIndex: 8,
                        background: isNarrow
                          ? "linear-gradient(180deg, transparent, rgba(240,188,128,0.18))"
                          : "linear-gradient(180deg, transparent, rgba(255,255,255,0.08))",
                      }}
                    />
                  {/* ⋮ overflow — opens fixed menu (not clipped by row) */}
                  <button
                    type="button"
                    title="More track actions"
                    aria-label="More track actions"
                    aria-expanded={trackMenu?.trackId === tr.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedTrackId(tr.id);
                      if (trackMenu?.trackId === tr.id) {
                        setTrackMenu(null);
                        return;
                      }
                      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      const menuW = 200;
                      const menuH = 360;
                      const x = Math.min(
                        r.left,
                        (typeof window !== "undefined" ? window.innerWidth : 400) - menuW - 8
                      );
                      const y = Math.min(
                        r.bottom + 4,
                        (typeof window !== "undefined" ? window.innerHeight : 600) - menuH - 8
                      );
                      setTrackMenu({ trackId: tr.id, x: Math.max(8, x), y: Math.max(8, y) });
                      setStackMenuId(null);
                      setColorPickerId(null);
                    }}
                    style={{
                      ...miniChip(border, brass, trackMenu?.trackId === tr.id, text, true),
                      width: 24,
                      fontSize: 14,
                      letterSpacing: 0.02,
                      lineHeight: 1,
                    }}
                  >
                    ⋮
                  </button>
                </div>
                ) : null}

                {colorPickerId === tr.id && !sidebarCollapsed && (
                  <div
                    style={{
                      marginTop: 6,
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 4,
                    }}
                  >
                    {TRACK_COLOR_PRESETS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => void persistColor(tr.id, c)}
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: 4,
                          border: tr.color === c ? `2px solid ${text}` : `1px solid ${border}`,
                          background: c,
                          cursor: "pointer",
                          padding: 0,
                        }}
                      />
                    ))}
                  </div>
                )}

                                {stackMenuId === tr.id && tr.kind === "vocal" && !sidebarCollapsed && (
                  <div
                    className="ap-track-menu"
              role="menu"
                    aria-label="Stack and choir options"
                    style={{
                      marginTop: 6,
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                      padding: 8,
                      borderRadius: 8,
                      background: "rgba(12,10,8,0.95)",
                      border: `1px solid ${brass}`,
                      boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
                      flexShrink: 0,
                    }}
                  >
                    <div style={{ fontSize: 10, fontWeight: 700, color: brass, letterSpacing: 0.04, marginBottom: 2 }}>
                      STACK / CHOIR
                    </div>
                    {(
                      [
                        ["double", "Double"],
                        ["chorus_lift", "Chorus lift"],
                        ["choir_light", "Choir light"],
                        ["choir_full", "Choir full"],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={savingId === tr.id}
                        onClick={() => {
                          setStackMenuId(null);
                          void makeChoir(tr.id, mode);
                        }}
                        style={{
                          textAlign: "left",
                          padding: "6px 8px",
                          borderRadius: 6,
                          border: "none",
                          background: "transparent",
                          color: text,
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

              </div>
            );
          })}
          {tracks.length > 0 && (
            <div
              style={{
                padding: sidebarCollapsed ? "8px 4px" : isNarrow ? "8px 8px" : "10px 10px",
                borderBottom: `1px solid rgba(255,255,255,0.06)`,
                boxSizing: "border-box",
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                onClick={() => {
                  if (sidebarCollapsed) setSidebarCollapsed(false);
                  setShowAddTrack(true);
                }}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: sidebarCollapsed ? 0 : 8,
                  padding: sidebarCollapsed ? "8px 0" : isNarrow ? "8px 10px" : "9px 12px",
                  borderRadius: 10,
                  border: `1px dashed ${brass}88`,
                  background: "rgba(193,122,18,0.07)",
                  color: brass,
                  fontWeight: 700,
                  fontSize: sidebarCollapsed ? 16 : isNarrow ? 12 : 12.5,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  lineHeight: 1.2,
                }}
                title="Add track"
                aria-label="Add track"
              >
                {sidebarCollapsed ? (
                  "+"
                ) : (
                  <>
                    <span style={{ fontSize: 15, lineHeight: 1 }}>+</span>
                    Add track
                  </>
                )}
              </button>
            </div>
          )}
        </div>

        {/* RIGHT: timeline — horizontal + vertical scroll (vertical synced with headers) */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            position: "relative",
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
          }}
        >
        <div
          ref={timelineScrollRef}
          onScroll={onTimelineScroll}
          title="Scroll on ruler or Ctrl/⌘+scroll to zoom"
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            overflowX: "auto",
            overflowY: "auto",
            WebkitOverflowScrolling: "touch",
            // No rubber-band: the canvas never pulls away from the ruler / track headers,
            // and no blank background is exposed at the left or top edge.
            overscrollBehavior: "none",
            position: "relative",
            touchAction: "pan-x pan-y",
            background: bg,
          }}
        >
          <div
            style={{
              width: timelineW,
              minWidth: timelineW,
              // Fill the viewport vertically so the grid never stops above the bottom edge
              minHeight: "100%",
              position: "relative",
              boxSizing: "border-box",
              // DAW-style grid behind the lanes; scales with pxPerSec so it zooms with the clips
              ...timelineGridBackground(grid, pxPerSec),
              backgroundRepeat: "repeat-x",
              backgroundPosition: `0 ${TRACK_RULER_H}px`,
            }}
          >
            <div
              data-console-ruler=""
              style={{
                position: "sticky",
                top: 0,
                zIndex: 6,
                height: TRACK_RULER_H,
                width: timelineW,
                minWidth: timelineW,
                borderBottom: `1px solid ${border}`,
                background: `linear-gradient(${surface}, ${surface}), ${bg}`,
                cursor: "ew-resize",
                touchAction: "none",
              }}
              onPointerDown={(e) => {
                e.preventDefault();
                try {
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                } catch {
                  /* */
                }
                seekFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (e.pointerType === "mouse" && (e.buttons & 1) === 0) return;
                seekFromClientX(e.clientX);
              }}
              onClick={(e) => {
                seekFromClientX(e.clientX);
              }}
            >
              {/* Ruler: bar numbers + beat ticks when BPM is known, otherwise time */}
              {(() => {
                const totalSec = timelineW / Math.max(1e-6, pxPerSec);
                if (grid.mode === "bars") {
                  const barSec = (grid.barPx / pxPerSec);
                  const nBars = Math.ceil(totalSec / Math.max(1e-6, barSec)) + 1;
                  const out: React.ReactNode[] = [];
                  for (let i = 0; i < nBars; i += grid.barStride) {
                    const x = i * grid.barPx;
                    const labeled = i % grid.labelStride === 0;
                    out.push(
                      <div
                        key={`bar-${i}`}
                        style={{
                          position: "absolute",
                          left: x,
                          top: labeled ? 20 : 26,
                          bottom: 0,
                          width: 1,
                          background: labeled ? "rgba(255,255,255,0.32)" : "rgba(255,255,255,0.16)",
                          pointerEvents: "none",
                        }}
                      >
                        {labeled ? (
                          <span
                            style={{
                              position: "absolute",
                              top: -1,
                              left: 4,
                              fontSize: 10,
                              fontWeight: 650,
                              color: "rgba(255,255,255,0.62)",
                              fontVariantNumeric: "tabular-nums",
                              whiteSpace: "nowrap",
                              pointerEvents: "none",
                            }}
                          >
                            {i + 1}
                          </span>
                        ) : null}
                      </div>
                    );
                    if (grid.showBeats) {
                      for (let b = 1; b < 4; b++) {
                        out.push(
                          <div
                            key={`beat-${i}-${b}`}
                            style={{
                              position: "absolute",
                              left: x + b * grid.beatPx,
                              top: 30,
                              bottom: 0,
                              width: 1,
                              background: "rgba(255,255,255,0.14)",
                              pointerEvents: "none",
                            }}
                          />
                        );
                      }
                    }
                  }
                  return <>{out}</>;
                }
                const step = grid.stepSec;
                const out: React.ReactNode[] = [];
                for (let t = 0, k = 0; t <= totalSec + 0.001; t = Math.round((t + step) * 1000) / 1000, k++) {
                  const labeled = k % 2 === 0 || step * pxPerSec >= 56;
                  out.push(
                    <div
                      key={`t-${t}`}
                      style={{
                        position: "absolute",
                        left: t * pxPerSec,
                        top: labeled ? 20 : 27,
                        bottom: 0,
                        width: 1,
                        background: labeled ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.14)",
                        pointerEvents: "none",
                      }}
                    >
                      {labeled ? (
                        <span
                          style={{
                            position: "absolute",
                            top: -1,
                            left: 4,
                            fontSize: 10,
                            fontWeight: 600,
                            color: "rgba(255,255,255,0.58)",
                            fontVariantNumeric: "tabular-nums",
                            whiteSpace: "nowrap",
                            pointerEvents: "none",
                          }}
                        >
                          {formatTick(t, step)}
                        </span>
                      ) : null}
                    </div>
                  );
                }
                return <>{out}</>;
              })()}
              {sections.map((s) => (
                <div
                  key={s.id}
                  title={s.label}
                  style={{
                    position: "absolute",
                    left: msToX(s.startMs),
                    width: Math.max(8, msToX(s.endMs) - msToX(s.startMs)),
                    top: 3,
                    height: 16,
                    borderRadius: 5,
                    background: "rgba(193,122,18,0.22)",
                    border: `1px solid ${brass}`,
                    fontSize: 10,
                    fontWeight: 700,
                    lineHeight: "14px",
                    color: text,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    padding: "0 6px",
                    boxSizing: "border-box",
                  }}
                >
                  {s.label}
                </div>
              ))}
            </div>

            {tracks.map((tr) => {
              const expanded = expandedId === tr.id;
              const dimmed = !isAudible(tr.id, tr.kind);
              const isArmed = armedTrackId === tr.id && tr.kind === "vocal";
              const isLiveRec =
                isConsoleRecording &&
                consoleRecRef.current?.taskId === tr.id &&
                tr.kind === "vocal";
              // DAW-style: live region grows from playhead where Record was pressed
              const liveRecStartMs = isLiveRec
                ? Math.max(0, consoleRecRef.current?.recordStartMs ?? playheadMs)
                : tr.startMs;
              const liveEndMs = isLiveRec
                ? liveRecStartMs + Math.max(400, recordSeconds * 1000)
                : tr.endMs;
              const displayEndMs = isLiveRec ? liveEndMs : tr.endMs;
              const isTakeEditing = takeEditId === tr.id;
              const stackOpen = stackMenuId === tr.id;
              const colorOpen = colorPickerId === tr.id;
              const multiClips =
                tr.kind === "vocal" && tr.clips && tr.clips.length > 1 ? tr.clips : null;
              const primaryClip = multiClips ? multiClips[0] : tr.clips?.[0] || null;
              const hasPrimaryRegion = Boolean(isLiveRec || primaryClip || tr.url || tr.recordingId);
              const clipStartMs = isLiveRec
                ? liveRecStartMs
                : primaryClip
                  ? primaryClip.startMs
                  : tr.startMs;
              const clipEndMs = isLiveRec
                ? displayEndMs
                : primaryClip
                  ? primaryClip.endMs
                  : displayEndMs;
              // Any track with a clip list (even one clip, e.g. after a split half was deleted)
              // must trim the clip itself: layer start/end are ignored when clips exist, so the
              // old layer-level key made those trims silently do nothing.
              const dragKey = primaryClip ? `${tr.id}::${primaryClip.id}` : tr.id;
              const clipW = Math.max(10, msToX(clipEndMs) - msToX(clipStartMs));
              const rowH = trackRowHeight({
                expanded,
                stackOpen,
                colorOpen,
                takeEditing: isTakeEditing,
                isNarrow,
                customHeight: trackHeightPx[tr.id] ?? null,
              });
              // Waveform/clip fills most of the row — expand grows the visual, not empty chrome
              const clipH = isTakeEditing
                ? Math.min(Math.max(48, rowH - 16), rowH - 12)
                : Math.min(Math.max(expanded || trackHeightPx[tr.id] ? 40 : 28, rowH - 14), rowH - 10);
              return (
                <div
                  key={`tl-${tr.id}`}
                  style={{
                    position: "relative",
                    height: rowH,
                    minHeight: rowH,
                    maxHeight: rowH,
                    width: timelineW,
                    minWidth: timelineW,
                    boxSizing: "border-box",
                    borderBottom: `1px solid rgba(255,255,255,0.055)`,
                    background:
                      selectedTrackId === tr.id || isArmed
                        ? "rgba(255,255,255,0.035)"
                        : "transparent",
                  }}
                  onContextMenu={(e) => openTrackContextMenu(e, tr.id)}
                  onClick={(e) => {
                    // Empty lane / background — place playhead like a DAW
                    seekFromClientX(e.clientX);
                    setSelectedTrackId(tr.id);
                    if (tr.kind === "vocal") { setArmedTrackId(tr.id); noteGuidanceTrackClick(tr.id); }
                  }}
                >
                  {trackBusy[tr.id] ? (
                    <div
                      aria-live="polite"
                      aria-busy="true"
                      style={{
                        position: "absolute",
                        inset: 0,
                        zIndex: 40,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        pointerEvents: "none",
                        overflow: "hidden",
                        borderRadius: 4,
                        background:
                          "linear-gradient(90deg, rgba(8,8,12,0.55) 0%, rgba(18,18,28,0.72) 50%, rgba(8,8,12,0.55) 100%)",
                      }}
                    >
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          background:
                            "linear-gradient(110deg, transparent 25%, rgba(193,122,18,0.14) 45%, rgba(123,235,212,0.12) 55%, transparent 75%)",
                          backgroundSize: "200% 100%",
                          animation: "apTrackShimmer 1.4s ease-in-out infinite",
                        }}
                      />
                      <div
                        style={{
                          position: "relative",
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          padding: "8px 14px",
                          borderRadius: 999,
                          background: "rgba(12,12,18,0.88)",
                          border: `1px solid rgba(193,122,18,0.35)`,
                          boxShadow: "0 8px 28px rgba(0,0,0,0.45)",
                        }}
                      >
                        <span
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: "50%",
                            border: "2px solid rgba(193,122,18,0.25)",
                            borderTopColor: brass,
                            animation: "apTrackSpin 0.7s linear infinite",
                            flexShrink: 0,
                          }}
                        />
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            color: "#F4F1EC",
                            letterSpacing: "0.02em",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {trackBusy[tr.id]}
                        </span>
                      </div>
                    </div>
                  ) : null}
                  {hasPrimaryRegion && (
                  <div
                    data-layer-id={tr.id}
                    style={{
                      position: "absolute",
                      left: msToX(clipStartMs),
                      width: clipW,
                      top: expanded ? 12 : 8,
                      height: clipH,
                      borderRadius: 10,
                      background: isLiveRec
                        ? `linear-gradient(180deg, ${tr.color}ee, ${tr.color})`
                        : `linear-gradient(180deg, ${tr.color}f2, ${tr.color}d9)`,
                      border: `1px solid rgba(255,255,255,0.12)`,
                      boxShadow: isLiveRec
                        ? `0 0 0 2px #F07167, 0 0 16px ${tr.color}aa`
                        : isArmed
                          ? `0 0 0 2px ${brass}, 0 0 14px ${brass}99`
                          : selectedTrackId === tr.id
                            ? `0 0 0 2px #fff, 0 0 12px ${tr.color}88`
                            : `0 1px 0 rgba(0,0,0,0.35)`,
                      overflow: "hidden",
                      cursor: tr.kind === "vocal" ? (isTakeEditing ? "col-resize" : "grab") : "default",
                      touchAction: "none",
                      opacity: dimmed ? 0.4 : 1,
                      outline: isTakeEditing
                        ? `2px solid ${brass}`
                        : isArmed && !isLiveRec
                          ? `1px dashed ${brass}`
                          : undefined,
                    }}
                    onContextMenu={(e) =>
                      openTrackContextMenu(e, tr.id, primaryClip?.id || null)
                    }
                    onDoubleClick={(e) => { e.stopPropagation(); if (tr.kind === "vocal" && !isTakeEditing) { setSelectedTrackId(tr.id); setSelectedClipId(primaryClip?.id || null); setClipToolsOpen(true); } }}
                    onPointerDown={
                      tr.kind === "vocal"
                        ? (e) => {
                            // Long-press alternative is contextmenu event on most browsers
                            setSelectedTrackId(tr.id);
                            setArmedTrackId(tr.id);
                            if (isTakeEditing && takeDurationMs > 0) {
                              e.stopPropagation();
                              e.preventDefault();
                              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                              const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                              const ms = x * takeDurationMs;
                              takeSelDragRef.current = {
                                mode: "create",
                                originX: e.clientX,
                                originStart: ms,
                                originEnd: ms,
                              };
                              setTakeSel({ startMs: ms, endMs: ms });
                              try {
                                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                              } catch {
                                /* */
                              }
                              return;
                            }
                            // Allow drag even before waveform URL resolves (uploaded takes).
                            if (!isLiveRec) {
                              onClipPointerDown(
                                e,
                                dragKey,
                                "move",
                                clipStartMs,
                                clipEndMs
                              );
                              if (primaryClip) setSelectedClipId(primaryClip.id);
                            }
                          }
                        : () => setSelectedTrackId(tr.id)
                    }
                    onPointerMove={
                      isTakeEditing
                        ? (e) => {
                            const d = takeSelDragRef.current;
                            if (!d || takeDurationMs <= 0) return;
                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                            const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                            const ms = x * takeDurationMs;
                            setTakeSel({
                              startMs: Math.min(d.originStart, ms),
                              endMs: Math.max(d.originStart, ms),
                            });
                          }
                        : onClipPointerMove
                    }
                    onPointerUp={
                      isTakeEditing
                        ? () => {
                            takeSelDragRef.current = null;
                            setTakeSel((sel) =>
                              sel && takeDurationMs > 0 ? normalizeRegion(sel, takeDurationMs) : sel
                            );
                          }
                        : onClipPointerUp
                    }
                    onPointerCancel={
                      isTakeEditing
                        ? () => {
                            takeSelDragRef.current = null;
                          }
                        : onClipPointerUp
                    }
                  >
                    {isLiveRec ? (
                      <LiveClipWave
                        peaks={livePeaks}
                        color={tr.color}
                        width={clipW}
                        height={clipH}
                      />
                    ) : (
                      <WaveformCanvas
                        peaks={
                          peaksById[primaryClip?.id || tr.id] ||
                          peaksById[tr.id] ||
                          null
                        }
                        color={tr.color}
                        width={clipW}
                        height={clipH}
                        dimmed={dimmed}
                        offsetMs={
                          primaryClip?.offsetMs ?? tr.mediaOffsetMs ?? 0
                        }
                        durationMs={Math.max(50, clipEndMs - clipStartMs)}
                        sourceDurationMs={(() => {
                          const recId = primaryClip?.recordingId || tr.recordingId;
                          const known = sourceAudioMs(
                            [
                              recId ? `/api/recordings/${recId}/audio` : null,
                              primaryClip?.audioUrl,
                              tr.url,
                            ],
                            [primaryClip?.id, tr.id]
                          );
                          if (known) return known;
                          const off = primaryClip?.offsetMs ?? tr.mediaOffsetMs ?? 0;
                          return Math.max(off + (clipEndMs - clipStartMs), 1000);
                        })()}
                        selected={
                          selectedTrackId === tr.id ||
                          selectedClipId === (primaryClip?.id || null)
                        }
                      />
                    )}
                    {/* Name on clip only when side editor is open (collapsed uses vertical rail name) */}
                    {!sidebarCollapsed && (
                      <div
                        style={{
                          position: "absolute",
                          left: 8,
                          top: 0,
                          bottom: 0,
                          maxWidth: "72%",
                          display: "flex",
                          alignItems: "center",
                          fontSize: clipH >= 40 ? 12 : 10,
                          fontWeight: 800,
                          letterSpacing: 0.01,
                          color: "rgba(255,255,255,0.95)",
                          textShadow:
                            "0 1px 2px rgba(0,0,0,0.65), 0 0 8px rgba(0,0,0,0.35)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          pointerEvents: "none",
                          zIndex: 2,
                          paddingRight: 8,
                        }}
                      >
                        {tr.label || (tr.kind === "beat" ? "Beat" : "Vocal")}
                      </div>
                    )}
                    {/* Region selection on the same recording waveform */}
                    {isTakeEditing && takeSel && takeDurationMs > 0 ? (
                      <div
                        style={{
                          position: "absolute",
                          top: 0,
                          bottom: 0,
                          left: `${(Math.min(takeSel.startMs, takeSel.endMs) / takeDurationMs) * 100}%`,
                          width: `${(Math.abs(takeSel.endMs - takeSel.startMs) / takeDurationMs) * 100}%`,
                          background: "rgba(193,122,18,0.32)",
                          borderLeft: `2px solid #fff`,
                          borderRight: `2px solid #fff`,
                          boxShadow: "inset 0 0 0 1px rgba(193,122,18,0.8)",
                          pointerEvents: "none",
                          zIndex: 3,
                        }}
                      />
                    ) : null}
                    {tr.kind === "vocal" &&
                      !isTakeEditing &&
                      ((selectedClipId != null &&
                        primaryClip != null &&
                        selectedClipId === primaryClip.id) ||
                        selectedTrackId === tr.id) && (
                      <>
                        <ClipEdgeHandle
                          side="start"
                          wide={isNarrow}
                          onPointerDown={(e) =>
                            onClipPointerDown(e, dragKey, "trim-start", clipStartMs, clipEndMs)
                          }
                        />
                        <ClipEdgeHandle
                          side="end"
                          wide={isNarrow}
                          onPointerDown={(e) =>
                            onClipPointerDown(e, dragKey, "trim-end", clipStartMs, clipEndMs)
                          }
                        />
                      </>
                    )}
                  </div>
                  )}
                  {!hasPrimaryRegion && tr.kind === "vocal" && (
                    <div
                      style={{
                        position: "absolute",
                        inset: "8px 12px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 8,
                        border: `1px dashed ${isArmed ? brass : border}`,
                        borderRadius: 10,
                        background: isArmed ? "rgba(193,122,18,0.06)" : "rgba(255,255,255,0.018)",
                        color: isArmed ? brass : mutedText,
                        fontSize: 11,
                        fontWeight: 650,
                        pointerEvents: "none",
                      }}
                    >
                      <span style={{ width: 7, height: 7, borderRadius: 999, background: "#F07167" }} />
                      Tap this lane to choose a start point, then press Record
                    </div>
                  )}
                  {/* Additional split clips on the same track lane */}
                  {multiClips
                    ? multiClips.slice(1).map((clip) => {
                        const cW = Math.max(
                          10,
                          msToX(clip.endMs) - msToX(clip.startMs)
                        );
                        const cKey = `${tr.id}::${clip.id}`;
                        return (
                          <div
                            key={cKey}
                            data-layer-id={tr.id}
                            data-clip-id={clip.id}
                            style={{
                              position: "absolute",
                              left: msToX(clip.startMs),
                              width: cW,
                              top: expanded ? 12 : 8,
                              height: clipH,
                              borderRadius: 10,
                              background: `linear-gradient(180deg, ${tr.color}f2, ${tr.color}d9)`,
                              border: `1px solid rgba(255,255,255,0.12)`,
                              boxShadow:
                                selectedClipId === clip.id
                                  ? `0 0 0 2px #fff, 0 0 12px ${tr.color}88`
                                  : `0 1px 0 rgba(0,0,0,0.35)`,
                              overflow: "hidden",
                              cursor: "grab",
                              touchAction: "none",
                              opacity: dimmed ? 0.4 : 1,
                            }}
                            onDoubleClick={(e) => { e.stopPropagation(); setSelectedTrackId(tr.id); setSelectedClipId(clip.id); setClipToolsOpen(true); }}
                            onContextMenu={(e) => openTrackContextMenu(e, tr.id, clip.id)}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelectedTrackId(tr.id);
                              setSelectedClipId(clip.id);
                              setArmedTrackId(tr.id);
                              onClipPointerDown(
                                e,
                                cKey,
                                "move",
                                clip.startMs,
                                clip.endMs
                              );
                            }}
                            onPointerMove={onClipPointerMove}
                            onPointerUp={onClipPointerUp}
                            onPointerCancel={onClipPointerUp}
                          >
                            <WaveformCanvas
                              peaks={peaksById[clip.id] || peaksById[tr.id] || null}
                              color={tr.color}
                              width={cW}
                              height={clipH}
                              dimmed={dimmed}
                              offsetMs={clip.offsetMs || 0}
                              durationMs={Math.max(50, clip.endMs - clip.startMs)}
                              sourceDurationMs={(() => {
                                const known = sourceAudioMs(
                                  [
                                    clip.recordingId ? `/api/recordings/${clip.recordingId}/audio` : null,
                                    clip.audioUrl,
                                    clip.recordingId || clip.audioUrl ? null : tr.url,
                                  ],
                                  [clip.id]
                                );
                                if (known) return known;
                                return Math.max(
                                  (clip.offsetMs || 0) + (clip.endMs - clip.startMs),
                                  1000
                                );
                              })()}
                              selected={selectedClipId === clip.id}
                            />
                            {selectedClipId === clip.id && (
                              <>
                                <ClipEdgeHandle
                                  side="start"
                                  wide={isNarrow}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    onClipPointerDown(
                                      e,
                                      cKey,
                                      "trim-start",
                                      clip.startMs,
                                      clip.endMs
                                    );
                                  }}
                                />
                                <ClipEdgeHandle
                                  side="end"
                                  wide={isNarrow}
                                  onPointerDown={(e) => {
                                    e.stopPropagation();
                                    onClipPointerDown(
                                      e,
                                      cKey,
                                      "trim-end",
                                      clip.startMs,
                                      clip.endMs
                                    );
                                  }}
                                />
                              </>
                            )}
                          </div>
                        );
                      })
                    : null}
                  {isTakeEditing ? (
                    <div className="ap-edit-toolbar"
                      style={{
                        position: "absolute",
                        left: msToX(tr.startMs),
                        top: (expanded ? 12 : 8) + clipH + 6,
                        width: Math.max(clipW, 280),
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                        zIndex: 6,
                        padding: "4px 6px",
                        borderRadius: 8,
                        background: "rgba(12,12,16,0.92)",
                        border: `1px solid ${brass}`,
                        boxShadow: "0 4px 16px rgba(0,0,0,0.35)",
                      }}
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <span style={{ fontSize: 10, fontWeight: 800, color: brass, marginRight: 4 }}>
                        EDIT
                        {retakeTarget ? " · RETAKE" : ""}
                      </span>
                      <button type="button" aria-label="Play selected audio" title="Play selected audio" onClick={playTakeSelection}
                        style={{ height: 28, padding: "0 10px", borderRadius: 999, border: `1px solid ${border}`, background: "rgba(255,255,255,0.08)", color: text, fontWeight: 700, fontSize: 11, cursor: "pointer", fontFamily: "inherit" }}>
                        ▶
                      </button>
                      <button type="button" disabled={!isValidRegion(takeSel, takeDurationMs) || takeEditBusy}
                        onClick={applyTakeDelete}
                        style={{ height: 28, padding: "0 10px", borderRadius: 999, border: "1px solid rgba(240,113,103,0.45)", background: "rgba(240,113,103,0.12)", color: "#F07167", fontWeight: 700, fontSize: 11, cursor: "pointer", fontFamily: "inherit", opacity: isValidRegion(takeSel, takeDurationMs) ? 1 : 0.4 }}>
                        Delete
                      </button>
                      <button type="button" disabled={!isValidRegion(takeSel, takeDurationMs) || takeEditBusy}
                        onClick={applyTakeKeep}
                        style={{ height: 28, padding: "0 10px", borderRadius: 999, border: `1px solid ${border}`, background: "rgba(255,255,255,0.08)", color: text, fontWeight: 700, fontSize: 11, cursor: "pointer", fontFamily: "inherit", opacity: isValidRegion(takeSel, takeDurationMs) ? 1 : 0.4 }}>
                        Keep
                      </button>
                      <button type="button" disabled={!isValidRegion(takeSel, takeDurationMs) || takeEditBusy || isConsoleRecording}
                        onClick={startRetakeRegion}
                        style={{ height: 28, padding: "0 10px", borderRadius: 999, border: `1px solid ${brass}`, background: retakeTarget ? "rgba(193,122,18,0.22)" : "rgba(255,255,255,0.06)", color: brass, fontWeight: 800, fontSize: 11, cursor: "pointer", fontFamily: "inherit", opacity: isValidRegion(takeSel, takeDurationMs) ? 1 : 0.4 }}>
                        Retake
                      </button>
                      <button type="button" disabled={takeUndoDepth === 0 || takeEditBusy}
                        aria-label="Undo take edit" title="Undo take edit"
                        onClick={undoTakeEdit}
                        style={{ height: 28, padding: "0 10px", borderRadius: 999, border: `1px solid ${border}`, background: "rgba(255,255,255,0.08)", color: text, fontWeight: 700, fontSize: 11, cursor: "pointer", fontFamily: "inherit" }}>
                        ↶
                      </button>
                      <button type="button" disabled={takeRedoStackRef.current.length === 0 || takeEditBusy}
                        aria-label="Redo take edit" title="Redo take edit"
                        onClick={redoTakeEdit}
                        style={{ height: 28, padding: "0 10px", borderRadius: 999, border: `1px solid ${border}`, background: "rgba(255,255,255,0.08)", color: text, fontWeight: 700, fontSize: 11, cursor: takeRedoStackRef.current.length ? "pointer" : "default", fontFamily: "inherit", opacity: takeRedoStackRef.current.length ? 1 : 0.4 }}>
                        ↷
                      </button>
                      <button type="button" onClick={cancelTakeEdit} disabled={takeEditBusy}
                        style={{ height: 28, padding: "0 10px", borderRadius: 999, border: `1px solid ${border}`, background: "transparent", color: mutedText, fontWeight: 700, fontSize: 11, cursor: "pointer", fontFamily: "inherit" }}>
                        Cancel
                      </button>
                      <button type="button" onClick={() => void commitTakeEdit()} disabled={takeEditBusy}
                        style={{ height: 28, padding: "0 12px", borderRadius: 999, border: "none", background: `${brass}`, color: "#0B0A0F", fontWeight: 800, fontSize: 11, cursor: "pointer", fontFamily: "inherit" }}>
                        {takeEditBusy ? "…" : "Done"}
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
            {/* Loop region highlight (selected track or session) */}
            {loopOn && loopRange ? (
              <div
                aria-hidden
                style={{
                  position: "absolute",
                  top: TRACK_RULER_H,
                  bottom: 0,
                  left: msToX(loopRange.startMs),
                  width: Math.max(2, msToX(loopRange.endMs) - msToX(loopRange.startMs)),
                  background: "rgba(193,122,18,0.08)",
                  borderLeft: `1px solid ${brass}`,
                  borderRight: `1px solid ${brass}`,
                  pointerEvents: "none",
                  zIndex: 4,
                }}
              />
            ) : null}
            {/* Single full-height playhead — one line through ruler + every track */}
            <div
              ref={playheadElRef}
              aria-hidden
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: 0,
                zIndex: 25,
                pointerEvents: "none",
                willChange: "transform",
              }}
            >
              {/* Triangle head on the ruler */}
              <div
                style={{
                  position: "absolute",
                  top: 0,
                  left: -6,
                  width: 0,
                  height: 0,
                  borderLeft: "6px solid transparent",
                  borderRight: "6px solid transparent",
                  borderTop: "9px solid #F07167",
                  filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.35))",
                }}
              />
              {/* Crisp 2px line */}
              <div
                style={{
                  position: "absolute",
                  top: 8,
                  bottom: 0,
                  left: -1,
                  width: 2,
                  background: "linear-gradient(180deg, #F07167 0%, #E85A52 100%)",
                  boxShadow: "0 0 0 1px rgba(240,113,103,0.25), 0 0 10px rgba(240,113,103,0.45)",
                  borderRadius: 1,
                }}
              />
            </div>
          </div>
        </div>

        {/* Zoom dock: compact icon buttons (zoom out / zoom in / fit), no slider */}
        <div
          role="group"
          aria-label="Timeline zoom"
          style={{
            position: "absolute",
            left: isNarrow ? 8 : 12,
            bottom: isNarrow ? 8 : 12,
            zIndex: 28,
            display: "flex",
            alignItems: "center",
            gap: 2,
            padding: 3,
            borderRadius: 10,
            background: "rgba(14, 14, 18, 0.88)",
            border: "1px solid rgba(255,255,255,0.08)",
            boxShadow: "0 6px 20px rgba(0,0,0,0.4)",
            backdropFilter: "blur(12px)",
            WebkitBackdropFilter: "blur(12px)",
            pointerEvents: "auto",
            flexWrap: "nowrap",
            width: "max-content",
            maxWidth: "calc(100% - 16px)",
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {([
            { label: "Zoom out", factor: 1 / 1.25, disabled: pxPerSec <= ZOOM_MIN + 0.01, icon: <ZoomGlassIcon plus={false} /> },
            { label: "Zoom in", factor: 1.25, disabled: pxPerSec >= ZOOM_MAX - 0.01, icon: <ZoomGlassIcon plus /> },
          ] as const).map((b) => (
            <button
              key={b.label}
              type="button"
              aria-label={b.label}
              title={b.label}
              disabled={b.disabled}
              className="ap-zoom-btn"
              onClick={(e) => { if (e.detail === 0) applyTimelineZoom(b.factor, timelineZoomAnchorX()); }}
              onPointerDown={(e) => startZoomHold(b.factor, e)}
              onPointerUp={stopZoomHold}
              onPointerLeave={stopZoomHold}
              onPointerCancel={stopZoomHold}
              style={{
                width: isNarrow ? 34 : 30,
                height: isNarrow ? 34 : 30,
                touchAction: "manipulation",
                borderRadius: 7,
                border: "none",
                background: "transparent",
                color: b.disabled ? "rgba(255,255,255,0.25)" : "rgba(255,255,255,0.82)",
                cursor: b.disabled ? "default" : "pointer",
                display: "grid",
                placeItems: "center",
                flexShrink: 0,
                padding: 0,
              }}
            >
              {b.icon}
            </button>
          ))}
          <div style={{ width: 1, height: 16, background: "rgba(255,255,255,0.1)", margin: "0 2px", flexShrink: 0 }} />
          <button
            type="button"
            aria-label="Fit song to view"
            title="Fit song to view"
            className="ap-zoom-btn"
            onClick={() => fitTimelineToView()}
            style={{
              width: isNarrow ? 34 : 30,
              height: isNarrow ? 34 : 30,
              borderRadius: 7,
              border: "none",
              background: "transparent",
              color: "rgba(255,255,255,0.82)",
              cursor: "pointer",
              display: "grid",
              placeItems: "center",
              flexShrink: 0,
              padding: 0,
              touchAction: "manipulation",
            }}
          >
            <FitViewIcon />
          </button>
          <style>{`.ap-zoom-btn:not(:disabled):hover{background:rgba(255,255,255,0.08)!important;color:#fff!important}.ap-zoom-btn:not(:disabled):active{background:rgba(255,255,255,0.14)!important}.ap-zoom-btn:focus-visible{outline:2px solid ${brass};outline-offset:1px}`}</style>
        </div>
        </div>
      </div>





      {/* Produce status — compact, non-blocking */}
      
{projectId && produceUi !== "idle" ? (
        <>
        {produceUi === "complete" ? (
          // Tap outside the ready panel closes it (also clears the reopen flag).
          <div
            aria-hidden="true"
            data-testid="produce-ready-backdrop"
            onClick={dismissProducePanel}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 44,
              background: "rgba(0,0,0,0.35)",
            }}
          />
        ) : null}
        <div
          style={{
            position: "absolute",
            left: 12,
            right: 12,
            top: isNarrow ? 88 : 64,
            // Above the AP prompt / "AP · Session" panel (zIndex 40) while the ready panel is open
            zIndex: produceUi === "complete" ? 45 : 35,
            display: "flex",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <style>{`@keyframes apShimmer { 0% { background-position: 0% 50%; } 100% { background-position: 200% 50%; } }`}</style>
          <div
            style={{
              pointerEvents: "auto",
              position: "relative",
              width: "100%",
              maxWidth: 420,
              borderRadius: 14,
              padding: "12px 14px",
              background: "rgba(18,18,24,0.94)",
              border: `1px solid ${
                produceUi === "failed"
                  ? "rgba(240,113,103,0.35)"
                  : produceUi === "complete"
                    ? "rgba(52,211,153,0.35)"
                    : "rgba(193,122,18,0.35)"
              }`,
              boxShadow: "0 12px 40px rgba(0,0,0,0.45)",
              backdropFilter: "blur(12px)",
            }}
          >
            {produceUi === "producing" || produceUi === "starting" ? (
              <>
                <div style={{ fontSize: 13, fontWeight: 800, color: brass, marginBottom: 4 }}>
                  {produceUi === "starting" ? "Starting production…" : "AP is producing your song"}
                </div>
                <div style={{ fontSize: 12, color: mutedText, lineHeight: 1.45, marginBottom: 6 }}>
                  {humanProduceStage(produceStage)}
                </div>
                <div style={{ fontSize: 11, color: mutedText, marginBottom: 8 }}>
                  {produceJobStatus
                    ? produceJobStatus === "queued"
                      ? "Status: queued — waiting for the studio worker"
                      : produceJobStatus === "processing"
                        ? "Status: processing on the studio engine"
                        : `Status: ${produceJobStatus}`
                    : "Connecting to production…"}
                  {typeof produceProgress === "number" && produceProgress > 0
                    ? ` · ${produceProgress}%`
                    : ""}
                </div>
                <div
                  style={{
                    height: 4,
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.08)",
                    overflow: "hidden",
                    marginBottom: 10,
                  }}
                >
                  <div
                    style={{
                      height: "100%",
                      width: `${Math.max(8, produceProgress || 8)}%`,
                      borderRadius: 999,
                      background: `linear-gradient(90deg, ${brass}, ${brass})`,
                      transition: "width 0.4s ease",
                    }}
                  />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {(
                    [
                      ["queued", "Queue job"],
                      ["analyzing", "Analyze vocals"],
                      ["restoring", "Clean vocals"],
                      ["arranging", "Arrange on beat"],
                      ["mixing", "Mix with beat"],
                      ["mastering", "Master"],
                      ["complete", "Export"],
                    ] as const
                  ).map(([key, label]) => {
                    const order = ["queued", "analyzing", "restoring", "arranging", "mixing", "mastering", "completed"];
                    const curRaw = String(produceStage || "queued").toLowerCase().trim();
                    const jobSt = String(produceJobStatus || "").toLowerCase();
                    const progress = typeof produceProgress === "number" ? produceProgress : 0;
                    const normalizeStage = (x: string): string => {
                      // Still waiting for worker — stay on first step
                      if (
                        jobSt === "queued" ||
                        jobSt === "pending" ||
                        !x ||
                        x === "queued" ||
                        x === "pending" ||
                        x.includes("waiting") ||
                        x.includes("preparing") ||
                        x.includes("queue")
                      ) {
                        return "queued";
                      }
                      if (x.includes("analy") || x.includes("collect") || x.includes("ingest"))
                        return "analyzing";
                      if (x.includes("restor") || x.includes("clean")) return "restoring";
                      if (x.includes("arrang") || x.includes("polish") || x.includes("space"))
                        return "arranging";
                      if (x.includes("mix")) return "mixing";
                      if (x.includes("master") || x.includes("quality") || x === "qc") return "mastering";
                      if (x.includes("complete") || x.includes("export") || x === "done") return "completed";
                      // progress fallback for unknown stage strings
                      if (progress >= 98 || progress >= 100) return "completed";
                      if (progress >= 90) return "completed";
                      if (progress >= 82) return "mastering";
                      if (progress >= 70) return "mixing";
                      if (progress >= 48) return "arranging";
                      if (progress >= 28) return "restoring";
                      if (progress >= 12) return "analyzing";
                      return "queued";
                    };
                    // If server says queued, never show Analyze/Arrange as active (stale progress)
                    const statusLower = String(produceJobStatus || "").toLowerCase();
                    const cur =
                      statusLower === "queued" || statusLower === "starting"
                        ? "queued"
                        : normalizeStage(curRaw);
                    let curIdx = order.indexOf(cur);
                    // Never assume "arranging" just because the UI is open — unknown → queued
                    if (curIdx < 0) curIdx = 0;
                    const stepIdx = order.indexOf(key);
                    // This block only renders while producing/starting — mark prior steps done
                    const done = stepIdx >= 0 && curIdx > stepIdx;
                    const active = stepIdx === curIdx;
                    return (
                      <div
                        key={key}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          fontSize: 11,
                          color: active ? brass : done ? mutedText : "rgba(255,255,255,0.28)",
                          fontWeight: active ? 700 : 500,
                        }}
                      >
                        <span style={{ width: 12, textAlign: "center" }}>
                          {done ? "✓" : active ? "●" : "○"}
                        </span>
                        {label}
                      </div>
                    );
                  })}
                </div>
                {produceJobId ? (
                  <div style={{ fontSize: 10, color: "rgba(255,255,255,0.28)", marginTop: 8 }}>
                    Job {String(produceJobId).slice(0, 8)}…
                  </div>
                ) : null}
                <button
                  type="button"
                  onClick={() => void cancelProduce("user")}
                  style={{
                    marginTop: 14,
                    width: "100%",
                    padding: "10px 14px",
                    borderRadius: 12,
                    border: "1px solid rgba(255,255,255,0.14)",
                    background: "rgba(0,0,0,0.35)",
                    color: "rgba(255,255,255,0.85)",
                    fontSize: 13,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Cancel production
                </button>
                <div style={{ fontSize: 10, color: "rgba(255,255,255,0.32)", marginTop: 8, lineHeight: 1.4 }}>
                  Auto-cancels after 120 minutes if still running. Recordings stay safe either way.
                </div>
              </>
            ) : null}

            {produceUi === "complete" ? (
              <>
                <button
                  type="button"
                  onClick={dismissProducePanel}
                  aria-label="Close"
                  title="Close"
                  data-testid="produce-ready-close"
                  style={{
                    position: "absolute",
                    top: 4,
                    right: 4,
                    width: 40,
                    height: 40,
                    borderRadius: 999,
                    border: "none",
                    background: "rgba(255,255,255,0.08)",
                    color: "rgba(255,255,255,0.9)",
                    cursor: "pointer",
                    display: "grid",
                    placeItems: "center",
                    padding: 0,
                    touchAction: "manipulation",
                    zIndex: 1,
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
                <div
                  style={{
                    fontSize: 14,
                    fontWeight: 800,
                    color: "#6EE7B7",
                    marginBottom: 10,
                    paddingRight: 44,
                    minHeight: 32,
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  Your song is ready
                </div>
                {masterUrl ? (
                  <>
                    <audio
                      ref={masterAudioRef}
                      src={masterUrl}
                      preload="metadata"
                      onTimeUpdate={(e) =>
                        setMasterTime((e.target as HTMLAudioElement).currentTime)
                      }
                      onLoadedMetadata={(e) =>
                        setMasterDur((e.target as HTMLAudioElement).duration || 0)
                      }
                      onEnded={() => setMasterPlaying(false)}
                      onPlay={() => setMasterPlaying(true)}
                      onPause={() => setMasterPlaying(false)}
                      style={{ display: "none" }}
                    />
                    <div style={{ marginBottom: 10 }}>
                      <div
                        ref={masterScrubRef}
                        role="slider"
                        aria-label="Seek"
                        aria-valuemin={0}
                        aria-valuemax={Math.round(masterDur)}
                        aria-valuenow={Math.round(masterTime)}
                        aria-valuetext={`${formatMs(masterTime * 1000)} of ${formatMs(masterDur * 1000)}`}
                        tabIndex={0}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          (e.currentTarget as HTMLDivElement).setPointerCapture?.(e.pointerId);
                          masterScrubAt(e.clientX);
                        }}
                        onPointerMove={(e) => {
                          if (e.buttons === 0 && e.pointerType === "mouse") return;
                          if (!(e.currentTarget as HTMLDivElement).hasPointerCapture?.(e.pointerId)) return;
                          masterScrubAt(e.clientX);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowLeft") { e.preventDefault(); skipMaster(-5); }
                          else if (e.key === "ArrowRight") { e.preventDefault(); skipMaster(5); }
                        }}
                        style={{
                          position: "relative",
                          height: 22,
                          display: "flex",
                          alignItems: "center",
                          cursor: masterDur > 0 ? "pointer" : "default",
                          touchAction: "none",
                          outline: "none",
                        }}
                      >
                        <div style={{ position: "absolute", left: 0, right: 0, height: 4, borderRadius: 999, background: "rgba(255,255,255,0.12)" }} />
                        <div
                          style={{
                            position: "absolute",
                            left: 0,
                            height: 4,
                            borderRadius: 999,
                            background: brass,
                            width: `${masterDur > 0 ? Math.min(100, (masterTime / masterDur) * 100) : 0}%`,
                          }}
                        />
                        <div
                          style={{
                            position: "absolute",
                            left: `calc(${masterDur > 0 ? Math.min(100, (masterTime / masterDur) * 100) : 0}% - 7px)`,
                            width: 14,
                            height: 14,
                            borderRadius: 999,
                            background: "#fff",
                            boxShadow: "0 1px 4px rgba(0,0,0,0.5)",
                          }}
                        />
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: faint, fontVariantNumeric: "tabular-nums", marginTop: 2 }}>
                        <span>{formatMs(masterTime * 1000)}</span>
                        <span>{formatMs(masterDur * 1000)}</span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 18, marginTop: 4 }}>
                        <button
                          type="button"
                          onClick={() => skipMaster(-10)}
                          aria-label="Back 10 seconds"
                          title="Back 10 seconds"
                          className="ap-skip-btn"
                          style={{ width: 40, height: 40, borderRadius: 999, border: "none", background: "transparent", color: "rgba(255,255,255,0.85)", cursor: "pointer", display: "grid", placeItems: "center", touchAction: "manipulation", padding: 0 }}
                        >
                          <SkipSecondsIcon forward={false} />
                        </button>
                        <button
                          type="button"
                          onClick={toggleMasterPlay}
                          style={{
                            width: 48,
                            height: 48,
                            borderRadius: 999,
                            border: "none",
                            background: `${brass}`,
                            color: "#0B0A0F",
                            cursor: "pointer",
                            flexShrink: 0,
                            display: "grid",
                            placeItems: "center",
                            touchAction: "manipulation",
                            padding: 0,
                          }}
                          aria-label={masterPlaying ? "Pause" : "Play"}
                        >
                          {masterPlaying ? (
                            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" /></svg>
                          ) : (
                            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor" /></svg>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => skipMaster(10)}
                          aria-label="Forward 10 seconds"
                          title="Forward 10 seconds"
                          className="ap-skip-btn"
                          style={{ width: 40, height: 40, borderRadius: 999, border: "none", background: "transparent", color: "rgba(255,255,255,0.85)", cursor: "pointer", display: "grid", placeItems: "center", touchAction: "manipulation", padding: 0 }}
                        >
                          <SkipSecondsIcon forward />
                        </button>
                      </div>
                      <style>{`.ap-skip-btn:hover{background:rgba(255,255,255,0.08)!important;color:#fff!important}.ap-skip-btn:active{background:rgba(255,255,255,0.14)!important}`}</style>
                    </div>
                  </>
                ) : (
                  <div style={{ fontSize: 12, color: mutedText, marginBottom: 10 }}>
                    Preparing playback… Download is available.
                  </div>
                )}
                {produceError ? (
                  <div
                    style={{
                      fontSize: 12,
                      color: "#F07167",
                      marginBottom: 10,
                      lineHeight: 1.4,
                    }}
                  >
                    {produceError}
                  </div>
                ) : null}
                {payNotice ? (
                  <div style={{ fontSize: 12, color: mutedText, marginBottom: 10, lineHeight: 1.4 }}>
                    {payNotice}
                  </div>
                ) : null}
                {!songUnlocked ? (
                  <button
                    type="button"
                    data-analytics="console_buy_song"
                    onClick={() => {
                      trackProductEvent("buy_click", { surface: "console", projectId });
                      setPaywallOpen(true);
                    }}
                    style={{
                      width: "100%",
                      height: 40,
                      marginBottom: 8,
                      borderRadius: 999,
                      border: "none",
                      background: brass,
                      color: "#0B0A0F",
                      fontWeight: 800,
                      fontSize: 13,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    {`Buy this song · $${(buyQuote?.totalUsd ?? SESSION_PRICE_USD).toFixed(2)}`}
                  </button>
                ) : null}
                {!songUnlocked && buyQuote && buyQuote.beatCostUsd > 0 ? (
                  <div data-testid="console-beat-extra" style={{ fontSize: 11.5, color: mutedText, margin: "-2px 0 8px", textAlign: "center", lineHeight: 1.4 }}>
                    {`$${buyQuote.baseUsd.toFixed(2)} song + $${buyQuote.beatCostUsd.toFixed(2)} AP beat (your free beat is used)`}
                  </div>
                ) : null}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    disabled={downloadBusy}
                    onClick={() => void downloadMaster("wav")}
                    style={{
                      flex: 1,
                      minWidth: 90,
                      height: 36,
                      borderRadius: 999,
                      border: "none",
                      background: `${brass}`,
                      color: "#0B0A0F",
                      fontWeight: 800,
                      fontSize: 12,
                      cursor: downloadBusy ? "default" : "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    {downloadBusy ? "…" : "Download WAV"}
                  </button>
                  <button
                    type="button"
                    disabled={downloadBusy}
                    onClick={() => void downloadMaster("mp3")}
                    style={{
                      flex: 1,
                      minWidth: 90,
                      height: 36,
                      borderRadius: 999,
                      border: `1px solid ${border}`,
                      background: "rgba(255,255,255,0.06)",
                      color: text,
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: downloadBusy ? "default" : "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    Download MP3
                  </button>
                  <button
                    type="button"
                    onClick={() => void startConsoleProduce({ fresh: true })}
                    style={{
                      height: 36,
                      padding: "0 14px",
                      borderRadius: 999,
                      border: `1px solid ${border}`,
                      background: "rgba(255,255,255,0.06)",
                      color: text,
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    Produce again
                  </button>
                  <button
                    type="button"
                    onClick={dismissProducePanel}
                    style={{
                      height: 36,
                      padding: "0 14px",
                      borderRadius: 999,
                      border: `1px solid ${border}`,
                      background: "transparent",
                      color: mutedText,
                      fontWeight: 700,
                      fontSize: 12,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    Close
                  </button>
                </div>
              </>
            ) : null}

            {produceUi === "failed" ? (
              <>
                <div style={{ fontSize: 13, fontWeight: 800, color: "#F07167", marginBottom: 6 }}>
                  Production didn’t finish
                </div>
                <div style={{ fontSize: 12, color: mutedText, marginBottom: 10, lineHeight: 1.4 }}>
                  {produceError ||
                    humanProduceError(null, produceStage)}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => void startConsoleProduce()}
                  style={{
                    height: 36,
                    padding: "0 16px",
                    borderRadius: 999,
                    border: "none",
                    background: `${brass}`,
                    color: "#0B0A0F",
                    fontWeight: 800,
                    fontSize: 13,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  Try again
                </button>
                <button
                  type="button"
                  onClick={dismissProducePanel}
                  style={{
                    height: 36,
                    padding: "0 16px",
                    borderRadius: 999,
                    border: `1px solid ${border}`,
                    background: "transparent",
                    color: mutedText,
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  Close
                </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
        </>
      ) : null}

      {trackPromptBusy && (
        <div className="ap-work-status" role="status" aria-live="polite">
          <div className="ap-work-status-inner">
            <img src={STUDIO_LOGO_URL} alt="" width={32} height={32} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>{apSteps.find((step) => step.active)?.label || apSummary || "AP is working…"}</strong>
              <small>{selectedTrackId && selectedTrackId !== "beat"
                ? tracks.find((track) => track.id === selectedTrackId)?.label || "Track"
                : "Session"}</small>
            </div>
            <span className="ap-work-spinner" aria-hidden="true" />
          </div>
        </div>
      )}

      {/* Prompt: collapsed FAB by default — does not cover track rows */}
      {!promptBarOpen ? (
        <button
          type="button"
          onClick={() => setPromptBarOpen(true)}
          title="Open AP prompt"
          style={{
            position: "absolute",
            right: 14,
            bottom: "max(14px, env(safe-area-inset-bottom))",
            zIndex: 40,
            width: 48,
            height: 48,
            borderRadius: 999,
            border: `1px solid ${brass}66`,
            background: "radial-gradient(circle at 50% 40%, #2a1d0c, #0B0A0F 75%)",
            color: "#0B0A0F",
            fontWeight: 800,
            fontSize: 13,
            cursor: "pointer",
            boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
            fontFamily: "inherit",
            padding: 0,
            display: "grid",
            placeItems: "center",
            overflow: "visible",
          }}
          aria-label="Ask AP"
        >
          <svg width="46" height="46" viewBox="0 0 200 200" aria-hidden="true" style={{ overflow: "visible" }}>
            <rect x="48" y="48" width="104" height="104" rx="36" transform="rotate(45 100 100)" fill="#CD8921" />
            <path d="M66 74 Q78 56 98 50" stroke="#fff" strokeOpacity="0.4" strokeWidth="5" fill="none" strokeLinecap="round" />
            <ellipse cx="82" cy="92" rx="7" ry="8.5" fill="#111" />
            <ellipse cx="118" cy="92" rx="7" ry="8.5" fill="#111" />
            <path d="M79 118 q5.25 -6 10.5 0 t10.5 0 t10.5 0 t10.5 0" stroke="#111" strokeWidth="5.5" fill="none" strokeLinecap="round" />
          </svg>
        </button>
      ) : (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 40,
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: 520,
              margin: "0 12px max(12px, env(safe-area-inset-bottom))",
              pointerEvents: "auto",
              borderRadius: 16,
              padding: "12px 14px 14px",
              background: "rgba(22, 22, 26, 0.96)",
              border: "1px solid rgba(255,255,255,0.1)",
              boxShadow: "0 12px 40px rgba(0,0,0,0.55)",
              backdropFilter: "blur(16px)",
              /* Mobile: many track chips must not push Close off-screen */
              maxHeight: "min(78dvh, 640px)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                marginBottom: 10,
                flexShrink: 0,
                position: "sticky",
                top: 0,
                zIndex: 2,
                background: "rgba(22, 22, 26, 0.98)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setPromptBarOpen(false);
                  setAddMenuOpen(true);
                }}
                title="Add track"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  border: "1px solid rgba(255,255,255,0.12)",
                  background: "rgba(255,255,255,0.06)",
                  color: "#E8E6EF",
                  fontSize: 16,
                  fontWeight: 600,
                  cursor: "pointer",
                  lineHeight: 1,
                  flexShrink: 0,
                }}
              >
                +
              </button>
              <span style={{ flex: 1, fontSize: 12, fontWeight: 700, color: "rgba(255,255,255,0.7)" }}>
                {selectedTrackId && selectedTrackId !== "beat"
                  ? `AP · ${tracks.find((t) => t.id === selectedTrackId)?.label || "Track"}`
                  : "AP · Session"}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (!trackPromptBusy) setPromptBarOpen(false);
                }}
                style={{
                  background: "none",
                  border: "none",
                  color: "rgba(255,255,255,0.45)",
                  fontSize: 18,
                  cursor: trackPromptBusy ? "default" : "pointer",
                  padding: 4,
                }}
                aria-label="Close prompt"
              >
                ×
              </button>
            </div>

            {projectId ? (
              <ApChat
                projectId={projectId}
                tracks={tracks.map((t) => ({
                  id: t.id,
                  label: t.label,
                  kind: t.kind,
                  role: layers.find((l) => l.id === t.id)?.role || null,
                  hasAudio: Boolean(t.url),
                }))}
                sections={sections.map((sec) => ({
                  id: sec.id,
                  label: sec.label,
                  startMs: sec.startMs,
                  endMs: sec.endMs,
                }))}
                selectedTrackId={selectedTrackId}
                onSelectTrack={setSelectedTrackId}
                playbackMs={playheadMs}
                onDawAction={runDawAction}
                onChanged={() => {
                  onLayersChanged?.();
                  onOpenTweak?.();
                }}
              />
            ) : (
              <p style={{ margin: 0, fontSize: 13, color: mutedText }}>
                Open a project to talk to AP.
              </p>
            )}
          </div>
        </div>
      )}

      {addMenuOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10040,
            background: "rgba(0,0,0,0.45)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
          onClick={() => setAddMenuOpen(false)}
        >
          <div
            style={{
              width: "100%",
              maxWidth: 420,
              borderRadius: "16px 16px 0 0",
              background: surface,
              border: `1px solid ${border}`,
              padding: "16px 16px max(20px, env(safe-area-inset-bottom))",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 12 }}>Add track</div>
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", opacity: 0.55, marginBottom: 8 }}>
                GENERATE WITH AI
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {(["drums", "bass", "guitar", "keys", "piano", "strings", "synth"] as const).map((inst) => (
                  <button
                    key={inst}
                    type="button"
                    disabled={aiInstrumentBusy || !projectId}
                    onClick={() => void generateAiInstrument(inst)}
                    style={{
                      border: "1px solid rgba(255,255,255,0.14)",
                      background: aiInstrumentBusy ? "rgba(255,255,255,0.06)" : "rgba(193,122,18,0.12)",
                      color: "#F5E6D3",
                      borderRadius: 999,
                      padding: "8px 12px",
                      fontSize: 12,
                      fontWeight: 700,
                      textTransform: "capitalize",
                      cursor: aiInstrumentBusy ? "wait" : "pointer",
                      opacity: aiInstrumentBusy ? 0.7 : 1,
                    }}
                  >
                    {aiInstrumentBusy ? "Working…" : inst}
                  </button>
                ))}
              </div>
              {aiInstrumentError ? (
                <p style={{ margin: "8px 0 0", fontSize: 12, color: "#ff8f8f" }}>{aiInstrumentError}</p>
              ) : (
                <p style={{ margin: "8px 0 0", fontSize: 11, opacity: 0.5 }}>
                  AP generates a complementary layer from your song direction. One request per tap.
                </p>
              )}
              <button
                type="button"
                disabled={aiAroundBusy || !projectId}
                onClick={() => void buildAroundSelectedVocal()}
                style={{
                  marginTop: 12,
                  width: "100%",
                  border: "1px solid rgba(255,255,255,0.14)",
                  background: "rgba(255,255,255,0.06)",
                  color: "#F5E6D3",
                  borderRadius: 12,
                  padding: "12px 14px",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: aiAroundBusy ? "wait" : "pointer",
                  textAlign: "left",
                }}
              >
                {aiAroundBusy ? "Building production around your vocal…" : "Build production around my vocal"}
              </button>
              {aiAroundError ? (
                <p style={{ margin: "8px 0 0", fontSize: 12, color: "#ff8f8f" }}>{aiAroundError}</p>
              ) : (
                <p style={{ margin: "6px 0 0", fontSize: 11, opacity: 0.5 }}>
                  Uses your recorded vocal as the guide. Becomes the instrumental bed for this session.
                </p>
              )}
              <div style={{ height: 1, background: "rgba(255,255,255,0.08)", margin: "14px 0" }} />
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", opacity: 0.55, marginBottom: 8 }}>
                TRACKS
              </div>
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  setShowAddTrack(true);
                }}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "14px 12px",
                  borderRadius: 12,
                  border: `1px solid ${brass}`,
                  background: "rgba(193,122,18,0.12)",
                  color: text,
                  marginBottom: 8,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  fontWeight: 700,
                }}
              >
                Add empty track
              </button>
            </div>
            {!beatUrl ? (
              <button
                type="button"
                disabled={planBusy}
                onClick={() => {
                  setAddMenuOpen(false);
                  beatFileInputRef.current?.click();
                }}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "14px 12px",
                  borderRadius: 12,
                  border: `1px solid ${border}`,
                  background: "rgba(255,255,255,0.04)",
                  color: text,
                  marginBottom: 8,
                  cursor: planBusy ? "wait" : "pointer",
                  fontFamily: "inherit",
                  fontWeight: 600,
                }}
              >
                Upload beat or instrumental
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAddMenuOpen(false);
                  setShowAddTrack(true);
                }}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "14px 12px",
                  borderRadius: 12,
                  border: `1px solid ${border}`,
                  background: "rgba(255,255,255,0.04)",
                  color: text,
                  marginBottom: 8,
                  cursor: "pointer",
                  fontFamily: "inherit",
                  fontWeight: 600,
                }}
              >
                Upload vocal / audio file — new track
              </button>
            )}
            {beatUrl && layers.filter((l) => l.id !== "beat").length === 0 && (
              <button
                type="button"
                disabled={planBusy}
                onClick={() => {
                  setAddMenuOpen(false);
                  void generatePlanOnly();
                }}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "14px 12px",
                  borderRadius: 12,
                  border: `1px solid ${border}`,
                  background: "rgba(255,255,255,0.04)",
                  color: text,
                  marginBottom: 8,
                  cursor: planBusy ? "wait" : "pointer",
                  fontFamily: "inherit",
                  fontWeight: 600,
                }}
              >
                Generate plan — structure tracks from this beat
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setAddMenuOpen(false);
                void startConsoleRecord();
              }}
              style={{
                width: "100%",
                textAlign: "left",
                padding: "14px 12px",
                borderRadius: 12,
                border: `1px solid ${border}`,
                background: "rgba(255,255,255,0.04)",
                color: text,
                marginBottom: 8,
                cursor: "pointer",
                fontFamily: "inherit",
                fontWeight: 600,
              }}
            >
              Record Vocal — live capture into a new/selected track
            </button>
            <button
              type="button"
              onClick={() => setAddMenuOpen(false)}
              style={{
                width: "100%",
                padding: "12px",
                borderRadius: 12,
                border: "none",
                background: "transparent",
                color: mutedText,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {showAddTrack && (
        <div
          className="ap-add-track-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Add track"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            background: "rgba(0,0,0,0.55)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
          onClick={() => !addBusy && setShowAddTrack(false)}
        >
          <div className="ap-compact-sheet ap-add-track-body"
            style={{
              width: "100%",
              maxWidth: 420,
              borderRadius: "18px 18px 0 0",
              background: surface,
              border: `1px solid ${border}`,
              padding: "14px 14px max(18px, env(safe-area-inset-bottom))",
              maxHeight: "min(88dvh, 640px)",
              overflowY: "auto",
              WebkitOverflowScrolling: "touch",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                width: 36,
                height: 4,
                borderRadius: 999,
                background: "rgba(255,255,255,0.18)",
                margin: "0 auto 12px",
              }}
            />
            <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 4, color: text }}>
              Add track
            </div>
            <p style={{ margin: "0 0 14px", fontSize: 12, color: mutedText, lineHeight: 1.4 }}>
              Add an empty vocal lane or import audio. Nothing is recorded until you press Record.
            </p>

            {/* Suno-style list: recording roles */}
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", opacity: 0.5, marginBottom: 8 }}>
              RECORDING
            </div>
            <div className="ap-track-options" style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
              {(
                [
                  { id: "lead", label: "Lead vocal", hint: "Main vocal line" },
                  { id: "double", label: "Vocal double", hint: "Tighten the lead" },
                  { id: "harmony", label: "Harmony", hint: "Stacked harmony" },
                  { id: "adlib", label: "Ad-lib", hint: "Fills & riffs" },
                  { id: "background", label: "Background vocal", hint: "Pads & group" },
                ] as const
              ).map((row) => (
                <button
                  key={row.id}
                  type="button"
                  disabled={addBusy}
                  onClick={() => {
                    setAddType(row.id);
                    setAddTitle("");
                    void createTrack(null);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    width: "100%",
                    textAlign: "left",
                    padding: "12px 14px",
                    borderRadius: 12,
                    border: `1px solid ${border}`,
                    background: "rgba(255,255,255,0.04)",
                    color: text,
                    cursor: addBusy ? "wait" : "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  <span>
                    <span style={{ display: "block", fontWeight: 700, fontSize: 14 }}>{row.label}</span>
                    <span style={{ display: "block", fontSize: 11, color: mutedText, marginTop: 2 }}>
                      {row.hint}
                    </span>
                  </span>
                  <span style={{ opacity: 0.35, fontSize: 18, lineHeight: 1 }}>›</span>
                </button>
              ))}
            </div>

            {/* Audio only — file upload after choosing audio kind */}
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.07em", opacity: 0.5, marginBottom: 8 }}>
              AUDIO FILE
            </div>
            <div className="ap-track-options" style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
              {(
                [
                  { id: "audio", label: "Audio track", hint: "Upload any take" },
                  { id: "instrumental", label: "Instrumental / beat", hint: "Replace or layer a beat" },
                ] as const
              ).map((row) => {
                const active = addType === row.id;
                return (
                  <button
                    key={row.id}
                    type="button"
                    disabled={addBusy}
                    onClick={() => {
                      setAddType(row.id);
                      setAddTitle("");
                    }}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      width: "100%",
                      textAlign: "left",
                      padding: "12px 14px",
                      borderRadius: 12,
                      border: active ? `1.5px solid ${brass}` : `1px solid ${border}`,
                      background: active ? "rgba(193,122,18,0.12)" : "rgba(255,255,255,0.04)",
                      color: text,
                      cursor: "pointer",
                      fontFamily: "inherit",
                    }}
                  >
                    <span>
                      <span style={{ display: "block", fontWeight: 700, fontSize: 14 }}>{row.label}</span>
                      <span style={{ display: "block", fontSize: 11, color: mutedText, marginTop: 2 }}>
                        {row.hint}
                      </span>
                    </span>
                    <span style={{ opacity: active ? 1 : 0.35, fontSize: 14 }}>{active ? "✓" : "›"}</span>
                  </button>
                );
              })}
            </div>

            {(addType === "audio" || addType === "instrumental") && (
              <div
                style={{
                  marginBottom: 14,
                  padding: 12,
                  borderRadius: 12,
                  border: `1px solid ${border}`,
                  background: "rgba(0,0,0,0.25)",
                }}
              >
                <div style={{ fontSize: 12, fontWeight: 650, marginBottom: 8, color: text }}>
                  Choose a file
                </div>
                <input
                  ref={addFileRef}
                  type="file"
                  accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg"
                  style={{
                    width: "100%",
                    fontSize: 13,
                    color: mutedText,
                    marginBottom: 10,
                  }}
                />
                <button
                  type="button"
                  disabled={addBusy}
                  onClick={() => {
                    const f = addFileRef.current?.files?.[0] || null;
                    if (!f) {
                      setEditMsg("Choose an audio file first");
                      return;
                    }
                    void createTrack(f);
                  }}
                  style={{
                    width: "100%",
                    padding: "12px",
                    borderRadius: 12,
                    border: "none",
                    background: "#C17A12",
                    color: "#0B0A0F",
                    fontWeight: 750,
                    cursor: addBusy ? "wait" : "pointer",
                    fontFamily: "inherit",
                    fontSize: 14,
                  }}
                >
                  {addBusy ? "Adding…" : "Add audio track"}
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={addBusy}
              onClick={() => setShowAddTrack(false)}
              style={{
                width: "100%",
                marginTop: 6,
                padding: "12px",
                borderRadius: 12,
                border: `1px solid ${border}`,
                background: "transparent",
                color: mutedText,
                fontWeight: 650,
                cursor: "pointer",
                fontFamily: "inherit",
                fontSize: 14,
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}


      {paywallOpen && projectId ? (
        <ApPaywall
          open={paywallOpen}
          onClose={() => setPaywallOpen(false)}
          songTitle={titleDraft || projectTitle || undefined}
          projectId={projectId}
          returnPath={`/app/console/${projectId}`}
          colors={{
            text,
            textMuted: mutedText,
            surface: bg,
            border,
            accent: brass,
            bg,
          }}
          onUnlocked={() => {
            setPaywallOpen(false);
            setSongUnlocked(true);
            void downloadMaster("wav");
          }}
        />
      ) : null}

      {/* FX modal — Suno-style plugin sheet */}
      <ConsoleMixer
        open={mixerOpen}
        onClose={() => setMixerOpen(false)}
        isNarrow={isNarrow}
        brass={brass}
        border={border}
        text={text}
        mutedText={mutedText}
        surface={bg}
        masterGainDb={masterGainDb}
        onMasterGain={(db) => {
          const clamped = Math.max(-24, Math.min(6, db));
          masterGainDbRef.current = clamped;
          setMasterGainDb(clamped);
          syncMonitorLevels();
        }}
        channels={tracks.map((tr): MixerChannel => {
          const fx = fxById[tr.id] || DEFAULT_TRACK_FX;
          const modeN = Number(fx.autoTuneMode) || 0;
          return {
            id: tr.id,
            label: String(tr.label || tr.sub || tr.id),
            kind: tr.kind === "beat" ? "beat" : "vocal",
            color: tr.color,
            muted: Boolean(muted[tr.id]),
            soloed: Boolean(soloIds[tr.id]) || soloId === tr.id,
            gainDb: Number(fx.gainDb) || 0,
            pan: Number(fx.pan) || 0,
            autoTuneEnabled: Number(fx.autoTuneEnabled) > 0,
            autoTuneAmount: Number(fx.autoTuneAmount) || 0.45,
            autoTuneMode: modeN >= 2 ? "hard" : modeN === 1 ? "modern" : "natural",
          };
        })}
        onGain={(id, db, commit) => setGain(id, db, Boolean(commit))}
        onPan={(id, pan, commit) => setPan(id, pan, Boolean(commit))}
        onMute={(id) => {
          setMuted((m) => {
            const next = { ...m, [id]: !m[id] };
            mutedRef.current = next;
            queueMicrotask(() => applyGains(undefined, true));
            return next;
          });
        }}
        onSolo={(id) => {
          setSoloIds((prev) => {
            const next = { ...prev };
            if (next[id]) delete next[id];
            else next[id] = true;
            soloIdsRef.current = next;
            const keys = Object.keys(next).filter((k) => next[k]);
            soloIdRef.current = keys.length ? keys[0] : null;
            setSoloId(soloIdRef.current);
            queueMicrotask(() => applyGains(undefined, true));
            return next;
          });
        }}
        onOpenFx={(id) => {
          setMixerOpen(false);
          setFxOpenId(id);
        }}
        onApplyMixProposal={applyMixProposal}
        onUndoMix={undoLastMix}
        canUndoMix={mixUndoStack.length > 0}
        onAutoTuneChange={patchAutoTune}
      />

      {fxOpenId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Track effects"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10050,
            background: "rgba(0,0,0,0.55)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
          }}
          onClick={() => setFxOpenId(null)}
        >
          <div className="ap-compact-sheet"
            style={{
              width: "100%",
              maxWidth: 480,
              maxHeight: "72dvh",
              overflowY: "auto",
              borderRadius: "18px 18px 0 0",
              background: surface,
              border: `1px solid ${border}`,
              borderBottom: "none",
              padding: "16px 16px max(16px, env(safe-area-inset-bottom))",
              boxShadow: "0 -8px 40px rgba(0,0,0,0.45)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 12,
              }}
            >
              <div>
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: "0.08em",
                    color: brass,
                  }}
                >
                  TRACK FX
                </div>
                <div style={{ fontWeight: 700, fontSize: 16, color: text }}>
                  {tracks.find((x) => x.id === fxOpenId)?.label || "Track"}
                </div>
              </div>
              <button
                type="button"
                aria-label="Close effects"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setFxOpenId(null);
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setFxOpenId(null);
                }}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  border: `1px solid ${border}`,
                  background: bg,
                  color: text,
                  cursor: "pointer",
                  fontSize: 22,
                  touchAction: "manipulation",
                  flexShrink: 0,
                }}
              >
                ×
              </button>
            </div>
            <TrackFxPanel
              fx={fxById[fxOpenId] || DEFAULT_TRACK_FX}
              trackId={fxOpenId}
              color={text}
              muted={mutedText}
              border={border}
              brass={brass}
              surface={bg}
              playheadMs={playheadMs}
              totalMs={totalMs || durationMs || 60000}
              automationDoc={automationDoc}
              bpm={tempoBpm ?? null}
              onAutomationChange={(doc) => void persistAutomation(doc)}
              onChange={(fx) => {
                fxByIdRef.current = { ...fxByIdRef.current, [fxOpenId]: fx };
                setFxById((prev) => ({ ...prev, [fxOpenId]: fx }));
                const kind = tracks.find((x) => x.id === fxOpenId)?.kind || "vocal";
                const on = isAudible(fxOpenId, kind);
                const graph = fxGraphRef.current.get(fxOpenId);
                if (graph) {
                  try {
                    graph.apply(
                      trackFxToLiveParams(fx as unknown as Record<string, number>),
                      on
                    );
                  } catch {
                    /* */
                  }
                }
                // HTMLAudio monitor path — shared DAW headroom via syncMonitorLevels
                try {
                  syncMonitorLevels({ trackId: fxOpenId });
                } catch {
                  /* */
                }
              }}
              onCommit={(fx) => {
                void persistFx(fxOpenId, fx);
                // Buffer-based preview FX — re-cue so gate/denoise/cleanup is audible
                if (
                  playingRef.current &&
                  ((Number(fx.gate) || 0) > 0.02 ||
                    (Number(fx.noiseReduce) || 0) > 0.02 ||
                    (Number(fx.deEss) || 0) > 0.04 ||
                    (Number(fx.phraseCleanup) || 0) > 0.02)
                ) {
                  const tMs = playheadMsRef.current;
                  void startPlayback(tMs);
                }
              }}
              rack={fxRackById[fxOpenId] || []}
              onRackChange={(rack) =>
                setFxRackById((prev) => ({ ...prev, [fxOpenId]: rack }))
              }
            />
          </div>
        </div>
      )}


      
      {aiGuideEnabled && lyricVisible && lyricTimeline.length && (!isNarrow || isConsoleRecording || countInBeat != null) ? (() => {
        const shown = activeLyric || nextLyric;
        if (!shown) return null;
        const layer = layers.find((l) => l.id === shown.trackId);
        return (
          <aside
            aria-label="Song lyrics"
            aria-live="polite"
            style={{
              position: "fixed", right: isNarrow ? 8 : 18, left: isNarrow ? 8 : "auto",
              bottom: "calc(164px + env(safe-area-inset-bottom))", zIndex: 180,
              width: isNarrow ? "auto" : 320, padding: "14px 16px", borderRadius: 18,
              background: "rgba(14,15,22,0.94)", border: `1px solid ${border}`,
              backdropFilter: "blur(18px)", boxShadow: "0 12px 32px rgba(0,0,0,0.42)",
              pointerEvents: "auto",
            }}
          >
            <button type="button" aria-label="Dismiss recording guide" onClick={() => setLyricVisible(false)} style={{ ...iconBtn(border, surface, text), float: "right", marginLeft: 8 }}>×</button>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, color: brass, fontSize: 10, fontWeight: 800, letterSpacing: "0.1em" }}>
              <span>{activeLyric ? "NOW SING" : "NEXT LINE"}</span>
              <span style={{ color: mutedText, letterSpacing: 0, textTransform: "none" }}>{layer?.sectionLabel || layer?.label || "Vocal"}</span>
            </div>
            <p style={{ margin: "9px 0 0", color: text, fontFamily: "Georgia, serif", fontSize: isConsoleRecording ? 21 : 18, lineHeight: 1.4 }}>
              {shown.text}
            </p>
          </aside>
        );
      })() : null}

      {/* Quick edit bar — minimal icon toolbar for the selected vocal clip (opens on double tap) */}
      {(() => {
        const sel = tracks.find((x) => x.id === selectedTrackId);
        if (!clipToolsOpen || !sel || sel.kind !== "vocal" || sel.id === "beat" || trackMenu) return null;
        const locked = isTrackLocked(sel.id);
        const tool = (
          label: string,
          icon: ClipIconName,
          shortcut: string,
          fn: () => void,
          opts?: { danger?: boolean; disabled?: boolean; active?: boolean },
        ) => {
          const disabled = !!opts?.disabled;
          return (
            <button
              key={label}
              type="button"
              className="ap-clip-tool"
              title={shortcut ? `${label} (${shortcut})` : label}
              aria-label={label}
              aria-pressed={opts?.active || undefined}
              disabled={disabled}
              onClick={(e) => { e.stopPropagation(); if (!disabled) fn(); }}
              style={{
                display: "inline-flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                gap: 4, minWidth: 54, height: 50, padding: "6px 8px", flexShrink: 0,
                borderRadius: 12, border: "none",
                background: opts?.active ? "rgba(255,255,255,0.08)" : "transparent",
                color: opts?.danger ? "#F87171" : opts?.active ? brass : "#E7E8EE",
                fontFamily: "inherit", fontSize: 10.5, fontWeight: 600, letterSpacing: 0.1, lineHeight: 1,
                whiteSpace: "nowrap", opacity: disabled ? 0.35 : 1, cursor: disabled ? "default" : "pointer",
              }}
            >
              <ClipIcon name={icon} />
              <span>{label}</span>
            </button>
          );
        };
        const divider = (key: string) => <span key={key} className="ap-clip-tools-divider" aria-hidden />;
        const editTools = [
          tool("Split", "split", "S", () => void splitSelectedAtPlayhead(sel.id), { disabled: takeEditBusy || locked }),
          sel.url ? tool("Takes", "takes", "R", () => void openTakePicker(sel.id), { disabled: takeEditBusy || locked }) : null,
          tool("Duplicate", "duplicate", "D", () => void duplicateLayer(sel.id, { clipId: selectedClipId }), { disabled: locked }),
          tool("Copy", "copy", "⌘C", () => void copySelectedClip(sel.id), { disabled: locked }),
          tool("Paste", "paste", "⌘V", () => void pasteClipAtPlayhead(sel.id), { disabled: !clipClipboard || locked }),
          tool("Snap", "snap", "Q", () => void quantizeSelectedToBeat(1, sel.id), { disabled: takeEditBusy || tempoBpm == null || locked }),
          divider("d1"),
          tool("AI", "ai", "", () => setClipToolsAi(true)),
          divider("d2"),
          tool("Delete", "delete", "Del", () => void deleteSelectedClipOrRecording(), { danger: true }),
        ];
        const aiTools = [
          tool("Back", "back", "", () => setClipToolsAi(false)),
          divider("d3"),
          tool("Tune", "tune", "AI", () => {
            patchAutoTune(sel.id, { autoTuneEnabled: 1, autoTuneAmount: 0.65, autoTuneMode: 0 });
            setEditMsg("Natural tuning on — included in your next finished song");
          }, { disabled: takeEditBusy }),
          tool("Tighten", "tighten", "AI", () => void correctSelectedToBeat(), { disabled: takeEditBusy || tempoBpm == null }),
          tool("Denoise", "denoise", "AI", () => void quickCleanNoise(sel.id), { disabled: takeEditBusy }),
          tool("Best take", "best", "AI", () => void openTakePicker(sel.id, true), { disabled: takeEditBusy }),
        ];
        return (
          <div
            ref={clipToolsRef}
            className="ap-clip-tools"
            role="toolbar"
            aria-label="Edit selected clip"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed", left: "50%", transform: "translateX(-50%)",
              bottom: "calc(90px + env(safe-area-inset-bottom))", zIndex: 205,
              display: "flex", alignItems: "center", gap: 2, padding: 4, maxWidth: "calc(100vw - 16px)",
              background: "rgba(17,18,25,0.96)", backdropFilter: "blur(20px) saturate(160%)",
              border: "1px solid rgba(255,255,255,0.08)", boxShadow: "0 10px 28px rgba(0,0,0,0.45)",
            }}
          >
            <button
              className="ap-clip-tools-close ap-clip-tool"
              type="button"
              aria-label="Close clip tools"
              title="Close (Esc)"
              onClick={() => setClipToolsOpen(false)}
              style={{
                display: "inline-flex", alignItems: "center", justifyContent: "center",
                width: 40, height: 50, flexShrink: 0, borderRadius: 12, border: "none",
                background: "transparent", color: "#9A9CA8", cursor: "pointer",
              }}
            >
              <ClipIcon name="close" />
            </button>
            {divider("d0")}
            <div className="ap-clip-tools-actions">
              {clipToolsAi ? aiTools : editTools}
            </div>
          </div>
        );
      })()}
      {trackMenu && (() => {
        const tr = tracks.find((x) => x.id === trackMenu.trackId);
        if (!tr) return null;
        const close = () => setTrackMenu(null);
        const isVocal = tr.kind === "vocal";
        const canDelete = isVocal && tr.id !== "beat";
        const panVal = fxById[tr.id]?.pan ?? 0;
        const panLabel =
          Math.abs(panVal) < 0.02 ? "Center" : `${panVal < 0 ? "L" : "R"} ${Math.round(Math.abs(panVal) * 100)}`;
        const accent = tr.color || brass;
        const ICONS: Record<string, string> = {
          edit: "M4 20h4L19 9l-4-4L4 16v4z",
          split: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12",
          snap: "M4 4h16v16H4zM4 12h16M12 4v16",
          dup: "M8 8h12v12H8zM4 16V4h12",
          copy: "M9 9h11v11H9zM5 15H4V4h11v1",
          paste: "M9 4h6v3H9zM7 5H5v15h14V5h-2M9 13h6M12 10v6",
          fx: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
          stack: "M12 3 2 8l10 5 10-5-10-5zM2 13l10 5 10-5",
          rename: "M5 7V5h14v2M12 5v14M9 19h6",
          takes: "M4 6h16M4 12h16M4 18h10",
          trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
          cut: "M5 5l14 14M19 5 5 19",
          close: "M6 6l12 12M18 6 6 18",
        };
        const Icon = ({ d, size = 18 }: { d: string; size?: number }) => (
          <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={d} />
          </svg>
        );
        const tile = (
          label: string,
          icon: string,
          onClick: () => void,
          opts?: { disabled?: boolean }
        ) => (
          <button
            key={label}
            type="button"
            role="menuitem"
            disabled={opts?.disabled}
            onClick={() => {
              if (opts?.disabled) return;
              onClick();
              close();
            }}
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              minHeight: 68,
              padding: "10px 4px",
              borderRadius: 14,
              border: "1px solid rgba(255,255,255,0.06)",
              background: "rgba(255,255,255,0.04)",
              color: opts?.disabled ? "rgba(244,241,236,0.3)" : text,
              fontSize: 11.5,
              fontWeight: 600,
              fontFamily: "inherit",
              cursor: opts?.disabled ? "not-allowed" : "pointer",
              lineHeight: 1.15,
              textAlign: "center",
            }}
          >
            <span style={{ color: opts?.disabled ? "inherit" : brass, display: "flex" }}>
              <Icon d={ICONS[icon]} />
            </span>
            {label}
          </button>
        );
        const sectionLabel = (t: string, right?: React.ReactNode) => (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", margin: "0 0 10px" }}>
            <span style={{ fontSize: 11, fontWeight: 650, color: mutedText, letterSpacing: "0.02em" }}>{t}</span>
            {right}
          </div>
        );
        const sizeBtn = (label: string, onClick: () => void, active?: boolean) => (
          <button
            type="button"
            onClick={() => {
              onClick();
              close();
            }}
            style={{
              flex: 1,
              padding: "9px 6px",
              borderRadius: 10,
              border: "none",
              background: active ? "rgba(255,255,255,0.1)" : "transparent",
              color: active ? text : mutedText,
              fontSize: 12,
              fontWeight: 600,
              fontFamily: "inherit",
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        );
        const dangerBtn = (label: string, onClick: () => void) => (
          <button
            type="button"
            onClick={() => {
              onClick();
              close();
            }}
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: "11px 8px",
              borderRadius: 12,
              border: "1px solid rgba(248,113,113,0.22)",
              background: "rgba(248,113,113,0.08)",
              color: "#F87171",
              fontSize: 12.5,
              fontWeight: 650,
              fontFamily: "inherit",
              cursor: "pointer",
            }}
          >
            <Icon d={ICONS.trash} size={15} />
            {label}
          </button>
        );
        const growTrack = () => {
          setExpandedId(tr.id);
          setTrackHeightPx((prev) => ({
            ...prev,
            [tr.id]: Math.min(
              560,
              (prev[tr.id] || trackRowHeight({
                expanded: true,
                stackOpen: false,
                colorOpen: false,
                takeEditing: false,
                isNarrow,
              })) + 48
            ),
          }));
        };
        const shrinkTrack = () => {
          setTrackHeightPx((prev) => {
            const base =
              prev[tr.id] ||
              trackRowHeight({
                expanded: expandedId === tr.id,
                stackOpen: false,
                colorOpen: false,
                takeEditing: false,
                isNarrow,
              });
            const next = Math.max(64, base - 48);
            return { ...prev, [tr.id]: next };
          });
        };
        const toggleExpand = () => {
          // Clear forced height so the default size applies either way
          setTrackHeightPx((prev) => {
            const n = { ...prev };
            delete n[tr.id];
            return n;
          });
          setExpandedId(expandedId === tr.id ? null : tr.id);
        };
        const section: React.CSSProperties = { padding: "14px 16px 0" };
        return (
          <>
            <div
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 210,
                background: isNarrow ? "rgba(0,0,0,0.45)" : "transparent",
                backdropFilter: isNarrow ? "blur(3px)" : undefined,
                WebkitBackdropFilter: isNarrow ? "blur(3px)" : undefined,
              }}
              onClick={close}
              onContextMenu={(e) => {
                e.preventDefault();
                close();
              }}
            />
            <div
              role="menu"
              aria-label={`${tr.sub || tr.label || "Track"} options`}
              style={{
                ...(isNarrow
                  ? {
                      position: "fixed",
                      left: 8,
                      right: 8,
                      bottom: "max(8px, env(safe-area-inset-bottom))",
                      maxHeight: "min(80dvh, 620px)",
                      borderRadius: 24,
                    }
                  : {
                      position: "fixed",
                      left: Math.min(trackMenu.x, (typeof window !== "undefined" ? window.innerWidth : 1200) - 320),
                      top: trackMenu.y,
                      width: 304,
                      maxHeight: "min(76vh, 560px)",
                      borderRadius: 18,
                    }),
                zIndex: 211,
                overflowY: "auto",
                WebkitOverflowScrolling: "touch",
                overscrollBehavior: "contain",
                touchAction: "pan-y",
                border: "1px solid rgba(255,255,255,0.08)",
                background: "linear-gradient(180deg, rgba(28,26,24,0.97), rgba(16,15,14,0.98))",
                backdropFilter: "blur(24px) saturate(160%)",
                WebkitBackdropFilter: "blur(24px) saturate(160%)",
                boxShadow: "0 24px 64px rgba(0,0,0,0.6), inset 0 1px 0 rgba(255,255,255,0.06)",
                paddingBottom: 16,
              }}
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {isNarrow ? (
                <div style={{ width: 36, height: 4, borderRadius: 999, background: "rgba(255,255,255,0.18)", margin: "8px auto 0" }} />
              ) : null}
              <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px 4px" }}>
                <span
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 11,
                    flexShrink: 0,
                    background: `${accent}26`,
                    border: `1px solid ${accent}55`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <span style={{ width: 10, height: 10, borderRadius: 999, background: accent, boxShadow: `0 0 10px ${accent}` }} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {(tr.sub || tr.label || "Track").toString()}
                  </div>
                  <div style={{ fontSize: 11.5, color: mutedText, marginTop: 1 }}>
                    {isVocal ? "Vocal track" : "Beat"}
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={close}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 999,
                    border: "none",
                    background: "rgba(255,255,255,0.07)",
                    color: mutedText,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  <Icon d={ICONS.close} size={15} />
                </button>
              </div>

              <div style={{ ...section, display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
                {isVocal && tr.url ? tile("Edit take", "edit", () => void beginTakeEdit(tr.id, tr.url)) : null}
                {isVocal
                  ? tile("Takes", "takes", () => void openTakePicker(tr.id), {
                      disabled: takeEditBusy || isTrackLocked(tr.id),
                    })
                  : null}
                {isVocal
                  ? tile("Split", "split", () => {
                      setSelectedTrackId(tr.id);
                      void splitSelectedAtPlayhead(tr.id);
                    }, { disabled: takeEditBusy || isTrackLocked(tr.id) })
                  : null}
                {isVocal
                  ? tile("Snap to beat", "snap", () => {
                      setSelectedTrackId(tr.id);
                      void quantizeSelectedToBeat(1, tr.id);
                    }, { disabled: takeEditBusy || tempoBpm == null || isTrackLocked(tr.id) })
                  : null}
                {isVocal ? tile("Duplicate", "dup", () => void duplicateLayer(tr.id), { disabled: isTrackLocked(tr.id) }) : null}
                {isVocal
                  ? tile("Copy clip", "copy", () => {
                      setSelectedTrackId(tr.id);
                      copySelectedClip(tr.id);
                    }, { disabled: isTrackLocked(tr.id) })
                  : null}
                {isVocal
                  ? tile("Paste", "paste", () => {
                      setSelectedTrackId(tr.id);
                      void pasteClipAtPlayhead(tr.id);
                    }, { disabled: !clipClipboard || isTrackLocked(tr.id) })
                  : null}
                {tile("Track FX", "fx", () => {
                  setSelectedTrackId(tr.id);
                  setFxOpenId(tr.id);
                })}
                {isVocal
                  ? tile("Stack / Choir", "stack", () => {
                      setExpandedId(tr.id);
                      setStackMenuId(tr.id);
                    })
                  : null}
                {isVocal ? tile("Rename", "rename", () => beginRenameTrack(tr)) : null}
              </div>

              <div style={section}>
                {sectionLabel("Track height")}
                <div style={{ display: "flex", gap: 4, padding: 4, borderRadius: 13, background: "rgba(255,255,255,0.05)" }}>
                  {sizeBtn("Shorter", shrinkTrack)}
                  {sizeBtn(expandedId === tr.id ? "Collapse" : "Expand", toggleExpand, expandedId === tr.id)}
                  {sizeBtn("Taller", growTrack)}
                </div>
              </div>

              {isVocal ? (
                <div style={section}>
                  {sectionLabel("Color")}
                  <div style={{ display: "flex", gap: 10, overflowX: "auto", padding: "3px 2px 4px", scrollbarWidth: "none" }}>
                    {TRACK_COLOR_PRESETS.map((c) => {
                      const on = tr.color === c;
                      return (
                        <button
                          key={c}
                          type="button"
                          aria-label={`Set color ${c}`}
                          aria-pressed={on}
                          onClick={() => {
                            void persistColor(tr.id, c);
                            close();
                          }}
                          style={{
                            width: 28,
                            height: 28,
                            flexShrink: 0,
                            borderRadius: 999,
                            border: "none",
                            background: c,
                            cursor: "pointer",
                            padding: 0,
                            boxShadow: on ? `0 0 0 2px rgba(16,15,14,1), 0 0 0 4px ${c}` : "inset 0 0 0 1px rgba(0,0,0,0.15)",
                          }}
                        />
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div style={section}>
                {sectionLabel(
                  "Pan",
                  <button
                    type="button"
                    onClick={() => setPan(tr.id, 0, true)}
                    title="Reset to center"
                    style={{ border: "none", background: "transparent", color: Math.abs(panVal) < 0.02 ? mutedText : brass, fontSize: 11.5, fontWeight: 650, fontFamily: "inherit", cursor: "pointer", padding: 0 }}
                  >
                    {panLabel}
                  </button>
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: faint, width: 10 }}>L</span>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.01}
                    value={panVal}
                    aria-label="Pan"
                    onChange={(e) => setPan(tr.id, parseFloat(e.target.value), false)}
                    onPointerUp={(e) =>
                      setPan(tr.id, parseFloat((e.target as HTMLInputElement).value), true)
                    }
                    style={{ flex: 1, height: 20, accentColor: brass }}
                  />
                  <span style={{ fontSize: 11, fontWeight: 700, color: faint, width: 10, textAlign: "right" }}>R</span>
                </div>
              </div>

              {canDelete ? (
                <div style={{ ...section, display: "flex", gap: 8, paddingTop: 18 }}>
                  {dangerBtn("Delete clip", () => {
                    setSelectedTrackId(tr.id);
                    void deleteSelectedClipOrRecording(tr.id);
                  })}
                  {dangerBtn("Remove track", () => void deleteLayer(tr.id))}
                </div>
              ) : null}
            </div>
          </>
        );
      })()}

      {ctxMenu && (() => {
        const tr = tracks.find((x) => x.id === ctxMenu.trackId);
        const isBeat = ctxMenu.trackId === "beat" || tr?.kind === "beat";
        const isMuted = Boolean(muted[ctxMenu.trackId]);
        const isSolo = Boolean(soloIds[ctxMenu.trackId]) || soloId === ctxMenu.trackId;
        const item = (
          label: string,
          onClick: () => void,
          opts?: { danger?: boolean; disabled?: boolean; shortcut?: string }
        ) => (
          <button
            key={label}
            type="button"
            disabled={opts?.disabled}
            onClick={() => {
              if (opts?.disabled) return;
              onClick();
              closeCtxMenu();
            }}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              width: "100%",
              padding: "10px 14px",
              border: "none",
              background: "transparent",
              color: opts?.disabled
                ? faint
                : opts?.danger
                  ? "#F87171"
                  : text,
              fontSize: 13,
              fontWeight: 600,
              cursor: opts?.disabled ? "default" : "pointer",
              fontFamily: "inherit",
              textAlign: "left",
              opacity: opts?.disabled ? 0.45 : 1,
            }}
            onMouseEnter={(e) => {
              if (!opts?.disabled)
                (e.currentTarget as HTMLElement).style.background = "rgba(255,255,255,0.06)";
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLElement).style.background = "transparent";
            }}
          >
            <span>{label}</span>
            {opts?.shortcut ? (
              <span style={{ color: faint, fontSize: 11, fontWeight: 500 }}>{opts.shortcut}</span>
            ) : null}
          </button>
        );
        return (
          <>
            <div
              style={{ position: "fixed", inset: 0, zIndex: 200 }}
              onClick={closeCtxMenu}
              onContextMenu={(e) => {
                e.preventDefault();
                closeCtxMenu();
              }}
            />
            <div
              role="menu"
              style={{
                position: "fixed",
                left: ctxMenu.x,
                top: ctxMenu.y,
                zIndex: 201,
                minWidth: 210,
                maxWidth: 260,
                borderRadius: 12,
                border: `1px solid ${border}`,
                background: "rgba(22,20,18,0.98)",
                boxShadow: "0 16px 48px rgba(0,0,0,0.55)",
                padding: "6px 0",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  padding: "8px 14px 6px",
                  fontSize: 11,
                  fontWeight: 700,
                  color: mutedText,
                  letterSpacing: "0.04em",
                  textTransform: "uppercase",
                }}
              >
                {(tr?.sub || tr?.label || "Track").toString().slice(0, 28)}
              </div>
              {!isBeat &&
                item("Split at playhead", () => {
                  setSelectedTrackId(ctxMenu.trackId);
                  void splitSelectedAtPlayhead(ctxMenu.trackId);
                }, { shortcut: "⌘E", disabled: isTrackLocked(ctxMenu.trackId) })}
              {!isBeat &&
                item("Edit take…", () => {
                  void beginTakeEdit(ctxMenu.trackId, tr?.url);
                })}
              {!isBeat &&
                item("Track FX", () => {
                  setFxOpenId(ctxMenu.trackId);
                })}
              {!isBeat &&
                item("Clip color", () => {
                  setColorPickerId(ctxMenu.trackId);
                  setExpandedId(ctxMenu.trackId);
                  setSidebarCollapsed(false);
                })}
              <div style={{ height: 1, background: border, margin: "4px 0" }} />
              {item(
                isMuted ? "Unmute" : "Mute",
                () =>
                  setMuted((prev) => ({
                    ...prev,
                    [ctxMenu.trackId]: !prev[ctxMenu.trackId],
                  })),
                { shortcut: "M" }
              )}
              {item(
                isSolo ? "Unsolo" : "Solo",
                () => {
                  setSoloIds((prev) => {
                    const next = { ...prev };
                    if (next[ctxMenu.trackId]) delete next[ctxMenu.trackId];
                    else next[ctxMenu.trackId] = true;
                    soloIdsRef.current = next;
                    const keys = Object.keys(next).filter((k) => next[k]);
                    soloIdRef.current = keys[0] || null;
                    setSoloId(soloIdRef.current);
                    queueMicrotask(() => applyGains(undefined, true));
                    return next;
                  });
                },
                { shortcut: "S" }
              )}
              {!isBeat &&
                item("Arm for record", () => {
                  setArmedTrackId(ctxMenu.trackId);
                  setSelectedTrackId(ctxMenu.trackId);
                })}
              {tr?.url
                ? item("Download audio", () => {
                    const a = document.createElement("a");
                    a.href = tr.url!;
                    a.download = `${(tr.sub || tr.label || "take").toString()}.wav`;
                    a.target = "_blank";
                    a.rel = "noopener";
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                  })
                : null}
              {!isBeat ? (
                <div style={{ height: 1, background: border, margin: "4px 0" }} />
              ) : null}
              {!isBeat &&
                item(
                  "Delete clip / recording",
                  () => {
                    setSelectedTrackId(ctxMenu.trackId);
                    if (ctxMenu.clipId) setSelectedClipId(ctxMenu.clipId);
                    void deleteSelectedClipOrRecording(ctxMenu.trackId, ctxMenu.clipId ?? null);
                  },
                  { danger: true, shortcut: "⌫" }
                )}
              {!isBeat &&
                item(
                  "Remove track from plan",
                  () => {
                    void deleteLayer(ctxMenu.trackId);
                  },
                  { danger: true }
                )}
            </div>
          </>
        );
      })()}

      {projectId ? (
        <ApSessionsPanel
          projectId={projectId}
          open={sessionsOpen}
          onClose={() => setSessionsOpen(false)}
          transportPlaying={playing}
          transportPositionMs={playheadMs}
        />
      ) : null}
    </div>
  );
}

function TrackFxPanel({
  fx,
  trackId,
  color,
  muted,
  border,
  brass,
  surface,
  playheadMs,
  totalMs,
  automationDoc,
  onAutomationChange,
  onChange,
  onCommit,
  rack,
  onRackChange,
  bpm,
}: {
  fx: TrackFx;
  trackId: string;
  color: string;
  muted: string;
  border: string;
  brass: string;
  surface: string;
  playheadMs: number;
  totalMs: number;
  automationDoc: FxAutomationDoc;
  onAutomationChange: (doc: FxAutomationDoc) => void;
  onChange: (fx: TrackFx) => void;
  onCommit: (fx: TrackFx) => void;
  rack: string[];
  onRackChange: (rack: string[]) => void;
  bpm?: number | null;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [modalId, setModalId] = useState<string | null>(null);
  const [fxEditMode, setFxEditMode] = useState<"presets" | "custom">("custom");
  void playheadMs;
  void totalMs;
  void automationDoc;
  void onAutomationChange;
  void color;

  const effectiveRack = rack.length > 0 ? rack : rackFromFx(fx);
  React.useEffect(() => {
    if (rack.length === 0 && effectiveRack.length > 0) onRackChange(effectiveRack);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fx]);

  type PluginDef = {
    id: string;
    label: string;
    group: "dynamics" | "tone" | "space" | "creative";
    accent: string;
    keys: (keyof TrackFx)[];
    blurb: string;
  };

  const PLUGINS: PluginDef[] = [
    { id: "compress", label: "Compressor", group: "dynamics", accent: "#F59E0B", keys: ["compress"], blurb: "Level out dynamics" },
    { id: "gate", label: "Gate", group: "dynamics", accent: "#A78BFA", keys: ["gate"], blurb: "Cut noise between phrases" },
    { id: "deess", label: "De-esser", group: "dynamics", accent: "#C4B5FD", keys: ["deEss"], blurb: "Tame harsh sibilance" },
    { id: "denoise", label: "Denoise", group: "dynamics", accent: "#67E8F9", keys: ["noiseReduce"], blurb: "Reduce room noise" },
    { id: "cleanup", label: "Phrase cleanup", group: "dynamics", accent: "#FBBF24", keys: ["phraseCleanup"], blurb: "Tighten gaps between phrases" },
    { id: "limiter", label: "Limiter", group: "dynamics", accent: "#F87171", keys: ["limiter"], blurb: "Catch peaks softly" },
    { id: "eq", label: "EQ", group: "tone", accent: "#818CF8", keys: ["eqLowDb", "eqMidDb", "eqHighDb", "air"], blurb: "Shape the tone" },
    { id: "hpf", label: "High-pass", group: "tone", accent: "#38BDF8", keys: ["highPassHz"], blurb: "Remove low rumble" },
    { id: "lpf", label: "Low-pass", group: "tone", accent: "#22D3EE", keys: ["lowPassHz"], blurb: "Soften highs" },
    { id: "air", label: "Air", group: "tone", accent: "#7DD3FC", keys: ["air"], blurb: "Open top end" },
    { id: "telephone", label: "Telephone", group: "tone", accent: "#C084FC", keys: ["telephone"], blurb: "Band-limit phone character" },
    { id: "reverb", label: "Reverb", group: "space", accent: "#34D399", keys: ["reverb"], blurb: "Room & depth" },
    { id: "plate", label: "Plate", group: "space", accent: "#6EE7B7", keys: ["plateReverb"], blurb: "Dense plate space" },
    { id: "delay", label: "Delay", group: "space", accent: "#FBBF24", keys: ["delay"], blurb: "Echo repeats" },
    { id: "slap", label: "Slap", group: "space", accent: "#FCD34D", keys: ["slapDelay"], blurb: "Short slapback" },
    { id: "autotune", label: "Auto-Tune", group: "creative", accent: "#FBBF24", keys: ["autoTuneEnabled", "autoTuneAmount", "autoTuneMode", "autoTuneKey", "autoTuneScale"], blurb: "Pitch correction — key from AP or manual" },
    { id: "chorus", label: "Chorus", group: "creative", accent: "#E879F9", keys: ["chorus"], blurb: "Width & movement" },
    { id: "doubler", label: "Doubler", group: "creative", accent: "#F472B6", keys: ["doubler"], blurb: "Stacked presence" },
    { id: "sat", label: "Distortion", group: "creative", accent: "#A78BFA", keys: ["saturation", "satMode", "satTilt", "satBias", "satMix", "satCutoff", "satOut"], blurb: "Shape harmonics & grit" },
    { id: "width", label: "Width", group: "creative", accent: "#FB7185", keys: ["width"], blurb: "Stereo image" },
    {
      id: "voice",
      label: "Voice changer",
      group: "creative",
      accent: "#F472B6",
      keys: ["voiceChanger", "voicePitchSemis", "voiceCharacter"],
      blurb: "Pitch & character (Produce)",
    },
    {
      id: "rotor",
      label: "Rotor Glow",
      group: "creative",
      accent: "#4ADE80",
      keys: ["rotorMix", "rotorSpeed", "rotorDepth", "rotorWarmth", "rotorFast"],
      blurb: "Rotary movement & warmth",
    },
    {
      id: "spring",
      label: "Spring Shimmer",
      group: "creative",
      accent: "#FF8A3D",
      keys: ["springMix", "springDelay", "springTension", "springDamp", "springMod"],
      blurb: "Spring-style space",
    },
  ];

  function defaultsForPlugin(id: string): Partial<TrackFx> {
    switch (id) {
      case "compress": return { compress: 0.35 };
      case "gate": return { gate: 0.25 };
      case "deess": return { deEss: 0.3 };
      case "denoise": return { noiseReduce: 0.25 };
      case "cleanup": return { phraseCleanup: 0.35 };
      case "limiter": return { limiter: 0.2 };
      case "sat": return { saturation: 0.28, satMode: 0, satTilt: 0, satBias: 0, satMix: 0.8, satCutoff: 0.55, satOut: 0.7 };
      case "eq": return { eqLowDb: 0, eqMidDb: 0.5, eqHighDb: 1, air: 0.15 };
      case "hpf": return { highPassHz: 80 };
      case "lpf": return { lowPassHz: 14000 };
      case "air": return { air: 0.25 };
      case "telephone": return { telephone: 0.35 };
      case "reverb": return { reverb: 0.22 };
      case "plate": return { plateReverb: 0.2 };
      case "delay": return { delay: 0.2 };
      case "slap": return { slapDelay: 0.22 };
      case "chorus": return { chorus: 0.25 };
      case "doubler": return { doubler: 0.28 };
      case "width": return { width: 0.35 };
      case "autotune": return { autoTuneEnabled: 1, autoTuneAmount: 0.45, autoTuneMode: 0, autoTuneKey: -1, autoTuneScale: 1 };
      case "voice":
        return { voiceChanger: 0.4, voicePitchSemis: 0, voiceCharacter: 1 };
      case "rotor":
        return {
          rotorMix: 0.32,
          rotorSpeed: 0.4,
          rotorDepth: 0.45,
          rotorWarmth: 0.4,
          rotorFast: 0,
        };
      case "spring":
        return {
          springMix: 0.32,
          springDelay: 0.25,
          springTension: 0.4,
          springDamp: 0.35,
          springMod: 0.25,
        };
      default: return {};
    }
  }

  function setKey(key: keyof TrackFx, val: number, commit = false) {
    const next = { ...fx, [key]: val } as TrackFx;
    onChange(next);
    if (commit) onCommit(next);
  }

  function addPlugin(id: string) {
    const base = rack.length > 0 ? rack : rackFromFx(fx);
    const nextRack = base.includes(id) ? base : [...base, id];
    onRackChange(nextRack);
    const seeded = { ...fx, ...defaultsForPlugin(id) };
    onChange(seeded);
    onCommit(seeded);
    setAddOpen(false);
    setModalId(id);
    setFxEditMode((EFFECT_PLUGIN_PRESETS[id] || []).length > 0 ? "presets" : "custom");
  }

  /** One-tap vocal effects shown as toggles above the rack. */
  const QUICK_FX = ["compress", "deess", "air", "reverb", "delay", "doubler", "autotune"];

  /** Toggle on without opening the editor modal (the rack still opens it on tap). */
  function addQuick(id: string) {
    const base = rack.length > 0 ? rack : rackFromFx(fx);
    const nextRack = base.includes(id) ? base : [...base, id];
    onRackChange(nextRack);
    const seeded = { ...fx, ...defaultsForPlugin(id) } as TrackFx;
    onChange(seeded);
    onCommit(seeded);
  }

  /** Starting points tuned for real recorded vocals. Each replaces only the effects it lists. */
  const AP_CHAINS: { id: string; label: string; blurb: string; fx: Partial<TrackFx>; rack: string[] }[] = [
    {
      id: "clean",
      label: "Clean & present",
      blurb: "Rumble cut, gentle compression, soft de-ess and a little air",
      fx: { highPassHz: 90, compress: 0.35, deEss: 0.3, air: 0.2, reverb: 0.08 },
      rack: ["hpf", "compress", "deess", "air", "reverb"],
    },
    {
      id: "radio",
      label: "Radio lead",
      blurb: "Tighter compression, presence and a short slap for a forward lead",
      fx: { highPassHz: 100, compress: 0.5, deEss: 0.35, eqMidDb: 1.5, air: 0.3, slapDelay: 0.15, reverb: 0.1 },
      rack: ["hpf", "compress", "deess", "eq", "air", "slap", "reverb"],
    },
    {
      id: "airy",
      label: "Airy & wide",
      blurb: "Open top end, plate space, echo and a light doubler",
      fx: { highPassHz: 90, compress: 0.3, air: 0.45, plateReverb: 0.2, delay: 0.14, doubler: 0.22 },
      rack: ["hpf", "compress", "air", "plate", "delay", "doubler"],
    },
    {
      id: "phone",
      label: "Lo-fi phone",
      blurb: "Band-limited, slightly driven character for intros and ad-libs",
      fx: { telephone: 0.7, saturation: 0.25, compress: 0.3 },
      rack: ["telephone", "sat", "compress"],
    },
  ];

  function applyChain(id: string) {
    const chain = AP_CHAINS.find((c) => c.id === id);
    if (!chain) return;
    const next = { ...fx, ...chain.fx } as TrackFx;
    const base = rack.length > 0 ? rack : rackFromFx(fx);
    const nextRack = [...base];
    for (const r of chain.rack) if (!nextRack.includes(r)) nextRack.push(r);
    onRackChange(nextRack);
    onChange(next);
    onCommit(next);
  }

  /** Hold-to-compare: temporarily hear the track with neutral effects (gain/pan kept), never saved. */
  const [comparing, setComparing] = useState(false);
  const compareSnapRef = React.useRef<TrackFx | null>(null);
  function startCompare() {
    if (compareSnapRef.current) return;
    compareSnapRef.current = fx;
    const dry = { ...fx } as TrackFx;
    for (const pdef of PLUGINS) {
      for (const k of pdef.keys) {
        if (k === "gainDb" || k === "pan") continue;
        (dry as unknown as Record<string, number>)[k as string] = 0;
      }
    }
    setComparing(true);
    onChange(dry);
  }
  function endCompare() {
    const snap = compareSnapRef.current;
    if (!snap) return;
    compareSnapRef.current = null;
    setComparing(false);
    onChange(snap);
  }

  function removePlugin(id: string) {
    const def = PLUGINS.find((p) => p.id === id);
    const nextFx = { ...fx };
    if (def) {
      for (const k of def.keys) {
        if (k === "eqLowDb" || k === "eqMidDb" || k === "eqHighDb") (nextFx as any)[k] = 0;
        else if (k === "highPassHz" || k === "lowPassHz") (nextFx as any)[k] = 0;
        else if (k === "rotorSpeed") (nextFx as any)[k] = 0.35;
        else if (k === "rotorDepth") (nextFx as any)[k] = 0.45;
        else if (k === "rotorWarmth") (nextFx as any)[k] = 0.4;
        else if (k === "springDelay") (nextFx as any)[k] = 0.25;
        else if (k === "springTension") (nextFx as any)[k] = 0.4;
        else if (k === "springDamp") (nextFx as any)[k] = 0.35;
        else if (k === "springMod") (nextFx as any)[k] = 0.2;
        else if (k === "voicePitchSemis" || k === "voiceCharacter") (nextFx as any)[k] = 0;
        else (nextFx as any)[k] = 0;
      }
    }
    onChange(nextFx);
    onCommit(nextFx);
    onRackChange((rack.length ? rack : effectiveRack).filter((x) => x !== id));
    if (modalId === id) setModalId(null);
  }

  /** Circular knob — Suno-style */
  function Knob({
    label,
    value,
    min,
    max,
    step,
    accent,
    onVal,
    format,
  }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    accent: string;
    onVal: (n: number, commit?: boolean) => void;
    format?: (n: number) => string;
  }) {
    const pct = max === min ? 0 : Math.max(0, Math.min(1, (value - min) / (max - min)));
    const deg = -135 + pct * 270;
    const snap = (n: number) => {
      const s = step > 0 ? step : 0.01;
      const rounded = Math.round(n / s) * s;
      // avoid -0
      const v = Math.max(min, Math.min(max, rounded));
      return Object.is(v, -0) ? 0 : v;
    };
    const dragRef = React.useRef<{
      pointerId: number;
      // absolute: map pointer Y on the dial face to value (tap/drag anywhere)
      rectTop: number;
      rectH: number;
    } | null>(null);
    const valueRef = React.useRef(value);
    valueRef.current = value;

    const valueFromClientY = (clientY: number, rectTop: number, rectH: number) => {
      // Top of dial = max, bottom = min (natural vertical fader feel on the knob)
      const h = Math.max(1, rectH);
      const rel = 1 - Math.max(0, Math.min(1, (clientY - rectTop) / h));
      return snap(min + rel * (max - min));
    };

    const onPointerDown = (e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget as HTMLElement;
      el.setPointerCapture?.(e.pointerId);
      const rect = el.getBoundingClientRect();
      dragRef.current = {
        pointerId: e.pointerId,
        rectTop: rect.top,
        rectH: rect.height,
      };
      // Immediate response on tap — jump to that position
      onVal(valueFromClientY(e.clientY, rect.top, rect.height), false);
    };
    const onPointerMove = (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      onVal(valueFromClientY(e.clientY, d.rectTop, d.rectH), false);
    };
    const endDrag = (e: React.PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      dragRef.current = null;
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
      } catch {
        /* */
      }
      onVal(valueRef.current, true);
    };

    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 6,
          minWidth: 64,
          flex: "1 1 64px",
          userSelect: "none",
          touchAction: "none",
        }}
      >
        <div
          role="slider"
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={() => onVal(snap(0), true)}
          onKeyDown={(e) => {
            const s = step || 0.05;
            if (e.key === "ArrowUp" || e.key === "ArrowRight") {
              e.preventDefault();
              onVal(snap(valueRef.current + s), true);
            } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
              e.preventDefault();
              onVal(snap(valueRef.current - s), true);
            }
          }}
          style={{
            width: 64,
            height: 64,
            borderRadius: "50%",
            background: `conic-gradient(from -135deg, ${accent} 0deg, ${accent} ${pct * 270}deg, rgba(255,255,255,0.08) ${pct * 270}deg, rgba(255,255,255,0.08) 270deg, transparent 270deg)`,
            display: "grid",
            placeItems: "center",
            position: "relative",
            boxShadow: `0 0 0 1px rgba(255,255,255,0.06), 0 6px 20px rgba(0,0,0,0.4)`,
            cursor: "ns-resize",
            touchAction: "none",
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: "50%",
              background: "radial-gradient(circle at 35% 30%, #2a2a32 0%, #121218 75%)",
              border: "1px solid rgba(255,255,255,0.1)",
              position: "relative",
              pointerEvents: "none",
            }}
          >
            <div
              style={{
                position: "absolute",
                left: "50%",
                top: "50%",
                width: 2,
                height: 15,
                marginLeft: -1,
                marginTop: -15,
                borderRadius: 2,
                background: accent,
                transformOrigin: "50% 100%",
                transform: `rotate(${deg}deg)`,
                boxShadow: `0 0 6px ${accent}`,
              }}
            />
          </div>
        </div>
        <span style={{ fontSize: 10, fontWeight: 700, color: muted, letterSpacing: "0.02em" }}>{label}</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: "#F4F1EC", fontVariantNumeric: "tabular-nums" }}>
          {format ? format(value) : value.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0)}
        </span>
      </div>
    );
  }

  /** EQ frequency response sketch */
  function EqGraph({ accent }: { accent: string }) {
    const lo = Number(fx.eqLowDb) || 0;
    const mid = Number(fx.eqMidDb) || 0;
    const hi = Number(fx.eqHighDb) || 0;
    const air = Number(fx.air) || 0;
    const w = 320;
    const h = 140;
    const pts: string[] = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      // rough three-band + air shape
      const yDb =
        lo * Math.exp(-Math.pow((t - 0.15) / 0.18, 2)) +
        mid * Math.exp(-Math.pow((t - 0.45) / 0.14, 2)) +
        hi * Math.exp(-Math.pow((t - 0.72) / 0.16, 2)) +
        air * 6 * Math.exp(-Math.pow((t - 0.9) / 0.12, 2));
      const y = h / 2 - (yDb / 18) * (h / 2 - 12);
      pts.push(`${12 + t * (w - 24)},${Math.max(8, Math.min(h - 8, y))}`);
    }
    return (
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: "block", borderRadius: 12, background: "rgba(0,0,0,0.4)" }}>
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1={12} y1={h * g} x2={w - 12} y2={h * g} stroke="rgba(255,255,255,0.06)" />
        ))}
        <polyline fill="none" stroke={accent} strokeWidth={2.5} strokeLinejoin="round" points={pts.join(" ")} />
        <polygon
          fill={`${accent}33`}
          points={`12,${h - 8} ${pts.join(" ")} ${w - 12},${h - 8}`}
        />
        {[0.15, 0.45, 0.72, 0.9].map((t, i) => (
          <circle
            key={i}
            cx={12 + t * (w - 24)}
            cy={h / 2 - ([lo, mid, hi, air * 6][i] / 18) * (h / 2 - 12)}
            r={5}
            fill="#fff"
            stroke={accent}
            strokeWidth={2}
          />
        ))}
      </svg>
    );
  }

  /** Compressor transfer curve */
  function CompGraph({ accent }: { accent: string }) {
    const c = Math.max(0, Math.min(1, Number(fx.compress) || 0));
    const thresh = -12 - c * 20;
    const ratio = 1 + c * 7;
    const w = 280;
    const h = 140;
    const pts: string[] = [];
    for (let i = 0; i <= 40; i++) {
      const xin = -60 + (i / 40) * 60; // dB in
      let xout = xin;
      if (xin > thresh) xout = thresh + (xin - thresh) / ratio;
      const x = 12 + ((xin + 60) / 60) * (w - 24);
      const y = h - 12 - ((xout + 60) / 60) * (h - 24);
      pts.push(`${x},${y}`);
    }
    const tx = 12 + ((thresh + 60) / 60) * (w - 24);
    return (
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: "block", borderRadius: 12, background: "rgba(0,0,0,0.4)" }}>
        <line x1={12} y1={h - 12} x2={w - 12} y2={12} stroke="rgba(255,255,255,0.12)" strokeDasharray="4 4" />
        <polyline fill="none" stroke={accent} strokeWidth={2.5} points={pts.join(" ")} />
        <circle cx={tx} cy={h - 12 - ((thresh + 60) / 60) * (h - 24)} r={6} fill={accent} stroke="#111" strokeWidth={1} />
      </svg>
    );
  }

  /** Gate envelope sketch */
  function GateGraph({ accent }: { accent: string }) {
    const g = Math.max(0, Math.min(1, Number(fx.gate) || 0));
    const floor = -48 + g * 8;
    const open = -6;
    const w = 280;
    const h = 130;
    // fake speech envelope vs gate
    const env = [0.1, 0.15, 0.8, 0.9, 0.2, 0.15, 0.85, 0.95, 0.3, 0.1, 0.7, 0.8, 0.15, 0.9, 0.85, 0.2];
    const envPts = env
      .map((v, i) => {
        const x = 12 + (i / (env.length - 1)) * (w - 24);
        const y = h - 12 - v * (h - 28);
        return `${x},${y}`;
      })
      .join(" ");
    const gateY = h - 12 - ((open - (-60)) / 60) * (h - 28) * (0.4 + g * 0.5);
    return (
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: "block", borderRadius: 12, background: "rgba(0,0,0,0.4)" }}>
        <polyline fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth={1.5} points={envPts} />
        <line x1={12} y1={gateY} x2={w - 12} y2={gateY} stroke="rgba(255,255,255,0.35)" strokeWidth={1} />
        <polyline
          fill="none"
          stroke={accent}
          strokeWidth={2.5}
          points={env
            .map((v, i) => {
              const x = 12 + (i / (env.length - 1)) * (w - 24);
              const openAmt = v > 0.35 - g * 0.15 ? 1 : 0.15;
              const y = h - 12 - openAmt * (0.55 + g * 0.35) * (h - 28);
              return `${x},${y}`;
            })
            .join(" ")}
        />
      </svg>
    );
  }

  /** Distortion transfer */
  function DistGraph({ accent }: { accent: string }) {
    const s = Math.max(0, Math.min(1, Number(fx.saturation) || 0));
    const mode = Math.round(Number(fx.satMode) || 0);
    const tilt = Number(fx.satTilt) || 0;
    const bias = Number(fx.satBias) || 0;
    const w = 300;
    const h = 130;
    const pts: string[] = [];
    const drive = 1 + s * 14;
    for (let i = 0; i <= 48; i++) {
      let xIn = -1 + (i / 48) * 2;
      xIn = xIn + tilt * 0.25 * xIn * xIn * Math.sign(xIn || 1) + bias * 0.35;
      let yOut: number;
      if (s < 0.02) yOut = xIn;
      else if (mode === 1) yOut = Math.max(-1, Math.min(1, xIn * drive));
      else if (mode === 2) yOut = Math.sin(xIn * drive * Math.PI * 0.5);
      else if (mode === 3) yOut = xIn >= 0 ? Math.tanh(xIn * drive) : Math.tanh(xIn * drive * 0.55);
      else if (mode === 4) yOut = Math.sin(xIn * Math.PI * (0.5 + s * 1.2));
      else if (mode === 5) {
        const steps = Math.max(2, Math.round(16 - s * 12));
        yOut = Math.tanh((Math.round(xIn * steps) / steps) * drive);
      } else yOut = Math.tanh(xIn * drive);
      const x = 12 + (i / 48) * (w - 24);
      const y = h / 2 - yOut * (h / 2 - 12);
      pts.push(`${x},${y}`);
    }
    return (
      <svg width="100%" viewBox={`0 0 ${w} ${h}`} style={{ display: "block", borderRadius: 12, background: "rgba(0,0,0,0.4)" }}>
        <line x1={12} y1={h / 2} x2={w - 12} y2={h / 2} stroke="rgba(255,255,255,0.1)" />
        <line x1={w / 2} y1={8} x2={w / 2} y2={h - 8} stroke="rgba(255,255,255,0.08)" />
        <line x1={12} y1={h - 12} x2={w - 12} y2={12} stroke="rgba(255,255,255,0.15)" strokeDasharray="3 3" />
        <polyline fill="none" stroke={accent} strokeWidth={2.5} points={pts.join(" ")} />
        {[0.25, 0.5, 0.75].map((t) => (
          <circle
            key={t}
            cx={12 + t * (w - 24)}
            cy={h / 2 - (Math.tanh((-1 + t * 2) * drive) * (h / 2 - 12)) * (s > 0.02 ? 1 : 0)}
            r={4}
            fill="#fff"
            stroke={accent}
            strokeWidth={1.5}
          />
        ))}
      </svg>
    );
  }

  function SpaceGraph({ wet, accent }: { wet: number; accent: string }) {
    const a = Math.max(0, Math.min(1, wet));
    return (
      <div
        style={{
          height: 100,
          borderRadius: 12,
          background: "rgba(0,0,0,0.4)",
          display: "flex",
          alignItems: "flex-end",
          gap: 3,
          padding: "12px 14px",
        }}
      >
        {Array.from({ length: 28 }).map((_, i) => {
          const decay = Math.exp(-i * (0.06 + (1 - a) * 0.12));
          const hh = 10 + decay * a * 70 + Math.sin(i * 0.55) * 5 * a;
          return (
            <div
              key={i}
              style={{
                flex: 1,
                height: hh,
                borderRadius: 2,
                background: `linear-gradient(180deg, ${accent}, ${accent}44)`,
                opacity: 0.3 + decay * 0.7,
              }}
            />
          );
        })}
      </div>
    );
  }

  function MiniPreview({ id, accent }: { id: string; accent: string }) {
    if (id === "eq") return <EqGraph accent={accent} />;
    if (id === "compress") return <CompGraph accent={accent} />;
    if (id === "gate") return <GateGraph accent={accent} />;
    if (id === "sat") return <DistGraph accent={accent} />;
    if (id === "reverb" || id === "plate")
      return <SpaceGraph wet={Number(id === "plate" ? fx.plateReverb : fx.reverb) || 0.3} accent={accent} />;
    if (id === "delay" || id === "slap")
      return <SpaceGraph wet={Number(id === "slap" ? fx.slapDelay : fx.delay) || 0.25} accent={accent} />;
    return (
      <div style={{ height: 72, borderRadius: 12, background: "rgba(0,0,0,0.35)", display: "grid", placeItems: "center" }}>
        <div style={{ width: 40, height: 40, borderRadius: "50%", border: `2px solid ${accent}`, opacity: 0.7 }} />
      </div>
    );
  }

  const modalDef = modalId ? PLUGINS.find((p) => p.id === modalId) : null;

  function renderModalKnobs(id: string, accent: string) {
    const k = (key: keyof TrackFx, label: string, min: number, max: number, step: number, fmt?: (n: number) => string) => (
      <Knob
        key={String(key)}
        label={label}
        value={Number(fx[key]) || 0}
        min={min}
        max={max}
        step={step}
        accent={accent}
        format={fmt}
        onVal={(n, commit) => setKey(key, n, commit)}
      />
    );
    switch (id) {
      case "compress":
        return (
          <>
            {k("compress", "Thresh", 0, 1, 0.01, (n) => `${Math.round(-12 - n * 20)}dB`)}
            {k("compress", "Ratio", 0, 1, 0.01, (n) => `${(1 + n * 7).toFixed(1)}:1`)}
            {k("limiter", "Gain", 0, 1, 0.01)}
          </>
        );
      case "eq":
        return (
          <>
            {k("eqLowDb", "Low", -12, 12, 0.5, (n) => `${n > 0 ? "+" : ""}${n.toFixed(1)}`)}
            {k("eqMidDb", "Mid", -12, 12, 0.5, (n) => `${n > 0 ? "+" : ""}${n.toFixed(1)}`)}
            {k("eqHighDb", "High", -12, 12, 0.5, (n) => `${n > 0 ? "+" : ""}${n.toFixed(1)}`)}
            {k("air", "Air", 0, 1, 0.01)}
          </>
        );
      case "gate":
        return (
          <>
            {k("gate", "Thresh", 0, 1, 0.01)}
            {k("noiseReduce", "Floor", 0, 1, 0.01)}
          </>
        );
      case "sat": {
        const modes = [
          { id: 0, label: "Soft" },
          { id: 1, label: "Hard" },
          { id: 2, label: "Fold" },
          { id: 3, label: "Asym" },
          { id: 4, label: "Sine" },
          { id: 5, label: "Crush" },
        ] as const;
        const mode = Math.round(Number(fx.satMode) || 0);
        return (
          <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
              {k("saturation", "Drive", 0, 1, 0.01, (n) => `${(n * 12).toFixed(1)} dB`)}
              {k("satTilt", "Tilt", -1, 1, 0.01)}
              {k("satBias", "Bias", -1, 1, 0.01)}
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 6,
                justifyContent: "center",
              }}
            >
              {modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    const next = { ...fx, satMode: m.id } as TrackFx;
                    onChange(next);
                    onCommit(next);
                  }}
                  style={{
                    padding: "7px 12px",
                    borderRadius: 999,
                    border: "none",
                    background: mode === m.id ? accent : "rgba(255,255,255,0.06)",
                    color: mode === m.id ? "#111" : "#F4F1EC",
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
              {k("satMix", "Mix", 0, 1, 0.01)}
              {k("satCutoff", "Cutoff", 0, 1, 0.01)}
              {k("satOut", "Out", 0, 1, 0.01)}
            </div>
          </div>
        );
      }
      case "reverb":
        return (
          <>
            {k("reverb", "Size", 0, 1, 0.01, (n) => n.toFixed(1))}
            {k("reverb", "Mix", 0, 1, 0.01)}
            {k("plateReverb", "Damping", 0, 1, 0.01)}
          </>
        );
      case "plate":
        return <>{k("plateReverb", "Mix", 0, 1, 0.01)}{k("reverb", "Width", 0, 1, 0.01)}</>;
      case "delay":
        return <>{k("delay", "Time", 0, 1, 0.01)}{k("delay", "Mix", 0, 1, 0.01)}</>;
      case "slap":
        return <>{k("slapDelay", "Slap", 0, 1, 0.01)}</>;
      case "hpf":
        return <>{k("highPassHz", "Freq", 20, 400, 5, (n) => `${Math.round(n)} Hz`)}</>;
      case "lpf":
        return <>{k("lowPassHz", "Freq", 2000, 18000, 50, (n) => `${Math.round(n)} Hz`)}</>;
      case "air":
        return <>{k("air", "Air", 0, 1, 0.01)}</>;
      case "deess":
        return <>{k("deEss", "Amount", 0, 1, 0.01)}</>;
      case "denoise":
        return <>{k("noiseReduce", "Amount", 0, 1, 0.01)}</>;
      case "limiter":
        return <>{k("limiter", "Ceiling", 0, 1, 0.01)}</>;
      case "chorus":
        return <>{k("chorus", "Depth", 0, 1, 0.01)}</>;
      case "doubler":
        return <>{k("doubler", "Amount", 0, 1, 0.01)}</>;
      case "width":
        return <>{k("width", "Width", 0, 1, 0.01)}</>;
      case "cleanup":
        return <>{k("phraseCleanup", "Tighten", 0, 1, 0.01)}</>;
      case "telephone":
        return <>{k("telephone", "Amount", 0, 1, 0.01)}</>;
      case "autotune": {
        const keys = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
        const scales = ["Major","Minor","Chromatic"];
        const modes = [
          { id: 0, label: "Natural" },
          { id: 1, label: "Modern" },
          { id: 2, label: "Hard" },
        ];
        const key = Math.round(Number(fx.autoTuneKey));
        const scale = Math.round(Number(fx.autoTuneScale) || 0);
        const mode = Math.round(Number(fx.autoTuneMode) || 0);
        return (
          <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 11, color: muted, textAlign: "center", lineHeight: 1.4 }}>
              Correction applies on Produce / export. AP detects the key from the beat; you can override it.
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
              {k("autoTuneAmount", "Amount", 0, 1, 0.05, (n) => `${Math.round(n * 100)}%`)}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center" }}>
              {modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setKey("autoTuneMode", m.id, true)}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 999,
                    border: `1px solid ${mode === m.id ? accent : border}`,
                    background: mode === m.id ? `${accent}22` : "transparent",
                    color: mode === m.id ? accent : muted,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "center", alignItems: "center" }}>
              <label style={{ fontSize: 11, color: muted }}>Key</label>
              <select
                value={key}
                onChange={(e) => setKey("autoTuneKey", Number(e.target.value), true)}
                style={{
                  background: "rgba(0,0,0,0.4)",
                  color: "#F4F1EC",
                  border: `1px solid ${border}`,
                  borderRadius: 8,
                  padding: "6px 10px",
                  fontSize: 12,
                }}
              >
                <option value={-1}>Auto (AP detects)</option>
                {keys.map((name, i) => (
                  <option key={name} value={i}>{name}</option>
                ))}
              </select>
              <select
                value={scale}
                onChange={(e) => setKey("autoTuneScale", Number(e.target.value), true)}
                style={{
                  background: "rgba(0,0,0,0.4)",
                  color: "#F4F1EC",
                  border: `1px solid ${border}`,
                  borderRadius: 8,
                  padding: "6px 10px",
                  fontSize: 12,
                }}
              >
                {scales.map((name, i) => (
                  <option key={name} value={i}>{name}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => {
                setKey("autoTuneEnabled", 1, false);
                setKey("autoTuneAmount", Math.max(0.45, Number(fx.autoTuneAmount) || 0.45), false);
                setKey("autoTuneKey", -1, true);
              }}
              style={{
                alignSelf: "center",
                padding: "8px 16px",
                borderRadius: 999,
                border: "none",
                background: accent,
                color: "#0B0A0F",
                fontWeight: 700,
                fontSize: 12,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              Tune with AP
            </button>
          </div>
        );
      }
      case "voice":
        return (
          <>
            {k("voiceChanger", "Mix", 0, 1, 0.01)}
            {k("voicePitchSemis", "Pitch", -12, 12, 1, (n) => `${n > 0 ? "+" : ""}${Math.round(n)} st`)}
            {k("voiceCharacter", "Character", 0, 6, 1, (n) => String(Math.round(n)))}
          </>
        );
      case "rotor":
        return (
          <>
            {k("rotorMix", "Mix", 0, 1, 0.01)}
            {k("rotorSpeed", "Speed", 0, 1, 0.01)}
            {k("rotorDepth", "Depth", 0, 1, 0.01)}
            {k("rotorWarmth", "Warmth", 0, 1, 0.01)}
            {k("rotorFast", "Fast", 0, 1, 0.01, (n) => (n > 0.5 ? "Fast" : "Slow"))}
          </>
        );
      case "spring":
        return (
          <>
            {k("springMix", "Mix", 0, 1, 0.01)}
            {k("springDelay", "Pre-delay", 0, 1, 0.01)}
            {k("springTension", "Tension", 0, 1, 0.01)}
            {k("springDamp", "Damp", 0, 1, 0.01)}
            {k("springMod", "Mod", 0, 1, 0.01)}
          </>
        );
      default:
        return null;
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {/* Utility row */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <Knob
          label="Gain"
          value={Number(fx.gainDb) || 0}
          min={-18}
          max={12}
          step={0.1}
          accent={brass}
          format={(n) => `${n > 0 ? "+" : ""}${n.toFixed(1)} dB`}
          onVal={(n, c) => setKey("gainDb", n, c)}
        />
        <Knob
          label="Pan"
          value={Number(fx.pan) || 0}
          min={-1}
          max={1}
          step={0.01}
          accent="#94A3B8"
          format={(n) => (Math.abs(n) < 0.02 ? "C" : n < 0 ? `L${Math.round(-n * 100)}` : `R${Math.round(n * 100)}`)}
          onVal={(n, c) => setKey("pan", n, c)}
        />
        <Knob
          label="Width"
          value={Number(fx.width) || 0}
          min={0}
          max={1}
          step={0.01}
          accent="#FB7185"
          onVal={(n, c) => setKey("width", n, c)}
        />
      </div>

      {/* Quick vocal FX — one-tap toggles, AP vocal chains and a dry/FX compare */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 12, borderRadius: 14, border: `1px solid ${border}`, background: surface }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".08em", textTransform: "uppercase", color: muted }}>Quick vocal FX</span>
          <button
            type="button"
            onPointerDown={startCompare}
            onPointerUp={endCompare}
            onPointerLeave={endCompare}
            onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") startCompare(); }}
            onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") endCompare(); }}
            aria-pressed={comparing}
            title="Hold to hear this track without effects"
            style={{ border: `1px solid ${comparing ? brass : border}`, background: comparing ? `${brass}22` : "transparent", color: comparing ? brass : "inherit", borderRadius: 999, padding: "5px 12px", fontSize: 12, fontWeight: 650, cursor: "pointer" }}
          >
            {comparing ? "Hearing it dry…" : "Hold to compare dry"}
          </button>
        </div>
        <div role="group" aria-label="Quick effect toggles" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {QUICK_FX.map((id) => {
            const def = PLUGINS.find((p) => p.id === id);
            if (!def) return null;
            const on = effectiveRack.includes(id);
            const cap = LIVE_FX_CAPABILITY[String(def.keys[0])] || "live";
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                title={`${def.blurb}${cap === "produce_only" ? " · applied when AP produces" : cap === "approximate" ? " · preview is approximate" : ""}`}
                onClick={() => (on ? removePlugin(id) : addQuick(id))}
                style={{
                  display: "inline-flex", alignItems: "center", gap: 6, borderRadius: 999, padding: "6px 12px", fontSize: 12.5, fontWeight: 650, cursor: "pointer",
                  border: `1px solid ${on ? def.accent : border}`, background: on ? `${def.accent}22` : "transparent", color: on ? def.accent : "inherit",
                }}
              >
                <span aria-hidden style={{ width: 7, height: 7, borderRadius: 9, background: on ? def.accent : `${muted}55` }} />
                {def.label}
                {cap === "produce_only" ? <span style={{ fontSize: 10, opacity: 0.7 }}>on produce</span> : null}
              </button>
            );
          })}
        </div>
        <div role="group" aria-label="AP vocal chains" style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <span style={{ fontSize: 11.5, color: muted, marginRight: 2 }}>AP vocal chains:</span>
          {AP_CHAINS.map((c) => (
            <button
              key={c.id}
              type="button"
              title={c.blurb}
              onClick={() => applyChain(c.id)}
              style={{ borderRadius: 10, padding: "5px 10px", fontSize: 12, fontWeight: 650, cursor: "pointer", border: `1px solid ${brass}55`, background: "transparent", color: brass }}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* Plugin dock — Suno-style chain */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          padding: "10px 12px",
          borderRadius: 14,
          background: "rgba(0,0,0,0.35)",
          border: `1px solid ${border}`,
          maxWidth: "100%",
        }}
      >
        {effectiveRack.map((id) => {
          const def = PLUGINS.find((p) => p.id === id);
          const active = modalId === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setModalId(id);
                setFxEditMode(
                  (EFFECT_PLUGIN_PRESETS[id] || []).length > 0 ? "presets" : "custom"
                );
              }}
              style={{
                padding: "8px 12px",
                borderRadius: 999,
                border: active ? `1px solid ${def?.accent || brass}` : `1px solid ${border}`,
                background: active ? `${def?.accent || brass}22` : "rgba(18,18,24,0.9)",
                color: "#F4F1EC",
                fontSize: 12,
                fontWeight: 700,
                cursor: "pointer",
                fontFamily: "inherit",
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: def?.accent || brass,
                  boxShadow: `0 0 8px ${def?.accent || brass}`,
                }}
              />
              {def?.label || id}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          style={{
            padding: "8px 14px",
            borderRadius: 999,
            border: `1px dashed ${brass}88`,
            background: "transparent",
            color: brass,
            fontSize: 12,
            fontWeight: 800,
            cursor: "pointer",
            fontFamily: "inherit",
          }}
        >
          + Effect
        </button>
      </div>

      <p style={{ margin: 0, fontSize: 11, color: muted, lineHeight: 1.45 }}>
        Tap an effect to open its panel. Drag knobs to shape the sound — changes apply live on this track.
      </p>

      <div style={{ display: "flex", gap: 8, marginBottom: 4 }}>
        <button
          type="button"
          onClick={() => {
            const cleared = { ...DEFAULT_TRACK_FX };
            // Keep gain/pan so clearing FX does not nuke mix levels
            cleared.gainDb = Number(fx.gainDb) || 0;
            cleared.pan = Number(fx.pan) || 0;
            onChange(cleared);
            onCommit(cleared);
            onRackChange([]);
            setModalId(null);
          }}
          style={{
            flex: 1,
            padding: "10px 12px",
            borderRadius: 12,
            border: `1px solid ${border}`,
            background: "rgba(248,113,113,0.1)",
            color: "#FCA5A5",
            fontSize: 12,
            fontWeight: 700,
            cursor: "pointer",
            fontFamily: "inherit",
            touchAction: "manipulation",
          }}
        >
          Clear all effects
        </button>
        <button
          type="button"
          title="Reset gain to 0 dB and pan to center"
          onClick={() => {
            const next = { ...fx, gainDb: 0, pan: 0 };
            onChange(next);
            onCommit(next);
          }}
          style={{
            padding: "10px 12px",
            borderRadius: 12,
            border: `1px solid ${border}`,
            background: "rgba(255,255,255,0.04)",
            color: muted,
            fontSize: 12,
            fontWeight: 650,
            cursor: "pointer",
            fontFamily: "inherit",
            touchAction: "manipulation",
            whiteSpace: "nowrap",
          }}
        >
          Reset gain/pan
        </button>
      </div>

      {/* Track-wide FX presets (preserved) */}
      <div>
        <div
          style={{
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: "0.06em",
            color: brass,
            marginBottom: 6,
          }}
        >
          PRESETS
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {FX_PRESETS.map((pr) => (
            <button
              key={pr.id}
              type="button"
              onClick={() => {
                const next = applyFxPreset(fx as never, pr.id) as TrackFx;
                onChange(next);
                onCommit(next);
                const need = [
                  "eq",
                  "compress",
                  "reverb",
                  "sat",
                  "deess",
                  "plate",
                  "delay",
                  "doubler",
                  "chorus",
                  "hpf",
                  "gate",
                  "limiter",
                  "air",
                ];
                const base = rack.length > 0 ? rack : effectiveRack;
                const nextRack = Array.from(
                  new Set([
                    ...base,
                    ...need.filter((id) => {
                      const def = PLUGINS.find((p) => p.id === id);
                      if (!def) return false;
                      return def.keys.some(
                        (k) => Math.abs(Number((next as any)[k]) || 0) > 0.02
                      );
                    }),
                  ])
                );
                onRackChange(nextRack);
              }}
              style={{
                padding: "6px 11px",
                borderRadius: 999,
                border: `1px solid ${border}`,
                background: "rgba(0,0,0,0.3)",
                color: "#F4F1EC",
                fontSize: 11,
                fontWeight: 650,
                cursor: "pointer",
                fontFamily: "inherit",
              }}
            >
              {pr.label}
            </button>
          ))}
        </div>
      </div>

      {/* Effect inspector — Suno-style panel per effect */}
      {modalDef && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${modalDef.label} settings`}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10100,
            background: "rgba(0,0,0,0.55)",
            backdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            padding: "12px 8px max(8px, env(safe-area-inset-bottom))",
          }}
          onClick={() => setModalId(null)}
        >
          <div
            className="ap-compact-sheet"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(720px, 100%)",
              maxHeight: "min(88dvh, 100%)",
              overflowY: "auto",
              borderRadius: 18,
              boxShadow: `0 24px 80px rgba(0,0,0,0.65), 0 0 40px ${modalDef.accent}14`,
            }}
          >
            <EffectEditor
              id={modalDef.id}
              label={modalDef.label}
              accent={modalDef.accent}
              fx={fx as unknown as Record<string, number>}
              bpm={bpm ?? null}
              capability={LIVE_FX_CAPABILITY[String(modalDef.keys[0])] as never}
              presets={(EFFECT_PLUGIN_PRESETS[modalDef.id] || []).map((pr) => ({
                id: pr.id,
                label: pr.label,
                fx: pr.fx as unknown as Record<string, number>,
              }))}
              setKey={(key, value, commit) => setKey(key as keyof TrackFx, value, commit)}
              applyPatch={(patch) => {
                const next = { ...fx, ...patch } as TrackFx;
                onChange(next);
                onCommit(next);
              }}
              onRemove={() => removePlugin(modalDef.id)}
              onClose={() => setModalId(null)}
              fallback={
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                  {renderModalKnobs(modalDef.id, modalDef.accent)}
                </div>
              }
            />
          </div>
        </div>
      )}

      {/* Effects browser — Suno grid */}
      {addOpen && (
        <div role="dialog" aria-modal="true" aria-label="Add effect"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10120,
            background: "rgba(0,0,0,0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
          onClick={() => setAddOpen(false)}
        >
          <div className="ap-compact-sheet"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "min(560px, 100%)",
              maxHeight: "min(88dvh, 100%)",
              overflow: "auto",
              borderRadius: 18,
              border: `1px solid ${border}`,
              background: "#121218",
              padding: 16,
              boxShadow: "0 28px 90px rgba(0,0,0,0.6)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div>
                <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.1em", color: muted }}>AUDIO EFFECTS</div>
                <div style={{ fontWeight: 800, fontSize: 17, color: "#F4F1EC" }}>Add to chain</div>
              </div>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  border: `1px solid ${border}`,
                  background: "transparent",
                  color: muted,
                  cursor: "pointer",
                  fontSize: 18,
                }}
              >
                ×
              </button>
            </div>
            <div className="ap-fx-browser-grid"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 132px), 1fr))",
                gap: 10,
              }}
            >
              {PLUGINS.map((p) => {
                const on = effectiveRack.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addPlugin(p.id)}
                    style={{
                      textAlign: "left",
                      padding: 10,
                      borderRadius: 14,
                      border: on ? `1px solid ${p.accent}` : `1px solid ${border}`,
                      background: on ? `${p.accent}18` : "rgba(255,255,255,0.03)",
                      cursor: "pointer",
                      fontFamily: "inherit",
                      color: "#F4F1EC",
                    }}
                  >
                    <div
                      style={{
                        height: 64,
                        borderRadius: 10,
                        background: "rgba(0,0,0,0.35)",
                        marginBottom: 8,
                        overflow: "hidden",
                        display: "grid",
                        placeItems: "center",
                      }}
                    >
                      <div
                        style={{
                          width: "70%",
                          height: 28,
                          borderRadius: 4,
                          background: `linear-gradient(90deg, transparent, ${p.accent}88, transparent)`,
                          opacity: 0.85,
                        }}
                      />
                    </div>
                    <div style={{ fontWeight: 800, fontSize: 13 }}>{p.label}</div>
                    <div style={{ fontSize: 10, color: muted, marginTop: 2 }}>{p.blurb}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}



function menuItemStyle(color: string, disabled?: boolean): React.CSSProperties {
  return {
    display: "block",
    width: "100%",
    textAlign: "left",
    padding: "10px 14px",
    border: "none",
    background: "transparent",
    color: disabled ? "rgba(244,241,236,0.35)" : color,
    fontSize: 13,
    fontWeight: 600,
    cursor: disabled ? "not-allowed" : "pointer",
    fontFamily: "inherit",
    borderRadius: 8,
    opacity: disabled ? 0.55 : 1,
  };
}

const CLIP_ICON_PATHS = {
  close: ["M18 6 6 18", "M6 6l12 12"],
  back: ["m15 18-6-6 6-6"],
  split: ["M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M20 4 8.12 15.88", "M14.47 14.48 20 20", "M8.12 8.12 12 12"],
  takes: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"],
  duplicate: ["M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z", "M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2", "M15 12v6", "M12 15h6"],
  copy: ["M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z", "M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"],
  paste: ["M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z", "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"],
  snap: ["M3 3v18", "M9 3v18", "M15 3v18", "M21 3v18", "M7 12h4", "M13 12h4"],
  ai: ["M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z", "M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"],
  tune: ["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"],
  tighten: ["M10 2h4", "M12 14l3-3", "M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16z"],
  denoise: ["M2 12h2", "M6 8v8", "M10 5v14", "M14 9v6", "M18 7v10", "M22 12h-2"],
  best: ["M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"],
  delete: ["M3 6h18", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2", "M10 11v6", "M14 11v6"],
} as const;

type ClipIconName = keyof typeof CLIP_ICON_PATHS;

/** Minimal line icons for the clip toolbar (stroke inherits the button colour). */
function ClipIcon({ name, size = 18 }: { name: ClipIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {CLIP_ICON_PATHS[name].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

function iconBtn(border: string, surface: string, text: string): React.CSSProperties {
  return {
    width: 36,
    height: 36,
    minWidth: 36,
    minHeight: 36,
    maxHeight: 36,
    flexShrink: 0,
    borderRadius: 10,
    border: `1px solid ${border}`,
    background: surface,
    color: text,
    fontWeight: 700,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: 15,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    lineHeight: 1,
    boxSizing: "border-box",
    padding: 0,
  };
}

function miniChip(
  border: string,
  brass: string,
  on: boolean,
  text: string,
  compact?: boolean
): React.CSSProperties {
  const s = compact ? 22 : 26;
  const h = compact ? 22 : 24;
  return {
    width: s,
    height: h,
    borderRadius: 6,
    border: `1px solid ${on ? brass : border}`,
    background: on ? "rgba(193,122,18,0.2)" : "transparent",
    color: text,
    fontSize: compact ? 9 : 10,
    fontWeight: 800,
    cursor: "pointer",
    fontFamily: "inherit",
  };
}
