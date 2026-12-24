/**
 * Client-side session mastering for the Console export bounce.
 *
 * Runs the shared master bus (lib/ap-engine/master/master-bus.ts) — the
 * exact chain the Produce path uses: trailing dead-air trim, mix-bus
 * glue, peak-safety trim, mastering agent at the project genre's LUFS
 * target, final true-peak safety — over the bounced Console mix PCM.
 * The user's own levels/pan/FX/automation are respected; the bus masters
 * their stereo sum, it does not remix. Pure TS + DSP, no server
 * round-trip; import-safe in the browser.
 */
"use client";

import { applyMasterBus } from "@/lib/ap-engine/master/master-bus";
import type { MasterContext } from "@/lib/ap-engine/master/context";
import type { PcmStereo } from "@/lib/ap-engine/types";

/** Mix PCM (left/right) at sampleRate, as produced by the session bounce. */
export type SessionMasterPcm = {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
};

export type SessionMasterOptions = {
  genre?: string | null;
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
  trailingTrimMs: number;
};

/**
 * Master a session mix PCM with the shared Produce master bus.
 * The input PCM is never mutated.
 */
export function masterSessionPcm(
  pcm: SessionMasterPcm,
  opts: SessionMasterOptions = {}
): SessionMasterResult {
  const bus = applyMasterBus(
    { left: pcm.left, right: pcm.right, sampleRate: pcm.sampleRate },
    {
      genre: opts.genre ?? null,
      bpm: opts.bpm ?? null,
      vocalSit: opts.vocalSit ?? "forward",
      platform: opts.platform ?? "both",
      targetLufs: opts.targetLufs ?? null,
    }
  );
  return {
    pcm: bus.pcm,
    context: bus.agent.context,
    targetLufs: bus.targetLufs,
    steps: bus.steps,
    summary: bus.agent.summary,
    trailingTrimMs: bus.trailingTrimMs,
  };
}
