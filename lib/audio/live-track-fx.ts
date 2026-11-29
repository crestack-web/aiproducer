/**
 * Live Web Audio Track FX graph — parameter ranges match TrackFx / applyConsoleTrackFx.
 *
 * Capability honesty:
 * - Full live: gain, pan, HPF, LPF, EQ, air, compress, delay, slap, multi-tap space
 * - Approximate live: saturation (WaveShaper), de-ess (static HF peak cut),
 *   plate (extra multi-tap), chorus/doubler (LFO delay), limiter (soft-clip + compressor),
 *   width (stereo pan spread proxy, NOT true mid/side)
 * - Live buffer preprocess (startPlayback): gate, noiseReduce
 * - Produce-only (ignored in live apply): rotor*, spring*
 */

export type LiveFxParams = {
  gainDb: number;
  pan: number;
  eqLowDb: number;
  eqMidDb: number;
  eqHighDb: number;
  air: number;
  compress: number;
  saturation: number;
  /** Distortion editor — mode 0 Soft … 5 Crush */
  satMode: number;
  satTilt: number;
  satBias: number;
  satMix: number;
  satCutoff: number;
  satOut: number;
  reverb: number;
  delay: number;
  plateReverb: number;
  slapDelay: number;
  width: number;
  deEss: number;
  highPassHz: number;
  lowPassHz: number;
  telephone: number;
  chorus: number;
  doubler: number;
  limiter: number;
  /** Produce-only — ignored in live graph */
  gate: number;
  noiseReduce: number;
  /** Produce/Export — close gaps between phrases */
  phraseCleanup: number;
  voiceChanger: number;
  voicePitchSemis: number;
  voiceCharacter: number;
  // —— Detailed editor params (0 / unset = use the simple amount mapping) ——
  /** Compressor threshold dB (-60…0); 0 = derive from `compress` */
  compThreshDb: number;
  /** Compressor ratio (1…20); 0 = derive from `compress` */
  compRatio: number;
  compKneeDb: number;
  compAttackMs: number;
  compReleaseMs: number;
  compMakeupDb: number;
  /** Reverb decay 0–1 (tail length); 0 = default */
  revDecay: number;
  /** Reverb damping 0–1 (darker tail) */
  revDamping: number;
  revPreDelayMs: number;
  revLowCutHz: number;
  revHighCutHz: number;
  /** Delay time ms (20…1200); 0 = default 280 ms */
  delayTimeMs: number;
  /** Delay feedback 0–0.9; 0 = default */
  delayFeedback: number;
  /** EQ band frequencies / Q; 0 = defaults (200 Hz, 1.2 kHz Q 0.9, 5 kHz) */
  eqLowFreq: number;
  eqMidFreq: number;
  eqMidQ: number;
  eqHighFreq: number;
};

export type LiveFxCapability =
  | "live"
  | "approximate"
  | "produce_only"
  | "unsupported";

/** UI / API capability map — do not claim stronger processing than implemented */
export const LIVE_FX_CAPABILITY: Record<string, LiveFxCapability> = {
  gainDb: "live",
  pan: "live",
  highPassHz: "live",
  lowPassHz: "live",
  telephone: "live",
  eqLowDb: "live",
  eqMidDb: "live",
  eqHighDb: "live",
  air: "live",
  compress: "live",
  delay: "live",
  slapDelay: "live",
  reverb: "approximate", // multi-tap, not IR
  plateReverb: "approximate", // denser multi-tap, not plate IR
  saturation: "approximate", // WaveShaper drive
  deEss: "approximate", // static HF attenuation, not dynamic de-esser
  chorus: "approximate",
  doubler: "approximate",
  limiter: "approximate", // soft-clip + compressor, not brick-wall look-ahead
  width: "approximate", // stereo balance proxy, not M/S
  gate: "live",
  noiseReduce: "live",
  phraseCleanup: "produce_only",
  voiceChanger: "produce_only",
  voicePitchSemis: "produce_only",
  voiceCharacter: "produce_only",
  rotorMix: "produce_only",
  rotorSpeed: "produce_only",
  rotorDepth: "produce_only",
  rotorWarmth: "produce_only",
  rotorFast: "produce_only",
  springMix: "produce_only",
  springDelay: "produce_only",
  springTension: "produce_only",
  springDamp: "produce_only",
  springMod: "produce_only",
};

export type LiveFxHandles = {
  input: AudioNode;
  output: AudioNode;
  gain: GainNode;
  pan: StereoPannerNode;
  apply: (fx: LiveFxParams, audible: boolean, atTime?: number) => void;
  dispose: () => void;
};

function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n));
}

/** Soft-clip waveshaper curve for genuine nonlinear saturation.
 * Returns ArrayBuffer-backed curve so WaveShaperNode.curve typechecks under TS 5.x DOM.
 */
/**
 * Distortion transfer curves — Soft / Hard / Fold / Asym / Sine / Crush.
 * amount = drive 0–1; mode 0–5; tilt/bias shape the transfer.
 */
function makeSatCurve(
  amount: number,
  mode = 0,
  tilt = 0,
  bias = 0
): Float32Array<ArrayBuffer> {
  const n = 256;
  const curve = new Float32Array(new ArrayBuffer(n * 4)) as Float32Array<ArrayBuffer>;
  const a = Math.max(0, Math.min(1, amount));
  const m = Math.max(0, Math.min(5, Math.round(mode)));
  const t = Math.max(-1, Math.min(1, tilt));
  const b = Math.max(-1, Math.min(1, bias));
  const drive = 1 + a * 14;
  for (let i = 0; i < n; i++) {
    let x = (i * 2) / (n - 1) - 1;
    // Linear when off — critical so clean tracks are not distorted
    if (a < 0.02) {
      curve[i] = x;
      continue;
    }
    // Tilt: HF-ish emphasis on positive half (simple polarity weight)
    x = x + t * 0.25 * x * x * Math.sign(x || 1);
    x = x + b * 0.35;
    let y: number;
    switch (m) {
      case 1: // Hard
        y = Math.max(-1, Math.min(1, x * drive));
        break;
      case 2: // Fold
        y = Math.sin(x * drive * Math.PI * 0.5);
        break;
      case 3: // Asym
        y = x >= 0 ? Math.tanh(x * drive) : Math.tanh(x * drive * 0.55);
        break;
      case 4: // Sine
        y = Math.sin(x * Math.PI * (0.5 + a * 1.2));
        break;
      case 5: // Crush (bitcrush-ish quantize)
        {
          const steps = Math.max(2, Math.round(16 - a * 12));
          const crushed = Math.round(x * steps) / steps;
          y = Math.tanh(crushed * drive);
        }
        break;
      default: // Soft
        y = Math.tanh(x * drive);
        break;
    }
    curve[i] = Math.max(-1, Math.min(1, y));
  }
  return curve;
}

/**
 * Graph order (matches Produce intent):
 * HPF → LPF → EQ → air → static HF cut → WaveShaper sat → compressor
 * → dry + delay + slap + multi-tap space + chorus → width → soft limit → gain → pan
 */
export function createLiveTrackFxGraph(
  ctx: AudioContext | OfflineAudioContext
): LiveFxHandles {
  const hpf = ctx.createBiquadFilter();
  hpf.type = "highpass";
  hpf.frequency.value = 20;
  hpf.Q.value = 0.7;

  const lpf = ctx.createBiquadFilter();
  lpf.type = "lowpass";
  lpf.frequency.value = 18000;
  lpf.Q.value = 0.7;

  const low = ctx.createBiquadFilter();
  low.type = "lowshelf";
  low.frequency.value = 200;
  const mid = ctx.createBiquadFilter();
  mid.type = "peaking";
  mid.frequency.value = 1200;
  mid.Q.value = 0.9;
  const high = ctx.createBiquadFilter();
  high.type = "highshelf";
  high.frequency.value = 5000;
  const airF = ctx.createBiquadFilter();
  airF.type = "highshelf";
  airF.frequency.value = 10000;

  // Static HF attenuation (labeled approximate de-ess — not dynamic)
  const deess = ctx.createBiquadFilter();
  deess.type = "peaking";
  deess.frequency.value = 6500;
  deess.Q.value = 2.2;
  deess.gain.value = 0;

  const shaper = ctx.createWaveShaper();
  shaper.curve = makeSatCurve(0);
  shaper.oversample = "2x";
  const satDrive = ctx.createGain();
  satDrive.gain.value = 1;
  const satPost = ctx.createGain();
  satPost.gain.value = 1;

  const comp = ctx.createDynamicsCompressor();
  comp.knee.value = 10;
  comp.attack.value = 0.012;
  comp.release.value = 0.18;
  // Make-up gain after the compressor; feeds the dry path and every send
  const compOut = ctx.createGain();
  compOut.gain.value = 1;

  // Soft peak control (not look-ahead brickwall)
  const softLim = ctx.createWaveShaper();
  softLim.curve = makeSatCurve(0);
  softLim.oversample = "none";
  const limComp = ctx.createDynamicsCompressor();
  limComp.threshold.value = 0;
  limComp.ratio.value = 1;
  limComp.attack.value = 0.002;
  limComp.release.value = 0.08;
  limComp.knee.value = 0;

  const dry = ctx.createGain();
  dry.gain.value = 1;

  const delay = ctx.createDelay(1.2);
  delay.delayTime.value = 0.28;
  const delayGain = ctx.createGain();
  delayGain.gain.value = 0;
  const delayFb = ctx.createGain();
  delayFb.gain.value = 0;

  const slap = ctx.createDelay(0.2);
  slap.delayTime.value = 0.075;
  const slapGain = ctx.createGain();
  slapGain.gain.value = 0;

  const revGain = ctx.createGain();
  revGain.gain.value = 0;
  // Reverb send shaping: pre-delay, low cut, high cut (damping), tail feedback
  const revPre = ctx.createDelay(0.25);
  revPre.delayTime.value = 0;
  const revHp = ctx.createBiquadFilter();
  revHp.type = "highpass";
  revHp.frequency.value = 120;
  const revLp = ctx.createBiquadFilter();
  revLp.type = "lowpass";
  revLp.frequency.value = 9000;
  const revFb = ctx.createGain();
  revFb.gain.value = 0;
  const rev1 = ctx.createDelay(1.0);
  rev1.delayTime.value = 0.048;
  const rev2 = ctx.createDelay(1.0);
  rev2.delayTime.value = 0.113;
  const rev3 = ctx.createDelay(1.0);
  rev3.delayTime.value = 0.227;
  const plate = ctx.createDelay(1.0);
  plate.delayTime.value = 0.17;
  const plateGain = ctx.createGain();
  plateGain.gain.value = 0;

  const chDelay = ctx.createDelay(0.05);
  chDelay.delayTime.value = 0.016;
  const chGain = ctx.createGain();
  chGain.gain.value = 0;
  const chLfo = ctx.createOscillator();
  chLfo.type = "sine";
  chLfo.frequency.value = 0.75;
  const chLfoGain = ctx.createGain();
  chLfoGain.gain.value = 0.0035;
  chLfo.connect(chLfoGain);
  chLfoGain.connect(chDelay.delayTime);
  try {
    chLfo.start(0);
  } catch {
    /* already started */
  }

  // Width proxy: dual panners — NOT true mid/side
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(2);
  const widthL = ctx.createGain();
  const widthR = ctx.createGain();
  widthL.gain.value = 1;
  widthR.gain.value = 1;

  const gain = ctx.createGain();
  const pan = ctx.createStereoPanner();

  // Serial tone path
  hpf.connect(lpf);
  lpf.connect(low);
  low.connect(mid);
  mid.connect(high);
  high.connect(airF);
  airF.connect(deess);
  deess.connect(satDrive);
  satDrive.connect(shaper);
  shaper.connect(satPost);
  satPost.connect(comp);
  comp.connect(compOut);
  compOut.connect(dry);

  // Parallel sends
  compOut.connect(delay);
  delay.connect(delayGain);
  delay.connect(delayFb);
  delayFb.connect(delay);
  delayGain.connect(merge, 0, 0);
  delayGain.connect(merge, 0, 1);

  compOut.connect(slap);
  slap.connect(slapGain);
  slapGain.connect(merge, 0, 0);
  slapGain.connect(merge, 0, 1);

  compOut.connect(revPre);
  revPre.connect(revHp);
  revHp.connect(revLp);
  revLp.connect(rev1);
  rev1.connect(rev2);
  rev2.connect(rev3);
  rev3.connect(revFb);
  revFb.connect(rev1);
  rev1.connect(revGain);
  rev2.connect(revGain);
  rev3.connect(revGain);
  revGain.connect(merge, 0, 0);
  revGain.connect(merge, 0, 1);

  compOut.connect(plate);
  plate.connect(plateGain);
  plateGain.connect(merge, 0, 0);
  plateGain.connect(merge, 0, 1);

  compOut.connect(chDelay);
  chDelay.connect(chGain);
  chGain.connect(merge, 0, 0);
  chGain.connect(merge, 0, 1);

  // Dry into splitter for width proxy
  dry.connect(split);
  split.connect(widthL, 0);
  split.connect(widthR, 1);
  widthL.connect(merge, 0, 0);
  widthR.connect(merge, 0, 1);

  merge.connect(softLim);
  softLim.connect(limComp);
  limComp.connect(gain);
  gain.connect(pan);

  const nodes: AudioNode[] = [
    hpf,
    lpf,
    low,
    mid,
    high,
    airF,
    deess,
    satDrive,
    shaper,
    satPost,
    comp,
    compOut,
    revPre,
    revHp,
    revLp,
    revFb,
    dry,
    delay,
    delayGain,
    delayFb,
    slap,
    slapGain,
    rev1,
    rev2,
    rev3,
    revGain,
    plate,
    plateGain,
    chDelay,
    chGain,
    split,
    widthL,
    widthR,
    merge,
    softLim,
    limComp,
    gain,
    pan,
  ];

  /** Set AudioParam to an exact value without continuous re-ramp fighting. */
  function setParam(p: AudioParam, value: number, now: number, smooth = false, allowCancel = true) {
    const v = Number.isFinite(value) ? value : 0;
    try {
      if (allowCancel) p.cancelScheduledValues(now);
      if (smooth && allowCancel) {
        p.setTargetAtTime(v, now, 0.02);
      } else {
        p.setValueAtTime(v, now);
      }
    } catch {
      try {
        p.value = v;
      } catch {
        /* */
      }
    }
  }

  function apply(fx: LiveFxParams, audible: boolean, atTime?: number) {
    const now = typeof atTime === "number" && Number.isFinite(atTime) ? atTime : ctx.currentTime;
    const offlineSchedule = typeof atTime === "number" && Number.isFinite(atTime);
    const setP = (p: AudioParam, value: number, t: number, smooth = false) =>
      setParam(p, value, t, smooth, !offlineSchedule);

    // Sanitize
    const safe = (v: number, d = 0) =>
      typeof v === "number" && Number.isFinite(v) ? v : d;

    const hp =
      safe(fx.highPassHz) > 20 ? clamp(safe(fx.highPassHz), 20, 400) : 20;
    const tel = clamp(safe(fx.telephone), 0, 1);
    if (tel > 0.02) {
      setP(hpf.frequency, 400 + tel * 450, now);
      setP(lpf.frequency, 2500 + (1 - tel) * 3500, now);
    } else {
      setP(hpf.frequency, hp, now);
      const lp =
        safe(fx.lowPassHz) > 500
          ? clamp(safe(fx.lowPassHz), 800, 18000)
          : 18000;
      setP(lpf.frequency, lp, now);
    }

    setP(low.gain, clamp(safe(fx.eqLowDb), -12, 12), now);
    setP(mid.gain, clamp(safe(fx.eqMidDb), -12, 12), now);
    setP(high.gain, clamp(safe(fx.eqHighDb), -12, 12), now);
    setP(low.frequency, safe(fx.eqLowFreq) > 0 ? clamp(safe(fx.eqLowFreq), 30, 800) : 200, now);
    setP(mid.frequency, safe(fx.eqMidFreq) > 0 ? clamp(safe(fx.eqMidFreq), 150, 8000) : 1200, now);
    setP(mid.Q, safe(fx.eqMidQ) > 0 ? clamp(safe(fx.eqMidQ), 0.2, 8) : 0.9, now);
    setP(high.frequency, safe(fx.eqHighFreq) > 0 ? clamp(safe(fx.eqHighFreq), 1500, 16000) : 5000, now);
    setP(airF.gain, clamp(safe(fx.air) * 5.5, 0, 6), now);

    // Static HF cut — not dynamic de-ess
    setP(deess.gain, -14 * clamp(safe(fx.deEss), 0, 1), now);

    const satAmt = clamp(safe(fx.saturation), 0, 1);
    const satMode = safe(fx.satMode);
    const satTilt = safe(fx.satTilt);
    const satBias = safe(fx.satBias);
    const satMix =
      satAmt < 0.02
        ? 0
        : clamp(safe(fx.satMix) > 0.001 ? safe(fx.satMix) : 1, 0, 1);
    const satOut = clamp(safe(fx.satOut) > 0.001 ? safe(fx.satOut) : 0.7, 0, 1.5);
    try {
      shaper.curve = makeSatCurve(satAmt, satMode, satTilt, satBias);
    } catch {
      /* */
    }
    // Drive into shaper + wet/dry-ish makeup via satPost * satMix * satOut.
    // Off = unity pass-through. (satMix is 0 when saturation is off; multiplying the
    // serial path by it muted the whole track whenever distortion wasn't engaged.)
    if (satAmt < 0.02) {
      setP(satDrive.gain, 1, now);
      setP(satPost.gain, 1, now);
    } else {
      setP(satDrive.gain, 1 + satAmt * 0.9, now);
      setP(satPost.gain, (satMix * satOut) / (1 + satAmt * 0.45), now);
    }

    const cAmt = clamp(safe(fx.compress), 0, 1);
    if (cAmt > 0.02) {
      const th = safe(fx.compThreshDb) < 0 ? clamp(safe(fx.compThreshDb), -60, 0) : -12 - cAmt * 28;
      const ra = safe(fx.compRatio) >= 1 ? clamp(safe(fx.compRatio), 1, 20) : 1 + cAmt * 10;
      setP(comp.threshold, th, now);
      setP(comp.ratio, ra, now);
      setP(comp.knee, safe(fx.compKneeDb) > 0 ? clamp(safe(fx.compKneeDb), 0, 40) : 10, now);
      setP(comp.attack, safe(fx.compAttackMs) > 0 ? clamp(safe(fx.compAttackMs), 0.1, 200) / 1000 : 0.012, now);
      setP(comp.release, safe(fx.compReleaseMs) > 0 ? clamp(safe(fx.compReleaseMs), 10, 1000) / 1000 : 0.18, now);
      setP(compOut.gain, Math.pow(10, clamp(safe(fx.compMakeupDb), 0, 18) / 20), now);
    } else {
      setP(comp.threshold, 0, now);
      setP(comp.ratio, 1, now);
      setP(comp.knee, 0, now);
      setP(compOut.gain, 1, now);
    }

    const del = clamp(safe(fx.delay), 0, 1);
    setP(delayGain.gain, del * 0.42, now);
    setP(delay.delayTime, safe(fx.delayTimeMs) > 0 ? clamp(safe(fx.delayTimeMs), 20, 1200) / 1000 : 0.28, now);
    // Kill feedback hard when delay is off so tails don't stick across plays
    const fbAmt = safe(fx.delayFeedback) > 0 ? clamp(safe(fx.delayFeedback), 0, 0.9) : 0.2;
    setP(delayFb.gain, del > 0.02 ? fbAmt : 0, now);
    setP(slapGain.gain, clamp(safe(fx.slapDelay), 0, 1) * 0.32, now);
    const revAmt = clamp(safe(fx.reverb), 0, 1);
    setP(revGain.gain, revAmt * 0.32, now);
    // Tail: decay drives feedback round the taps (capped well below runaway)
    const decay = safe(fx.revDecay) > 0 ? clamp(safe(fx.revDecay), 0, 1) : 0.35;
    setP(revFb.gain, revAmt > 0.02 ? decay * 0.62 : 0, now);
    setP(revPre.delayTime, clamp(safe(fx.revPreDelayMs), 0, 250) / 1000, now);
    setP(revHp.frequency, safe(fx.revLowCutHz) > 0 ? clamp(safe(fx.revLowCutHz), 20, 1000) : 120, now);
    const hiCut = safe(fx.revHighCutHz) > 0 ? clamp(safe(fx.revHighCutHz), 1500, 18000) : 9000;
    const damp = clamp(safe(fx.revDamping), 0, 1);
    setP(revLp.frequency, hiCut * (1 - damp * 0.7), now);
    setP(plateGain.gain, clamp(safe(fx.plateReverb), 0, 1) * 0.38, now);

    const chAmt = Math.max(safe(fx.chorus), safe(fx.doubler) * 0.75);
    setP(chGain.gain, clamp(chAmt, 0, 1) * 0.32, now);
    setP(
      chLfo.frequency,
      safe(fx.doubler) > safe(fx.chorus) ? 0.32 : 0.85,
      now
    );

    // Soft limiter engagement
    const lim = clamp(safe(fx.limiter), 0, 1);
    setP(limComp.threshold, lim > 0.05 ? -2 - lim * 8 : 0, now);

    // Width proxy — neutral at 0 (no phantom gain)
    const w = clamp(safe(fx.width), 0, 1);
    setP(widthL.gain, 1 + w * 0.12, now);
    setP(widthR.gain, 1 + w * 0.12, now);

    const gLin = audible
      ? Math.pow(10, clamp(safe(fx.gainDb), -12, 12) / 20)
      : 0;
    // Instant mute (no slow setTarget ramp); smooth only when opening
    if (!audible) {
      setP(gain.gain, 0, now, false);
    } else {
      setP(gain.gain, Math.min(gLin, 2.5), now, true);
    }
    setP(pan.pan, clamp(safe(fx.pan), -1, 1), now, true);

    // gate + noiseReduce applied via buffer preprocess in producer-view startPlayback
    void fx.gate;
    void fx.noiseReduce;
    void fx.phraseCleanup;
    void fx.voiceChanger;
    void fx.voicePitchSemis;
    void fx.voiceCharacter;
  }

  return {
    input: hpf,
    output: pan,
    gain,
    pan,
    apply,
    dispose: () => {
      try {
        const t0 = ctx.currentTime;
        delayFb.gain.setValueAtTime(0, t0);
        delayGain.gain.setValueAtTime(0, t0);
        revGain.gain.setValueAtTime(0, t0);
        revFb.gain.setValueAtTime(0, t0);
        plateGain.gain.setValueAtTime(0, t0);
        slapGain.gain.setValueAtTime(0, t0);
        chGain.gain.setValueAtTime(0, t0);
        gain.gain.setValueAtTime(0, t0);
      } catch {
        /* */
      }
      try {
        chLfo.stop();
      } catch {
        /* */
      }
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          /* */
        }
      }
    },
  };
}

export function trackFxToLiveParams(fx: Record<string, number>): LiveFxParams {
  const n = (k: string) => {
    const v = Number(fx[k]);
    return Number.isFinite(v) ? v : 0;
  };
  return {
    gainDb: n("gainDb"),
    pan: n("pan"),
    eqLowDb: n("eqLowDb"),
    eqMidDb: n("eqMidDb"),
    eqHighDb: n("eqHighDb"),
    air: n("air"),
    compress: n("compress"),
    saturation: n("saturation"),
    satMode: n("satMode"),
    satTilt: n("satTilt"),
    satBias: n("satBias"),
    satMix: n("satMix"),
    satCutoff: n("satCutoff"),
    satOut: n("satOut"),
    reverb: n("reverb"),
    delay: n("delay"),
    plateReverb: n("plateReverb"),
    slapDelay: n("slapDelay"),
    width: n("width"),
    deEss: n("deEss"),
    highPassHz: n("highPassHz"),
    lowPassHz: n("lowPassHz"),
    telephone: n("telephone"),
    chorus: n("chorus"),
    doubler: n("doubler"),
    limiter: n("limiter"),
    gate: n("gate"),
    noiseReduce: n("noiseReduce"),
    phraseCleanup: n("phraseCleanup"),
    voiceChanger: n("voiceChanger"),
    voicePitchSemis: n("voicePitchSemis"),
    voiceCharacter: n("voiceCharacter"),
    compThreshDb: n("compThreshDb"),
    compRatio: n("compRatio"),
    compKneeDb: n("compKneeDb"),
    compAttackMs: n("compAttackMs"),
    compReleaseMs: n("compReleaseMs"),
    compMakeupDb: n("compMakeupDb"),
    revDecay: n("revDecay"),
    revDamping: n("revDamping"),
    revPreDelayMs: n("revPreDelayMs"),
    revLowCutHz: n("revLowCutHz"),
    revHighCutHz: n("revHighCutHz"),
    delayTimeMs: n("delayTimeMs"),
    delayFeedback: n("delayFeedback"),
    eqLowFreq: n("eqLowFreq"),
    eqMidFreq: n("eqMidFreq"),
    eqMidQ: n("eqMidQ"),
    eqHighFreq: n("eqHighFreq"),
  };
}


/** True when no creative FX engaged — raw take + gain/pan only */
export function isTrackFxNeutral(fx: Record<string, number>): boolean {
  const keys = [
    "eqLowDb", "eqMidDb", "eqHighDb", "air", "compress", "saturation",
    "reverb", "delay", "plateReverb", "slapDelay", "deEss", "chorus",
    "doubler", "limiter", "telephone", "highPassHz", "lowPassHz",
    "rotorMix", "springMix",
  ];
  for (const k of keys) {
    if (Math.abs(Number(fx[k]) || 0) > 0.02) return false;
  }
  return true;
}
