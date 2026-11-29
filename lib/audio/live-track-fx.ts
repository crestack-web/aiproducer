/**
 * Live Web Audio Track FX graph.
 *
 * Every knob is resolved through lib/audio/fx-resolve.ts, and Produce renders the
 * same topology offline (lib/audio/fx-offline-mirror.ts), so what you hear while
 * mixing is what the produced song gets.
 *
 * - Live graph: gain, pan, HPF/LPF (12/24 dB, resonance), telephone, 3-band EQ + air,
 *   dynamic de-esser, distortion (6 modes, tone, wet/dry), compressor, delay, slap,
 *   reverb, plate, chorus, doubler, true mid/side width + Haas spread, limiter
 * - Live buffer pre-process (startPlayback): gate, noiseReduce, phraseCleanup
 * - Produce-only: voice changer, rotor*, spring* (Auto-Tune plays live via lib/audio/live-autotune: same pass as Produce, computed off-thread)
 */
import { DETAIL_FX_KEYS, resolveFx, satTransfer, satGains, type DetailFxParams } from "@/lib/audio/fx-resolve";

export type LiveFxParams = DetailFxParams & {
  gainDb: number;
  pan: number;
  eqLowDb: number;
  eqMidDb: number;
  eqHighDb: number;
  air: number;
  compress: number;
  saturation: number;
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
  gate: number;
  noiseReduce: number;
  phraseCleanup: number;
  voiceChanger: number;
  voicePitchSemis: number;
  voiceCharacter: number;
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
  reverb: "live",
  plateReverb: "live",
  saturation: "live",
  deEss: "live",
  chorus: "live",
  doubler: "live",
  limiter: "live",
  width: "live",
  gate: "live",
  noiseReduce: "live",
  phraseCleanup: "live",
  autoTuneEnabled: "live",
  autoTuneAmount: "live",
  autoTuneMode: "live",
  autoTuneKey: "live",
  autoTuneScale: "live",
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

/** Distortion curve for the WaveShaper — same transfer Produce uses. */
function makeSatCurve(amount: number, mode = 0, tilt = 0, bias = 0): Float32Array<ArrayBuffer> {
  const n = 1024;
  const curve = new Float32Array(new ArrayBuffer(n * 4)) as Float32Array<ArrayBuffer>;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = satTransfer(x, amount, mode, tilt, bias);
  }
  return curve;
}

/** Web Audio lowpass/highpass Q is resonance in dB; our knobs use linear Q. */
export function linearQToDb(q: number): number {
  return 20 * Math.log10(Math.max(0.05, q));
}

/**
 * Web Audio's DynamicsCompressor adds automatic make-up gain (spec: fullRangeGain^-0.6).
 * Produce has none, so live cancels it to keep the two levels matched.
 */
export function compressorMakeupCompensation(threshDb: number, ratio: number): number {
  const fullRangeDb = threshDb + (0 - threshDb) / Math.max(1, ratio);
  return Math.pow(10, (0.6 * fullRangeDb) / 20);
}

/** DynamicsCompressor look-ahead (Chromium/WebKit: 6 ms). */
export const COMPRESSOR_LOOKAHEAD_S = 0.006;

/**
 * Graph order (Produce mirrors it):
 * HPF x2 → LPF x2 → EQ → air → de-ess → distortion (dry/wet) → compressor
 * → dry (mid/side width + Haas) + delay + slap + reverb + plate + chorus + doubler
 * → limiter → gain → pan
 */
export function createLiveTrackFxGraph(
  ctx: AudioContext | OfflineAudioContext
): LiveFxHandles {
  const nyq = ctx.sampleRate / 2;
  const nodes: AudioNode[] = [];
  const G = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; nodes.push(g); return g; };
  const F = (type: BiquadFilterType, f: number, q?: number) => {
    const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q !== undefined) b.Q.value = q; nodes.push(b); return b;
  };
  const D = (max: number, t = 0) => { const d = ctx.createDelay(max); d.delayTime.value = t; nodes.push(d); return d; };
  /** Whole-sample delay so feedback loops don't lose top end to interpolation (matches Produce). */
  const S = (t: number) => Math.round(t * ctx.sampleRate) / ctx.sampleRate;

  // —— Tone ——
  const hpf = F("highpass", 10, linearQToDb(0.707));
  const hpf2 = F("highpass", 10, linearQToDb(0.707));
  const lpf = F("lowpass", Math.min(22000, nyq * 0.95), linearQToDb(0.707));
  const lpf2 = F("lowpass", Math.min(22000, nyq * 0.95), linearQToDb(0.707));
  const low = F("lowshelf", 200);
  const mid = F("peaking", 1200, 0.9);
  const high = F("highshelf", 5000);
  const airF = F("highshelf", 10000);

  // —— Dynamic de-esser: out = x − band + compress(band) ——
  const deIn = G(1);
  const deDirect = G(1);
  const deDry = G(0);
  const deBp = F("bandpass", 6500, 1.4);
  const deNeg = G(0);
  const deSum = G(1);
  const deLat = D(0.05, COMPRESSOR_LOOKAHEAD_S);
  const deComp = ctx.createDynamicsCompressor();
  deComp.threshold.value = 0; deComp.ratio.value = 1; deComp.knee.value = 0;
  deComp.attack.value = 0.002; deComp.release.value = 0.06;
  nodes.push(deComp);
  const deCompG = G(0);
  const deOut = G(1);

  // —— Distortion (parallel dry/wet) ——
  const satDry = G(1);
  const satDrive = G(1);
  const shaper = ctx.createWaveShaper();
  shaper.curve = makeSatCurve(0);
  shaper.oversample = "none"; // matches Produce exactly; 2x added latency that comb-filtered the dry/wet mix
  nodes.push(shaper);
  const satLp = F("lowpass", Math.min(20000, nyq * 0.95), linearQToDb(0.707));
  const satPost = G(0);
  const satSum = G(1);

  // —— Compressor ——
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = 0; comp.ratio.value = 1; comp.knee.value = 0;
  comp.attack.value = 0.012; comp.release.value = 0.18;
  nodes.push(comp);
  const compOut = G(1);

  const merge = ctx.createChannelMerger(2);
  nodes.push(merge);
  const toBoth = (n: AudioNode) => { n.connect(merge, 0, 0); n.connect(merge, 0, 1); };

  // —— Delay ——
  const delay = D(1.25, 0.28);
  const delayGain = G(0);
  const delayFb = G(0);
  // —— Slap ——
  const slap = D(0.3, 0.075);
  const slapGain = G(0);
  const slapFb = G(0);
  // —— Reverb ——
  const revPre = D(0.3, 0);
  const revHp = F("highpass", 120, linearQToDb(0.707));
  const revLp = F("lowpass", 9000, linearQToDb(0.707));
  const rev1 = D(1, S(0.048));
  const rev2 = D(1, S(0.113));
  const rev3 = D(1, S(0.227));
  const revFb = G(0);
  const revGain = G(0);
  // —— Plate ——
  const platePre = D(0.2, 0);
  const plate1 = D(0.2, S(0.037));
  const plate2 = D(0.2, S(0.061));
  const plateLp = F("lowpass", 12000, linearQToDb(0.707));
  const plateFb = G(0);
  const plateGain = G(0);
  // —— Chorus ——
  const chDelay = D(0.05, 0.016);
  const chGain = G(0);
  const chLfo = ctx.createOscillator();
  chLfo.type = "sine"; chLfo.frequency.value = 0.85;
  const chLfoGain = G(0.0035);
  // —— Doubler (two voices, panned) ——
  const dblL = D(0.08, 0.018);
  const dblR = D(0.08, 0.0247);
  const dblLL = G(0), dblLR = G(0), dblRR = G(0), dblRL = G(0);
  const dblLfo = ctx.createOscillator();
  dblLfo.type = "sine"; dblLfo.frequency.value = 0.23;
  const dblLfoGain = G(0.0006);

  // —— Dry: mid/side width + Haas ——
  const dry = G(1);
  const split = ctx.createChannelSplitter(2);
  nodes.push(split);
  const gLL = G(1), gLR = G(0), gRR = G(1), gRL = G(0);
  const sumL = G(1), sumR = G(1);
  const haas = D(0.05, 0);

  // —— Limiter ——
  const limIn = G(1);
  const limComp = ctx.createDynamicsCompressor();
  limComp.threshold.value = 0; limComp.ratio.value = 1; limComp.knee.value = 0;
  limComp.attack.value = 0.001; limComp.release.value = 0.08;
  nodes.push(limComp);
  const limPost = G(1);

  const gain = G(1);
  const pan = ctx.createStereoPanner();
  nodes.push(pan);

  // Serial tone path
  hpf.connect(hpf2); hpf2.connect(lpf); lpf.connect(lpf2); lpf2.connect(low);
  low.connect(mid); mid.connect(high); high.connect(airF); airF.connect(deIn);
  // De-ess
  deIn.connect(deDirect); deDirect.connect(deOut);
  deIn.connect(deDry); deDry.connect(deSum);
  deIn.connect(deBp); deBp.connect(deNeg); deNeg.connect(deSum);
  deSum.connect(deLat); deLat.connect(deOut);
  deBp.connect(deComp); deComp.connect(deCompG); deCompG.connect(deOut);
  // Distortion
  deOut.connect(satDry); satDry.connect(satSum);
  deOut.connect(satDrive); satDrive.connect(shaper); shaper.connect(satLp); satLp.connect(satPost); satPost.connect(satSum);
  // Compressor
  satSum.connect(comp); comp.connect(compOut);
  // Dry stereo path
  compOut.connect(dry); dry.connect(split);
  split.connect(gLL, 0); split.connect(gLR, 0); split.connect(gRR, 1); split.connect(gRL, 1);
  gLL.connect(sumL); gRL.connect(sumL); gRR.connect(sumR); gLR.connect(sumR);
  sumL.connect(merge, 0, 0); sumR.connect(haas); haas.connect(merge, 0, 1);
  // Sends
  compOut.connect(delay); delay.connect(delayGain); delay.connect(delayFb); delayFb.connect(delay); toBoth(delayGain);
  compOut.connect(slap); slap.connect(slapGain); slap.connect(slapFb); slapFb.connect(slap); toBoth(slapGain);
  compOut.connect(revPre); revPre.connect(revHp); revHp.connect(revLp); revLp.connect(rev1);
  rev1.connect(rev2); rev2.connect(rev3); rev3.connect(revFb); revFb.connect(rev1);
  rev1.connect(revGain); rev2.connect(revGain); rev3.connect(revGain); toBoth(revGain);
  compOut.connect(platePre); platePre.connect(plate1); plate1.connect(plate2); plate2.connect(plateLp);
  plateLp.connect(plateFb); plateFb.connect(plate1);
  plate1.connect(plateGain); plate2.connect(plateGain); toBoth(plateGain);
  compOut.connect(chDelay); chDelay.connect(chGain); toBoth(chGain);
  chLfo.connect(chLfoGain); chLfoGain.connect(chDelay.delayTime);
  compOut.connect(dblL); compOut.connect(dblR);
  dblLfo.connect(dblLfoGain); dblLfoGain.connect(dblL.delayTime); dblLfoGain.connect(dblR.delayTime);
  dblL.connect(dblLL); dblL.connect(dblLR); dblR.connect(dblRR); dblR.connect(dblRL);
  dblLL.connect(merge, 0, 0); dblRL.connect(merge, 0, 0); dblRR.connect(merge, 0, 1); dblLR.connect(merge, 0, 1);
  // Master
  merge.connect(limIn); limIn.connect(limComp); limComp.connect(limPost); limPost.connect(gain); gain.connect(pan);

  for (const o of [chLfo, dblLfo]) {
    try { o.start(0); } catch { /* already started */ }
  }

  let lastCurveKey = "";

  function setParam(p: AudioParam, value: number, now: number, smooth = false, allowCancel = true) {
    const v = Number.isFinite(value) ? value : 0;
    try {
      if (allowCancel) p.cancelScheduledValues(now);
      if (smooth && allowCancel) p.setTargetAtTime(v, now, 0.02);
      else p.setValueAtTime(v, now);
    } catch {
      try { p.value = v; } catch { /* */ }
    }
  }

  function apply(fx: LiveFxParams, audible: boolean, atTime?: number) {
    const now = typeof atTime === "number" && Number.isFinite(atTime) ? atTime : ctx.currentTime;
    const offlineSchedule = typeof atTime === "number" && Number.isFinite(atTime);
    const setP = (p: AudioParam, value: number, smooth = false) => setParam(p, value, now, smooth, !offlineSchedule);
    const r = resolveFx(fx as unknown as Record<string, unknown>);
    const top = Math.min(22000, nyq * 0.95);

    // Filters
    setP(hpf.frequency, r.hpOn ? r.hpHz : 10);
    setP(hpf.Q, linearQToDb(r.hpOn ? r.hpQ : 0.707));
    setP(hpf2.frequency, r.hpOn && r.hp24 ? r.hpHz : 10);
    setP(hpf2.Q, linearQToDb(r.hpOn && r.hp24 ? r.hpQ : 0.707));
    setP(lpf.frequency, r.lpOn ? Math.min(r.lpHz, top) : top);
    setP(lpf.Q, linearQToDb(r.lpOn ? r.lpQ : 0.707));
    setP(lpf2.frequency, r.lpOn && r.lp24 ? Math.min(r.lpHz, top) : top);
    setP(lpf2.Q, linearQToDb(r.lpOn && r.lp24 ? r.lpQ : 0.707));

    // EQ
    setP(low.gain, r.lowDb); setP(low.frequency, r.lowHz);
    setP(mid.gain, r.midDb); setP(mid.frequency, r.midHz); setP(mid.Q, r.midQ);
    setP(high.gain, r.highDb); setP(high.frequency, r.highHz);
    setP(airF.gain, r.airDb); setP(airF.frequency, r.airHz);

    // De-esser
    if (r.deEssOn) {
      const ratio = 1 + (r.deEssMaxCutDb / 14) * 19;
      setP(deBp.frequency, r.deEssHz);
      setP(deComp.threshold, r.deEssThreshDb);
      setP(deComp.ratio, ratio);
      setP(deDirect.gain, 0);
      setP(deDry.gain, 1);
      setP(deNeg.gain, -1);
      setP(deCompG.gain, compressorMakeupCompensation(r.deEssThreshDb, ratio));
    } else {
      setP(deComp.threshold, 0);
      setP(deComp.ratio, 1);
      setP(deDirect.gain, 1);
      setP(deDry.gain, 0);
      setP(deNeg.gain, 0);
      setP(deCompG.gain, 0);
    }

    // Distortion
    const curveKey = r.satOn ? `${r.satAmt.toFixed(3)}|${r.satMode}|${r.satTilt.toFixed(3)}|${r.satBias.toFixed(3)}` : "off";
    if (curveKey !== lastCurveKey) {
      try { shaper.curve = makeSatCurve(r.satOn ? r.satAmt : 0, r.satMode, r.satTilt, r.satBias); } catch { /* */ }
      lastCurveKey = curveKey;
    }
    const sg = satGains(r);
    setP(satDrive.gain, sg.drive);
    setP(satPost.gain, sg.wet);
    setP(satDry.gain, sg.dry);
    setP(satLp.frequency, r.satOn ? Math.min(r.satCutoffHz, top) : top);

    // Compressor
    if (r.compOn) {
      setP(comp.threshold, r.compThreshDb);
      setP(comp.ratio, r.compRatio);
      setP(comp.knee, Math.min(40, r.compKneeDb));
      setP(comp.attack, r.compAttackMs / 1000);
      setP(comp.release, r.compReleaseMs / 1000);
      setP(compOut.gain, Math.pow(10, r.compMakeupDb / 20) * compressorMakeupCompensation(r.compThreshDb, r.compRatio));
    } else {
      setP(comp.threshold, 0);
      setP(comp.ratio, 1);
      setP(comp.knee, 0);
      setP(compOut.gain, 1);
    }

    // Delay / slap
    setP(delayGain.gain, r.delayWet);
    setP(delay.delayTime, r.delayMs / 1000);
    setP(delayFb.gain, r.delayFb);
    setP(slapGain.gain, r.slapWet);
    setP(slap.delayTime, r.slapMs / 1000);
    setP(slapFb.gain, r.slapFb);

    // Reverb
    setP(revGain.gain, r.revWet);
    setP(revFb.gain, r.revFb);
    setP(revPre.delayTime, S(r.revPreMs / 1000));
    setP(revHp.frequency, r.revLowCutHz);
    setP(revLp.frequency, Math.min(r.revHighCutHz, top));

    // Plate
    setP(plateGain.gain, r.plateWet);
    setP(plateFb.gain, r.plateFb);
    setP(plateLp.frequency, Math.min(r.plateDampHz, top));
    setP(platePre.delayTime, S(r.platePreMs / 1000));

    // Chorus
    setP(chGain.gain, r.chorusWet);
    setP(chLfo.frequency, r.chorusRateHz);
    setP(chLfoGain.gain, r.chorusDepthMs / 1000 / 2);
    setP(chDelay.delayTime, Math.max(0.004, r.chorusDepthMs / 1000 / 2 + 0.008));

    // Doubler
    const dw = r.doublerWet;
    const cross = dw * (1 - r.doublerWidth);
    setP(dblL.delayTime, r.doublerSpreadMs / 1000);
    setP(dblR.delayTime, (r.doublerSpreadMs * 1.37) / 1000);
    setP(dblLL.gain, dw); setP(dblRR.gain, dw);
    setP(dblLR.gain, cross); setP(dblRL.gain, cross);

    // Mid/side width + Haas
    const k = r.widthSide;
    setP(gLL.gain, (1 + k) / 2); setP(gRR.gain, (1 + k) / 2);
    setP(gLR.gain, (1 - k) / 2); setP(gRL.gain, (1 - k) / 2);
    setP(haas.delayTime, r.haasMs / 1000);

    // Limiter
    if (r.limOn) {
      setP(limIn.gain, Math.pow(10, r.limInputDb / 20));
      setP(limComp.threshold, r.limCeilingDb);
      setP(limComp.ratio, 20);
      setP(limComp.release, r.limReleaseMs / 1000);
      setP(limPost.gain, compressorMakeupCompensation(r.limCeilingDb, 20));
    } else {
      setP(limIn.gain, 1);
      setP(limComp.threshold, 0);
      setP(limComp.ratio, 1);
      setP(limPost.gain, 1);
    }

    const gLin = audible ? Math.pow(10, r.gainDb / 20) : 0;
    if (!audible) setP(gain.gain, 0, false);
    else setP(gain.gain, Math.min(gLin, 2.5), true);
    setP(pan.pan, r.pan, true);
    // gate + noiseReduce are applied via buffer pre-process in producer-view startPlayback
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
        for (const g of [delayFb, delayGain, revGain, revFb, plateGain, plateFb, slapGain, slapFb, chGain, dblLL, dblRR, dblLR, dblRL, gain]) {
          g.gain.setValueAtTime(0, t0);
        }
      } catch { /* */ }
      for (const o of [chLfo, dblLfo]) {
        try { o.stop(); } catch { /* */ }
        try { o.disconnect(); } catch { /* */ }
      }
      for (const n of nodes) {
        try { n.disconnect(); } catch { /* */ }
      }
    },
  };
}

export function trackFxToLiveParams(fx: Record<string, number>): LiveFxParams {
  const n = (k: string) => {
    const v = Number(fx[k]);
    return Number.isFinite(v) ? v : 0;
  };
  const detail = Object.fromEntries(DETAIL_FX_KEYS.map((k) => [k, n(k)])) as DetailFxParams;
  return {
    ...detail,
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
