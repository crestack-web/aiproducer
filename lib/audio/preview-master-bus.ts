/**
 * Console preview master bus — what you hear while mixing approximates what
 * Produce delivers.
 *
 * Before this module every track FX graph summed straight into
 * ctx.destination: no glue, no master EQ, no loudness, no limiter, and the
 * beat padded down under vocals. Produce then added mix glue, the mastering
 * agent (mono low end, presence/air, bus glue) and genre-LUFS loudness to a
 * −1 dBTP ceiling — a different song from the one the user approved.
 *
 * This bus mirrors the shared Produce master (lib/ap-engine/master/
 * master-bus.ts + agent-core.ts, style 0.75, vocalSit "forward", AP_TONE_V2 /
 * AP_GLUE_V2 defaults) with cheap WebAudio nodes:
 *
 *   input ─┬─ mono-low-end (<130 Hz side removed) → 28 Hz HPF → master EQ
 *          │  (presence 3 kHz, upper 5.2 kHz, air shelf) → glue compressor
 *          │  → loudness makeup → limiter (−1 dB ceiling) → master out ─┐
 *          └─ loudness makeup → safety limiter → raw out ───────────────┤
 *                                                                        ↓
 *                                                                  destination
 *
 * A/B is loudness-matched by construction: Raw gets the SAME makeup gain as
 * Master, so toggling compares tone/glue, not "louder sounds better". Raw
 * keeps only a safety limiter at the same ceiling so a matched-loudness raw
 * mix cannot clip the device; it has no EQ, glue or mono-low-end.
 *
 * Loudness: a pair of analysers taps the (pre-makeup) input 4×/s while
 * playing; makeup slews slowly toward the genre LUFS target Produce uses
 * (resolveMasterTargetLufs), bounded and peak-capped like
 * masterToLoudnessTarget (limiter GR cap). This is an approximation — no
 * K-weighting, no lookahead true-peak detection, no analysis-conditional EQ
 * (mud/harsh cuts), no saturation, and none of Produce's restoration /
 * pitch / space / carve. It is a preview of the master stage only; it never
 * touches Produce or export audio, which keep using applyMasterBus.
 *
 * CPU: ~20 gain/filter/compressor nodes total, analysers only sampled while
 * playing. dispose() disconnects everything and stops the timer.
 */
import {
  MASTER_CEILING_DBTP,
  resolveMasterTargetLufs,
} from "@/lib/ap-engine/master/master-loudness";
import { compressorMakeupCompensation } from "@/lib/audio/live-track-fx";

export type PreviewMasterMode = "master" | "raw";

export type PreviewEqBand = {
  type: BiquadFilterType;
  frequencyHz: number;
  q: number;
  gainDb: number;
};

export type PreviewMasterParams = {
  /** Genre integrated-LUFS target, same resolver Produce/export use. */
  targetLufs: number;
  /** Limiter ceiling (dBFS sample peak; Produce is −1 dBTP true peak). */
  ceilingDb: number;
  /** Side channel high-passed here — mono low end, as in the agent. */
  monoLowEndHz: number;
  highPassHz: number;
  eq: PreviewEqBand[];
  glue: {
    thresholdDb: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
    kneeDb: number;
    makeupDb: number;
  };
  limiter: { thresholdDb: number; ratio: number; attackMs: number; releaseMs: number; kneeDb: number };
  /** Makeup bounds: never turn a quiet mix up without limit, never bury a hot one. */
  minMakeupDb: number;
  maxMakeupDb: number;
  /** Produce caps limiter gain reduction on typical peaks (6 dB); makeup respects it. */
  maxLimiterGrDb: number;
  /** Starting makeup before the first measurement (~beat pad + headroom). */
  initialMakeupDb: number;
};

function clamp(n: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, n));
}

/**
 * Preview parameters for a project. EQ/glue values are the mastering agent's
 * unconditional moves at its Produce defaults (style 0.75, forward vocals):
 * presence 0.6·(0.75+0.75·0.55)≈0.7 dB @3 kHz, upper bell ≈0.16 dB @5.2 kHz,
 * air shelves 0.575 @10 kHz + 0.41 @11 kHz combined into one ≈0.9 dB shelf.
 * The agent's two glue stages (mix glue −10 dB/1.35:1/45 ms and bus glue
 * ≈−15.5 dB/1.4:1, tempo-scaled attack/release, +0.6 dB makeup) collapse
 * into one compressor between them; WebAudio has no detector high-pass, so
 * threshold/ratio stay gentle to avoid kick pumping the vocal.
 */
export function previewMasterParams(opts?: {
  genre?: string | null;
  bpm?: number | null;
}): PreviewMasterParams {
  const bpm =
    typeof opts?.bpm === "number" && Number.isFinite(opts.bpm) && opts.bpm > 0
      ? clamp(opts.bpm, 50, 220)
      : 96;
  const beatMs = 60000 / bpm;
  return {
    targetLufs: resolveMasterTargetLufs({ genre: opts?.genre ?? null }),
    ceilingDb: MASTER_CEILING_DBTP,
    monoLowEndHz: 130,
    highPassHz: 28,
    eq: [
      { type: "peaking", frequencyHz: 3000, q: 1.05, gainDb: 0.7 },
      { type: "peaking", frequencyHz: 5200, q: 1.2, gainDb: 0.16 },
      { type: "highshelf", frequencyHz: 10500, q: 0.7, gainDb: 0.9 },
    ],
    glue: {
      thresholdDb: -13,
      ratio: 1.4,
      attackMs: clamp(beatMs * 0.05, 25, 40),
      releaseMs: clamp(beatMs * 0.35, 160, 280),
      kneeDb: 12,
      makeupDb: 0.6,
    },
    limiter: {
      thresholdDb: MASTER_CEILING_DBTP,
      ratio: 20,
      attackMs: 1,
      releaseMs: 120,
      kneeDb: 0,
    },
    minMakeupDb: -4,
    maxMakeupDb: 10,
    maxLimiterGrDb: 6,
    initialMakeupDb: 2,
  };
}

/**
 * Approximate integrated loudness from per-channel mean squares (BS.1770
 * channel sum + −0.691 offset, without K-weighting). Bass-heavy material
 * reads slightly loud, so makeup errs quiet rather than hot.
 */
export function approxLufsFromMeanSquares(msLeft: number, msRight: number): number {
  const sum = Math.max(0, msLeft) + Math.max(0, msRight);
  if (!(sum > 0)) return -120;
  return -0.691 + 10 * Math.log10(sum);
}

/**
 * Next makeup gain (dB) given the measured pre-makeup input loudness.
 * Absolute (not incremental) so it cannot run away: desired = target −
 * measured, bounded to [min, max] and peak-capped so typical peaks need no
 * more than maxLimiterGrDb of limiting (same rule as Produce). Slews at most
 * maxStepDb per update and holds inside a ±0.3 LU deadband, so A/B stays
 * matched and the level does not pump between sections. Silence / very quiet
 * passages (below the gate) hold the current makeup.
 */
export function nextMakeupDb(args: {
  currentDb: number;
  measuredInputLufs: number;
  peakDb: number;
  params: PreviewMasterParams;
  maxStepDb?: number;
}): number {
  const { params } = args;
  if (!Number.isFinite(args.measuredInputLufs) || args.measuredInputLufs < -50) {
    return args.currentDb;
  }
  let desired = clamp(
    params.targetLufs - args.measuredInputLufs,
    params.minMakeupDb,
    params.maxMakeupDb
  );
  if (Number.isFinite(args.peakDb) && args.peakDb > -60) {
    const peakCap = params.ceilingDb + params.maxLimiterGrDb - args.peakDb;
    desired = Math.min(desired, Math.max(params.minMakeupDb, peakCap));
  }
  if (Math.abs(desired - args.currentDb) < 0.3) return args.currentDb;
  const step = clamp(args.maxStepDb ?? 0.5, 0.05, 3);
  return args.currentDb + clamp(desired - args.currentDb, -step, step);
}

export type PreviewMasterBus = {
  /** Sum point: connect every track graph output here instead of destination. */
  input: AudioNode;
  setMode: (mode: PreviewMasterMode) => void;
  getMode: () => PreviewMasterMode;
  /** Re-resolve genre/tempo params (EQ/glue/limiter/target) without rebuilding. */
  updateParams: (opts: { genre?: string | null; bpm?: number | null }) => void;
  /** Sample input loudness and slew makeup. Call on play; stop on pause. */
  startLoudnessTracking: () => void;
  stopLoudnessTracking: () => void;
  getMakeupDb: () => number;
  getParams: () => PreviewMasterParams;
  dispose: () => void;
};

const LOUDNESS_TICK_MS = 250;
/** EMA weight per tick for measured loudness (~2 s time constant). */
const LOUDNESS_EMA_ALPHA = 0.12;

export function createPreviewMasterBus(
  ctx: AudioContext,
  opts?: { genre?: string | null; bpm?: number | null; mode?: PreviewMasterMode }
): PreviewMasterBus {
  let params = previewMasterParams(opts);
  let mode: PreviewMasterMode = opts?.mode ?? "master";
  let makeupDb = params.initialMakeupDb;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let emaLufs: number | null = null;
  let peakDbHold = -120;

  const nodes: AudioNode[] = [];
  const gain = (v: number) => {
    const g = ctx.createGain();
    g.gain.value = v;
    nodes.push(g);
    return g;
  };
  const filter = (type: BiquadFilterType, freq: number, q: number, gainDb = 0) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.gain.value = gainDb;
    nodes.push(f);
    return f;
  };
  const compressor = (p: {
    thresholdDb: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
    kneeDb: number;
  }) => {
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = p.thresholdDb;
    c.ratio.value = p.ratio;
    c.attack.value = p.attackMs / 1000;
    c.release.value = p.releaseMs / 1000;
    c.knee.value = p.kneeDb;
    nodes.push(c);
    return c;
  };

  const input = gain(1);

  // —— Loudness tap (pre-makeup, sink only) ——
  const tapSplit = ctx.createChannelSplitter(2);
  nodes.push(tapSplit);
  const analyserL = ctx.createAnalyser();
  const analyserR = ctx.createAnalyser();
  for (const a of [analyserL, analyserR]) {
    a.fftSize = 2048;
    a.smoothingTimeConstant = 0;
    nodes.push(a);
  }
  input.connect(tapSplit);
  tapSplit.connect(analyserL, 0);
  tapSplit.connect(analyserR, 1);

  // —— Master chain ——
  // Mono low end: L' = mid + HP(side), R' = mid − HP(side).
  const msSplit = ctx.createChannelSplitter(2);
  nodes.push(msSplit);
  const midL = gain(0.5);
  const midR = gain(0.5);
  const sideL = gain(0.5);
  const sideR = gain(-0.5);
  const sideHp = filter("highpass", params.monoLowEndHz, 0.707);
  const outL = gain(1);
  const outR = gain(1);
  const outNeg = gain(-1);
  const merge = ctx.createChannelMerger(2);
  nodes.push(merge);
  input.connect(msSplit);
  msSplit.connect(midL, 0);
  msSplit.connect(midR, 1);
  msSplit.connect(sideL, 0);
  msSplit.connect(sideR, 1);
  midL.connect(outL);
  midR.connect(outL);
  midL.connect(outR);
  midR.connect(outR);
  sideL.connect(sideHp);
  sideR.connect(sideHp);
  sideHp.connect(outL);
  sideHp.connect(outNeg);
  outNeg.connect(outR);
  outL.connect(merge, 0, 0);
  outR.connect(merge, 0, 1);

  const hpf = filter("highpass", params.highPassHz, 0.707);
  merge.connect(hpf);
  let tail: AudioNode = hpf;
  const eqNodes = params.eq.map((band) => {
    const f = filter(band.type, band.frequencyHz, band.q, band.gainDb);
    tail.connect(f);
    tail = f;
    return f;
  });

  const glue = compressor(params.glue);
  // Cancel WebAudio's automatic makeup; apply Produce's explicit makeup only.
  const glueOut = gain(
    Math.pow(10, params.glue.makeupDb / 20) *
      compressorMakeupCompensation(params.glue.thresholdDb, params.glue.ratio)
  );
  tail.connect(glue);
  glue.connect(glueOut);

  const masterMakeup = gain(Math.pow(10, makeupDb / 20));
  const masterLimiter = compressor(params.limiter);
  const masterLimiterOut = gain(
    compressorMakeupCompensation(params.limiter.thresholdDb, params.limiter.ratio)
  );
  const masterOut = gain(mode === "master" ? 1 : 0);
  glueOut.connect(masterMakeup);
  masterMakeup.connect(masterLimiter);
  masterLimiter.connect(masterLimiterOut);
  masterLimiterOut.connect(masterOut);
  masterOut.connect(ctx.destination);

  // —— Raw chain: same makeup (loudness-matched A/B) + safety limiter only ——
  const rawMakeup = gain(Math.pow(10, makeupDb / 20));
  const rawLimiter = compressor(params.limiter);
  const rawLimiterOut = gain(
    compressorMakeupCompensation(params.limiter.thresholdDb, params.limiter.ratio)
  );
  const rawOut = gain(mode === "raw" ? 1 : 0);
  input.connect(rawMakeup);
  rawMakeup.connect(rawLimiter);
  rawLimiter.connect(rawLimiterOut);
  rawLimiterOut.connect(rawOut);
  rawOut.connect(ctx.destination);

  function applyMakeup() {
    const lin = Math.pow(10, makeupDb / 20);
    const now = ctx.currentTime;
    for (const g of [masterMakeup, rawMakeup]) {
      try {
        g.gain.setTargetAtTime(lin, now, 0.08);
      } catch {
        g.gain.value = lin;
      }
    }
  }

  function setMode(next: PreviewMasterMode) {
    if (disposed || next === mode) {
      mode = next;
      return;
    }
    mode = next;
    const now = ctx.currentTime;
    // Short crossfade: instant A/B without a click.
    for (const [g, on] of [
      [masterOut, mode === "master"],
      [rawOut, mode === "raw"],
    ] as const) {
      try {
        g.gain.cancelScheduledValues(now);
        g.gain.setTargetAtTime(on ? 1 : 0, now, 0.015);
      } catch {
        g.gain.value = on ? 1 : 0;
      }
    }
  }

  function updateParams(next: { genre?: string | null; bpm?: number | null }) {
    if (disposed) return;
    params = previewMasterParams(next);
    try {
      sideHp.frequency.setTargetAtTime(params.monoLowEndHz, ctx.currentTime, 0.05);
      hpf.frequency.setTargetAtTime(params.highPassHz, ctx.currentTime, 0.05);
      eqNodes.forEach((f, i) => {
        const band = params.eq[i];
        if (!band) return;
        f.frequency.setTargetAtTime(band.frequencyHz, ctx.currentTime, 0.05);
        f.gain.setTargetAtTime(band.gainDb, ctx.currentTime, 0.05);
      });
      glue.threshold.setTargetAtTime(params.glue.thresholdDb, ctx.currentTime, 0.05);
      glue.ratio.setTargetAtTime(params.glue.ratio, ctx.currentTime, 0.05);
      glue.attack.setTargetAtTime(params.glue.attackMs / 1000, ctx.currentTime, 0.05);
      glue.release.setTargetAtTime(params.glue.releaseMs / 1000, ctx.currentTime, 0.05);
      glueOut.gain.setTargetAtTime(
        Math.pow(10, params.glue.makeupDb / 20) *
          compressorMakeupCompensation(params.glue.thresholdDb, params.glue.ratio),
        ctx.currentTime,
        0.05
      );
      for (const lim of [masterLimiter, rawLimiter]) {
        lim.threshold.setTargetAtTime(params.limiter.thresholdDb, ctx.currentTime, 0.05);
        lim.release.setTargetAtTime(params.limiter.releaseMs / 1000, ctx.currentTime, 0.05);
      }
    } catch {
      /* params still apply to loudness math below */
    }
  }

  const bufL = new Float32Array(analyserL.fftSize);
  const bufR = new Float32Array(analyserR.fftSize);
  function loudnessTick() {
    if (disposed || ctx.state !== "running") return;
    let msL = 0;
    let msR = 0;
    let peak = 0;
    try {
      analyserL.getFloatTimeDomainData(bufL);
      analyserR.getFloatTimeDomainData(bufR);
    } catch {
      return;
    }
    for (let i = 0; i < bufL.length; i++) {
      const l = bufL[i] || 0;
      const r = bufR[i] || 0;
      msL += l * l;
      msR += r * r;
      const p = Math.max(Math.abs(l), Math.abs(r));
      if (p > peak) peak = p;
    }
    msL /= bufL.length;
    msR /= bufR.length;
    const measured = approxLufsFromMeanSquares(msL, msR);
    if (measured < -50) return; // silence/intro: hold makeup, keep EMA clean
    emaLufs =
      emaLufs === null ? measured : emaLufs + LOUDNESS_EMA_ALPHA * (measured - emaLufs);
    const peakDb = peak > 1e-6 ? 20 * Math.log10(peak) : -120;
    // Peak hold decays slowly so one transient does not pin makeup down.
    peakDbHold = Math.max(peakDb, peakDbHold - 0.25);
    const next = nextMakeupDb({
      currentDb: makeupDb,
      measuredInputLufs: emaLufs,
      peakDb: peakDbHold,
      params,
    });
    if (next !== makeupDb) {
      makeupDb = next;
      applyMakeup();
    }
  }

  return {
    input,
    setMode,
    getMode: () => mode,
    updateParams,
    startLoudnessTracking: () => {
      if (disposed || timer !== null) return;
      timer = setInterval(loudnessTick, LOUDNESS_TICK_MS);
    },
    stopLoudnessTracking: () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    getMakeupDb: () => makeupDb,
    getParams: () => params,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          /* already disconnected */
        }
      }
      nodes.length = 0;
    },
  };
}
