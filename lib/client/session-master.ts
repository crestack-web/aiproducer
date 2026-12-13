/**
 * Client-side session mastering for the Console export bounce.
 *
 * Runs the AP mastering agent (same chain as the Produce master stage) over
 * the bounced Console mix PCM — the exact mix the user hears after their
 * timeline edits, FX, automation, mute/solo and split handling.
 * Pure TS + DSP, no server round-trip; import-safe in the browser.
 */
"use client";

import { runMasteringAgent } from "@/lib/ap-engine/master/agent-core";
import { resolveMasterContext, type MasterContext } from "@/lib/ap-engine/master/context";
import { resolveMasterTargetLufs } from "@/lib/ap-engine/master/master-loudness";
import type { MasterDecision, PcmStereo } from "@/lib/ap-engine/types";

/** Mix PCM (left/right) at sampleRate, as produced by the session bounce. */
export type SessionMasterPcm = {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
};

export type SessionMasterOptions = {
  genre?: string | null;
  mood?: string | null;
  bpm?: number | null;
  vocalSit?: "forward" | "blend";
  platform?: "streaming" | "social" | "both";
  targetLufs?: number | null;
};

export type SessionMasterResult = {
  pcm: PcmStereo;
  context: MasterContext;
  targetLufs: number;
  steps: string[];
  summary: string;
};

/**
 * Master a session mix PCM with the AP mastering agent.
 * The input PCM is never mutated; the agent clones before processing.
 */
export function masterSessionPcm(
  pcm: SessionMasterPcm,
  opts: SessionMasterOptions = {}
): SessionMasterResult {
  const ctx = resolveMasterContext({
    genre: opts.genre ?? null,
    mood: opts.mood ?? null,
    vocalSit: opts.vocalSit ?? "forward",
    platform: opts.platform ?? "both",
    knownIssues: null,
    targetLufsHint: opts.targetLufs ?? null,
  });
  const targetLufs = resolveMasterTargetLufs({ genre: ctx.genre, mood: ctx.mood });
  const decision: MasterDecision = {
    eq: [],
    compressor: null,
    limiterCeilingDb: -1.0,
    targetLufs,
    makeupDb: 0,
    truePeakMarginDb: 0.35,
  };
  const agent = runMasteringAgent(
    { left: pcm.left, right: pcm.right, sampleRate: pcm.sampleRate },
    decision,
    {
      genre: ctx.genre,
      mood: ctx.mood ?? null,
      vocalSit: ctx.vocalSit,
      platform: ctx.platform,
      bpm: opts.bpm ?? null,
      targetLufs,
    }
  );
  return {
    pcm: agent.pcm,
    context: agent.context,
    targetLufs: agent.context.targetLufs,
    steps: agent.steps,
    summary: agent.summary,
  };
}
