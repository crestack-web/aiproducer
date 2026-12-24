/**
 * Partial re-render: apply section/song gain & presence to existing master PCM.
 * Skips restoration / analysis — only DSP execution on affected regions.
 */
import {
  applyGainStereo,
  applyBiquadInPlace,
  cloneStereo,
  peakOf,
  dbToGain,
} from "../dsp";
import type { PcmStereo } from "../types";
import { monoLowEnd } from "../master/agent-core";
import { truePeakLimit } from "../master/loudness";
import { measureIntegratedLufs } from "../master/lufs";
import type { InterpretedEdit, SectionAdjustment } from "./types";
import type { SectionHint } from "./interpreter";

const TRUE_PEAK_CEILING = 0.89; // ~-1 dBTP proxy

export function buildSectionAdjustments(
  sections: SectionHint[],
  edits: InterpretedEdit[],
  prev?: SectionAdjustment[]
): SectionAdjustment[] {
  const byKey = new Map<string, SectionAdjustment>();

  for (const s of sections) {
    const prevAdj = prev?.find((p) => p.sectionKey === s.id);
    byKey.set(s.id, {
      sectionKey: s.id,
      startMs: s.startMs,
      endMs: s.endMs,
      gainDb: prevAdj?.gainDb ?? 0,
      presenceDb: prevAdj?.presenceDb ?? 0,
      reverbScale: prevAdj?.reverbScale ?? 1,
    });
  }

  // Song-level: apply to all sections
  for (const e of edits) {
    if (e.scope === "song") {
      for (const adj of byKey.values()) {
        if (e.field === "loudness_target" && e.deltaDb != null) adj.gainDb += e.deltaDb;
        if (e.field === "vocal_presence_bias" && e.deltaDb != null) adj.presenceDb += e.deltaDb;
        if (e.field === "reverb_send_scale" && e.deltaScale != null) {
          adj.reverbScale = Math.max(0.2, Math.min(2, adj.reverbScale + e.deltaScale));
        }
      }
      continue;
    }
    const adj = byKey.get(e.target);
    if (!adj) continue;
    if (e.field === "loudness_target" && e.deltaDb != null) adj.gainDb += e.deltaDb;
    if (e.field === "vocal_presence_bias" && e.deltaDb != null) adj.presenceDb += e.deltaDb;
    if (e.field === "reverb_send_scale" && e.deltaScale != null) {
      adj.reverbScale = Math.max(0.2, Math.min(2, adj.reverbScale + e.deltaScale));
    }
  }

  // Cap cumulative gain per section
  for (const adj of byKey.values()) {
    adj.gainDb = Math.max(-6, Math.min(5, adj.gainDb));
    adj.presenceDb = Math.max(-3, Math.min(3, adj.presenceDb));
  }

  return Array.from(byKey.values());
}

/**
 * Apply cumulative section adjustments onto a copy of the master.
 */
export function applyAdjustmentsToMaster(
  master: PcmStereo,
  adjustments: SectionAdjustment[]
): PcmStereo {
  const out = cloneStereo(master);
  const sr = out.sampleRate;
  // A tweak re-renders the paid master (it replaces kind=master), so it
  // must leave at the same loudness/ceiling Produce delivered — before,
  // section gains + a static peak trim silently drifted LUFS and could
  // leave inter-sample overs. Loudness-match to the original integrated
  // LUFS after adjustments, then TP-limit.
  const originalLufs = measureIntegratedLufs(master);

  for (const adj of adjustments) {
    if (Math.abs(adj.gainDb) < 0.05 && Math.abs(adj.presenceDb) < 0.05) continue;
    const start = Math.max(0, Math.floor((adj.startMs / 1000) * sr));
    const end = Math.min(out.left.length, Math.floor((adj.endMs / 1000) * sr));
    if (end <= start + 8) continue;

    const g = dbToGain(adj.gainDb);
    // 15 ms raised-cosine ramps at section boundaries: hard gain steps
    // clicked where sections met.
    const ramp = Math.min(Math.floor(sr * 0.015), Math.floor((end - start) / 2));
    for (let i = start; i < end; i++) {
      let gi = g;
      if (ramp > 0 && i - start < ramp) {
        const t = (i - start) / ramp;
        gi = 1 + (g - 1) * (0.5 - 0.5 * Math.cos(Math.PI * t));
      } else if (ramp > 0 && end - i <= ramp) {
        const t = (end - i) / ramp;
        gi = 1 + (g - 1) * (0.5 - 0.5 * Math.cos(Math.PI * t));
      }
      out.left[i] = (out.left[i] || 0) * gi;
      out.right[i] = (out.right[i] || 0) * gi;
    }

    if (Math.abs(adj.presenceDb) >= 0.05) {
      // Presence shelf only on region: process a slice via temp buffers
      const len = end - start;
      const slice: PcmStereo = {
        left: out.left.subarray(start, end),
        right: out.right.subarray(start, end),
        sampleRate: sr,
      };
      // biquad in-place on slice views mutates out
      applyBiquadInPlace(slice.left, "peak", 3200, sr, adj.presenceDb, 1.05);
      applyBiquadInPlace(slice.right, "peak", 3200, sr, adj.presenceDb, 1.05);
      void len;
    }
  }

  // Keep the low end mono like the Produce master, loudness-match to the
  // original master (bounded, so an intentional "make it louder" section
  // ride still reads as relative movement), then true-peak limit at the
  // Produce ceiling instead of a static sample-peak trim.
  monoLowEnd(out);
  const afterLufs = measureIntegratedLufs(out);
  if (Number.isFinite(originalLufs) && Number.isFinite(afterLufs) && afterLufs > -60) {
    const matchDb = Math.max(-3, Math.min(3, originalLufs - afterLufs));
    if (Math.abs(matchDb) > 0.05) applyGainStereo(out, dbToGain(matchDb));
  }
  truePeakLimit(out, -1.0, 0.35);
  const peak = Math.max(peakOf(out.left), peakOf(out.right));
  if (peak > TRUE_PEAK_CEILING) {
    applyGainStereo(out, TRUE_PEAK_CEILING / peak);
  }
  // Head/tail micro-fades, same as the master agent (5 ms / 50 ms).
  const n = Math.min(out.left.length, out.right.length);
  const fin = Math.min(Math.floor(sr * 0.005), Math.floor(n / 2));
  const fout = Math.min(Math.floor(sr * 0.05), Math.floor(n / 2));
  for (let i = 0; i < fin; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / fin);
    out.left[i] = (out.left[i] || 0) * g;
    out.right[i] = (out.right[i] || 0) * g;
  }
  for (let i = 0; i < fout; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / fout);
    const j = n - 1 - i;
    out.left[j] = (out.left[j] || 0) * g;
    out.right[j] = (out.right[j] || 0) * g;
  }

  return out;
}
