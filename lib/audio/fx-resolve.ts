/**
 * Single source of truth for what every Track FX knob actually does.
 *
 * Live playback (live-track-fx.ts), Produce (console-fx-offline.ts) and the effect
 * editor all read effective values from here, so a knob means the same thing
 * everywhere. Detailed params use 0 / unset = "derive from the effect's main amount",
 * which keeps songs saved before the detailed knobs existed sounding the same.
 */

/** Detailed params added for the full effect editors (0 = automatic). */
export const DETAIL_FX_KEYS = [
  // Compressor
  "compThreshDb", "compRatio", "compKneeDb", "compAttackMs", "compReleaseMs", "compMakeupDb",
  // Reverb
  "revDecay", "revDamping", "revPreDelayMs", "revLowCutHz", "revHighCutHz",
  // Delay
  "delayTimeMs", "delayFeedback",
  // EQ
  "eqLowFreq", "eqMidFreq", "eqMidQ", "eqHighFreq", "airFreqHz",
  // Filters / telephone
  "hpfQ", "hpfSlope", "lpfQ", "lpfSlope", "telLowHz", "telHighHz",
  // De-esser
  "deEssFreqHz", "deEssThreshDb",
  // Limiter
  "limCeilingDb", "limReleaseMs", "limInputDb",
  // Modulation
  "chorusRateHz", "chorusDepthMs", "doublerSpreadMs", "doublerWidth",
  // Plate / slap
  "plateDecay", "plateDamping", "platePreDelayMs", "slapTimeMs", "slapFeedback",
  // Width
  "widthHaasMs",
  // Gate
  "gateThreshDb", "gateAttackMs", "gateHoldMs", "gateReleaseMs", "gateRangeDb",
] as const;

export type DetailFxKey = (typeof DETAIL_FX_KEYS)[number];
export type DetailFxParams = Record<DetailFxKey, number>;
export const DEFAULT_DETAIL_FX: DetailFxParams = Object.fromEntries(
  DETAIL_FX_KEYS.map((k) => [k, 0])
) as DetailFxParams;

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

export type ResolvedFx = {
  gainDb: number;
  pan: number;
  // filters
  hpOn: boolean; hpHz: number; hpQ: number; hp24: boolean;
  lpOn: boolean; lpHz: number; lpQ: number; lp24: boolean;
  telephone: boolean;
  // eq
  lowDb: number; lowHz: number;
  midDb: number; midHz: number; midQ: number;
  highDb: number; highHz: number;
  airDb: number; airHz: number;
  // de-ess
  deEssOn: boolean; deEssHz: number; deEssThreshDb: number; deEssMaxCutDb: number;
  // distortion
  satOn: boolean; satAmt: number; satMode: number; satTilt: number; satBias: number;
  satMix: number; satOut: number; satCutoffHz: number;
  // compressor
  compOn: boolean; compThreshDb: number; compRatio: number; compKneeDb: number;
  compAttackMs: number; compReleaseMs: number; compMakeupDb: number;
  // sends (wet levels are linear send gains)
  delayWet: number; delayMs: number; delayFb: number;
  slapWet: number; slapMs: number; slapFb: number;
  revWet: number; revFb: number; revPreMs: number; revLowCutHz: number; revHighCutHz: number;
  plateWet: number; plateFb: number; plateDampHz: number; platePreMs: number;
  chorusWet: number; chorusRateHz: number; chorusDepthMs: number;
  doublerWet: number; doublerSpreadMs: number; doublerWidth: number;
  // stereo
  widthSide: number; haasMs: number;
  // limiter
  limOn: boolean; limCeilingDb: number; limReleaseMs: number; limInputDb: number;
  // gate (buffer pre-process live, offline on Produce)
  gateOn: boolean; gateThreshDb: number; gateAttackMs: number; gateHoldMs: number;
  gateReleaseMs: number; gateRangeDb: number;
};

export function resolveFx(raw: Record<string, unknown> | null | undefined): ResolvedFx {
  const fx = raw || {};
  const n = (k: string) => {
    const v = Number((fx as Record<string, unknown>)[k]);
    return Number.isFinite(v) ? v : 0;
  };
  const pos = (k: string, d: number, a: number, b: number) => (n(k) > 0 ? clamp(n(k), a, b) : d);
  const neg = (k: string, d: number, a: number, b: number) => (n(k) < 0 ? clamp(n(k), a, b) : d);

  // —— Filters / telephone ——
  const tel = clamp(n("telephone"), 0, 1);
  const telephone = tel > 0.02;
  let hpOn: boolean, hpHz: number, lpOn: boolean, lpHz: number;
  if (telephone) {
    hpOn = true;
    hpHz = pos("telLowHz", 400 + tel * 450, 150, 2000);
    lpOn = true;
    lpHz = pos("telHighHz", 2500 + (1 - tel) * 3500, 1000, 8000);
    if (lpHz <= hpHz * 1.2) lpHz = hpHz * 1.2;
  } else {
    hpOn = n("highPassHz") > 20;
    hpHz = hpOn ? clamp(n("highPassHz"), 20, 400) : 20;
    lpOn = n("lowPassHz") > 500;
    lpHz = lpOn ? clamp(n("lowPassHz"), 800, 18000) : 18000;
  }
  const hpQ = pos("hpfQ", 0.707, 0.3, 12);
  const lpQ = pos("lpfQ", 0.707, 0.3, 12);

  // —— De-esser ——
  const de = clamp(n("deEss"), 0, 1);

  // —— Distortion ——
  const satAmt = clamp(n("saturation"), 0, 1);
  const satOn = satAmt >= 0.02;
  const satCut = n("satCutoff") > 0 ? clamp(n("satCutoff"), 0, 1) : 0.5;

  // —— Compressor ——
  const c = clamp(n("compress"), 0, 1);
  const compOn = c > 0.02;

  // —— Reverb ——
  const revAmt = clamp(n("reverb"), 0, 1);
  const decay = pos("revDecay", 0.35, 0, 1);
  const hiCut = pos("revHighCutHz", 9000, 1500, 18000);
  const damp = clamp(n("revDamping"), 0, 1);

  // —— Plate ——
  const plateAmt = clamp(n("plateReverb"), 0, 1);
  const plDecay = pos("plateDecay", 0.5, 0, 1);
  const plDamp = n("plateDamping") > 0 ? clamp(n("plateDamping"), 0, 1) : 0.3;

  const del = clamp(n("delay"), 0, 1);
  const slap = clamp(n("slapDelay"), 0, 1);
  const lim = clamp(n("limiter"), 0, 1);
  const gt = clamp(n("gate"), 0, 1);

  return {
    gainDb: clamp(n("gainDb"), -12, 12),
    pan: clamp(n("pan"), -1, 1),
    hpOn, hpHz, hpQ, hp24: n("hpfSlope") >= 24 && !telephone,
    lpOn, lpHz, lpQ, lp24: n("lpfSlope") >= 24 && !telephone,
    telephone,
    lowDb: clamp(n("eqLowDb"), -12, 12), lowHz: pos("eqLowFreq", 200, 30, 800),
    midDb: clamp(n("eqMidDb"), -12, 12), midHz: pos("eqMidFreq", 1200, 150, 8000), midQ: pos("eqMidQ", 0.9, 0.2, 8),
    highDb: clamp(n("eqHighDb"), -12, 12), highHz: pos("eqHighFreq", 5000, 1500, 16000),
    airDb: clamp(n("air") * 5.5, 0, 6), airHz: pos("airFreqHz", 10000, 5000, 16000),
    deEssOn: de > 0.02,
    deEssHz: pos("deEssFreqHz", 6500, 3000, 12000),
    deEssThreshDb: neg("deEssThreshDb", -18 - de * 18, -60, -1),
    deEssMaxCutDb: de * 14,
    satOn, satAmt,
    satMode: clamp(Math.round(n("satMode")), 0, 5),
    satTilt: clamp(n("satTilt"), -1, 1),
    satBias: clamp(n("satBias"), -1, 1),
    satMix: n("satMix") > 0.001 ? clamp(n("satMix"), 0, 1) : 1,
    satOut: n("satOut") > 0.001 ? clamp(n("satOut"), 0, 1.5) : 0.7,
    satCutoffHz: Math.min(20000, 1500 * Math.pow(12, satCut * 2)),
    compOn,
    compThreshDb: neg("compThreshDb", -12 - c * 28, -60, -0.5),
    compRatio: n("compRatio") >= 1 ? clamp(n("compRatio"), 1, 20) : 1 + c * 10,
    compKneeDb: pos("compKneeDb", 10, 0.5, 40),
    compAttackMs: pos("compAttackMs", 12, 0.1, 200),
    compReleaseMs: pos("compReleaseMs", 180, 10, 1000),
    compMakeupDb: clamp(n("compMakeupDb"), 0, 18),
    delayWet: del * 0.42,
    delayMs: pos("delayTimeMs", 280, 20, 1200),
    delayFb: del > 0.02 ? pos("delayFeedback", 0.2, 0, 0.9) : 0,
    slapWet: slap * 0.32,
    slapMs: pos("slapTimeMs", 75, 30, 250),
    slapFb: slap > 0.02 ? clamp(n("slapFeedback"), 0, 0.7) : 0,
    revWet: revAmt * 0.32,
    revFb: revAmt > 0.02 ? decay * 0.62 : 0,
    revPreMs: clamp(n("revPreDelayMs"), 0, 250),
    revLowCutHz: pos("revLowCutHz", 120, 20, 1000),
    revHighCutHz: hiCut * (1 - damp * 0.7),
    plateWet: plateAmt * 0.38,
    plateFb: plateAmt > 0.02 ? plDecay * 0.78 : 0,
    plateDampHz: 14000 * (1 - plDamp * 0.8),
    platePreMs: clamp(n("platePreDelayMs"), 0, 120),
    chorusWet: clamp(n("chorus"), 0, 1) * 0.36,
    chorusRateHz: pos("chorusRateHz", 0.85, 0.05, 8),
    chorusDepthMs: pos("chorusDepthMs", 3.5, 0.2, 10),
    doublerWet: clamp(n("doubler"), 0, 1) * 0.5,
    doublerSpreadMs: pos("doublerSpreadMs", 18, 4, 45),
    doublerWidth: n("doublerWidth") > 0 ? clamp(n("doublerWidth"), 0, 1) : 0.7,
    widthSide: 1 + clamp(n("width"), 0, 1) * 1.5,
    haasMs: clamp(n("widthHaasMs"), 0, 30),
    limOn: lim > 0.02,
    limCeilingDb: neg("limCeilingDb", -1.2 - (1 - lim) * 2, -24, -0.1),
    limReleaseMs: pos("limReleaseMs", 80, 5, 1000),
    limInputDb: lim > 0.02 ? clamp(n("limInputDb"), 0, 18) : 0,
    gateOn: gt > 0.02,
    gateThreshDb: neg("gateThreshDb", -52 + gt * 34, -90, -5),
    gateAttackMs: pos("gateAttackMs", 2, 0.1, 100),
    gateHoldMs: pos("gateHoldMs", 40, 0, 1000),
    gateReleaseMs: pos("gateReleaseMs", 120, 5, 2000),
    gateRangeDb: neg("gateRangeDb", 20 * Math.log10(Math.max(0.008, 0.14 * (1 - gt))), -90, -1),
  };
}

/** Distortion transfer used by both the live WaveShaper curve and Produce. */
export function satTransfer(xIn: number, amount: number, mode: number, tilt: number, bias: number): number {
  const a = clamp(amount, 0, 1);
  if (a < 0.02) return xIn;
  const drive = 1 + a * 14;
  let x = xIn + tilt * 0.25 * xIn * xIn * Math.sign(xIn || 1);
  x = x + bias * 0.35;
  let y: number;
  switch (mode) {
    case 1: y = clamp(x * drive, -1, 1); break;
    case 2: y = Math.sin(x * drive * Math.PI * 0.5); break;
    case 3: y = x >= 0 ? Math.tanh(x * drive) : Math.tanh(x * drive * 0.55); break;
    case 4: y = Math.sin(x * Math.PI * (0.5 + a * 1.2)); break;
    case 5: {
      const steps = Math.max(2, Math.round(16 - a * 12));
      y = Math.tanh((Math.round(x * steps) / steps) * drive);
      break;
    }
    default: y = Math.tanh(x * drive);
  }
  return clamp(y, -1, 1);
}

/** Drive into the shaper and post-shaper level, shared live/offline. */
export function satGains(r: ResolvedFx): { drive: number; wet: number; dry: number } {
  if (!r.satOn) return { drive: 1, wet: 0, dry: 1 };
  return {
    drive: 1 + r.satAmt * 0.9,
    wet: (r.satMix * r.satOut) / (1 + r.satAmt * 0.45) / 0.7,
    dry: 1 - r.satMix,
  };
}
