/**
 * AP SPACE send/return buses.
 *
 * Each vocal layer keeps its DRY processed signal untouched; it only contributes
 * send amounts to three shared buses that are rendered once per song:
 *  - PLATE  (~1.0 s, short pre-delay, HPF 300 Hz / LPF 9 kHz on the return)
 *  - HALL   (~2.2 s, ~40 ms pre-delay, HPF 350 Hz / LPF 8 kHz on the return)
 *  - DELAY  (filtered tempo ping-pong, HPF 300 Hz / LPF 5 kHz)
 * Returns are WET ONLY and are summed into the vocal bus once.
 * Pure TypeScript, O(n) per bus.
 */
import { applyBiquadInPlace } from "../dsp";
import type { PcmStereo } from "../types";
import type { VocalSpaceDecision } from "./decide";

export type SpaceSends = {
  /** Plate send level (same scale as the legacy per-layer `shortWet`). */
  plate: number;
  /** Hall send level (same scale as the legacy per-layer `longWet`). */
  hall: number;
  /** Delay send level (same scale as the legacy addDelayStereo send). */
  delay: number;
  /** Delay time the legacy per-layer path would have used. */
  delayMs: number;
};

export type ReverbBusOptions = {
  decaySec: number;
  preDelayMs: number;
  hpHz: number;
  lpHz: number;
  /** Comb damping 0..0.7 (higher = darker tail). */
  damp?: number;
};

export const PLATE_BUS: Omit<ReverbBusOptions, "preDelayMs"> = {
  decaySec: 1.0,
  hpHz: 300,
  lpHz: 9000,
  damp: 0.3,
};

export const HALL_BUS: ReverbBusOptions = {
  decaySec: 2.2,
  preDelayMs: 40,
  hpHz: 350,
  lpHz: 8000,
  damp: 0.4,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Plate pre-delay: tempo-based 1/64 note clamped to 20–30 ms (25 ms without bpm). */
export function platePreDelayMs(bpm?: number | null): number {
  if (typeof bpm === "number" && Number.isFinite(bpm) && bpm > 40 && bpm < 240) {
    return clamp(60000 / bpm / 16, 20, 30);
  }
  return 25;
}

/**
 * Map the existing space decision onto bus send levels so the overall wetness is
 * close to the legacy per-layer path (which scaled the wet part by 1 - dryKeep*0.85).
 * Intimate = mostly plate with only a little hall bleed.
 */
export function spaceSendsFromDecision(decision: VocalSpaceDecision): SpaceSends {
  const p = decision.plan;
  const dryKeep =
    decision.character === "intimate" ? 0.72 : decision.character === "present" ? 0.55 : 0.42;
  const k = 1 - dryKeep * 0.85;
  let plate = p.shortWet > 0.02 ? p.shortWet * k : 0;
  let hall = p.longWet > 0.02 ? p.longWet * k : 0;
  if (decision.character === "intimate") {
    hall = clamp(Math.max(hall, plate * 0.1), 0, plate * 0.2);
  }
  plate = clamp(plate, 0, 0.35);
  hall = clamp(hall, 0, 0.35);
  const delay = p.delayWet > 0.02 ? clamp(Math.min(0.25, p.delayWet * 1.6) * k, 0, 0.25) : 0;
  const delayMs = Number.isFinite(p.delayMs) && p.delayMs > 0 ? p.delayMs : 312;
  return { plate, hall, delay, delayMs };
}

const COMB_TUNING = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING = [556, 441, 341, 225];
const STEREO_SPREAD = 23;

/**
 * Wet-only Freeverb-style reverb of a mono send. The comb feedback is derived from
 * the requested decay (RT60) per comb length. The return is energy-normalised to the
 * send (x0.7, same convention as dsp.addReverbStereo) so send levels keep their meaning.
 */
export function renderReverbReturn(
  send: Float32Array,
  sampleRate: number,
  opts: ReverbBusOptions
): { left: Float32Array; right: Float32Array } | null {
  const n = send.length;
  const sr = sampleRate;
  if (n < 16 || !(sr > 0)) return null;
  let sendE = 0;
  for (let i = 0; i < n; i++) {
    const x = send[i] || 0;
    sendE += x * x;
  }
  if (sendE < 1e-12) return null;

  const pre = Math.max(0, Math.round((opts.preDelayMs / 1000) * sr));
  const decay = clamp(opts.decaySec, 0.2, 6);
  const damp = clamp(opts.damp ?? 0.35, 0, 0.7);
  const scale = sr / 44100;

  const input = new Float32Array(n);
  for (let i = pre; i < n; i++) input[i] = send[i - pre] || 0;
  applyBiquadInPlace(input, "highpass", opts.hpHz, sr, 0, 0.7);
  applyBiquadInPlace(input, "lowpass", opts.lpHz, sr, 0, 0.7);

  const runSide = (offset: number): Float32Array => {
    const out = new Float32Array(n);
    for (const t of COMB_TUNING) {
      const len = Math.max(1, Math.round((t + offset) * scale));
      const fb = Math.pow(10, (-3 * len) / (decay * sr));
      const line = new Float32Array(len);
      let idx = 0;
      let store = 0;
      for (let i = 0; i < n; i++) {
        const y = line[idx] || 0;
        store = y * (1 - damp) + store * damp;
        line[idx] = (input[i] || 0) * 0.015 + store * fb;
        out[i] += y;
        idx = idx + 1 === len ? 0 : idx + 1;
      }
    }
    for (const t of ALLPASS_TUNING) {
      const len = Math.max(1, Math.round((t + offset) * scale));
      const line = new Float32Array(len);
      let idx = 0;
      for (let i = 0; i < n; i++) {
        const bufout = line[idx] || 0;
        const x = out[i] || 0;
        out[i] = -x + bufout;
        line[idx] = x + bufout * 0.5;
        idx = idx + 1 === len ? 0 : idx + 1;
      }
    }
    // Return filtering (HPF + LPF) so tails never muddy or fizz the bed
    applyBiquadInPlace(out, "highpass", opts.hpHz, sr, 0, 0.7);
    applyBiquadInPlace(out, "lowpass", opts.lpHz, sr, 0, 0.7);
    return out;
  };
  const left = runSide(0);
  const right = runSide(STEREO_SPREAD);

  let wetE = 0;
  for (let i = 0; i < n; i++) {
    const m = 0.5 * ((left[i] || 0) + (right[i] || 0));
    wetE += m * m;
  }
  if (wetE < 1e-12) return null;
  const norm = Math.sqrt(sendE / wetE) * 0.7;
  for (let i = 0; i < n; i++) {
    left[i] = (left[i] || 0) * norm;
    right[i] = (right[i] || 0) * norm;
  }
  return { left, right };
}

/**
 * Wet-only filtered ping-pong delay of a mono send (same voicing as dsp.addDelayStereo:
 * HPF 300 Hz / LPF 5 kHz, feedback 0.32, echoes at 0.5 x send).
 */
export function renderDelayReturn(
  send: Float32Array,
  sampleRate: number,
  delayMs: number,
  feedback = 0.32
): { left: Float32Array; right: Float32Array } | null {
  const n = send.length;
  const sr = sampleRate;
  if (n < 16 || !(sr > 0)) return null;
  const d = Math.max(1, Math.floor((clamp(delayMs, 20, 2000) / 1000) * sr));
  if (n <= d) return null;
  const input = new Float32Array(send);
  applyBiquadInPlace(input, "highpass", 300, sr, 0, 0.7);
  applyBiquadInPlace(input, "lowpass", 5000, sr, 0, 0.7);
  const fb = clamp(feedback, 0, 0.6);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = d; i < n; i++) {
    const j = i - d;
    left[i] = (input[j] || 0) + (right[j] || 0) * fb;
    right[i] = left[j] || 0;
  }
  for (let i = 0; i < n; i++) {
    left[i] = (left[i] || 0) * 0.5;
    right[i] = (right[i] || 0) * 0.5;
  }
  return { left, right };
}

export type SpaceBusSendBuffers = {
  plate: Float32Array | null;
  hall: Float32Array | null;
  delay: Float32Array | null;
};

export type SpaceBusReport = {
  plate: boolean;
  hall: boolean;
  delay: boolean;
  platePreDelayMs: number;
  delayMs: number;
  errors: string[];
};

/**
 * Render each bus return (wet only) and ADD it into `target` (the summed dry vocal bus).
 * Each bus is independent: a failure in one leaves the others (and the dry) intact.
 */
export function addSpaceBusReturns(
  target: PcmStereo,
  sends: SpaceBusSendBuffers,
  opts: { bpm?: number | null; delayMs: number }
): SpaceBusReport {
  const sr = target.sampleRate;
  const n = Math.min(target.left.length, target.right.length);
  const report: SpaceBusReport = {
    plate: false,
    hall: false,
    delay: false,
    platePreDelayMs: platePreDelayMs(opts.bpm ?? null),
    delayMs: opts.delayMs,
    errors: [],
  };
  const addInto = (ret: { left: Float32Array; right: Float32Array } | null): boolean => {
    if (!ret) return false;
    const m = Math.min(n, ret.left.length, ret.right.length);
    for (let i = 0; i < m; i++) {
      target.left[i] = (target.left[i] || 0) + (ret.left[i] || 0);
      target.right[i] = (target.right[i] || 0) + (ret.right[i] || 0);
    }
    return true;
  };
  if (sends.plate) {
    try {
      report.plate = addInto(
        renderReverbReturn(sends.plate, sr, { ...PLATE_BUS, preDelayMs: report.platePreDelayMs })
      );
    } catch (e) {
      report.errors.push(`plate:${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (sends.hall) {
    try {
      report.hall = addInto(renderReverbReturn(sends.hall, sr, HALL_BUS));
    } catch (e) {
      report.errors.push(`hall:${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (sends.delay) {
    try {
      report.delay = addInto(renderDelayReturn(sends.delay, sr, opts.delayMs));
    } catch (e) {
      report.errors.push(`delay:${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return report;
}
