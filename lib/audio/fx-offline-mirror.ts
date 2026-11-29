/**
 * Offline mirror of the live Track FX graph (lib/audio/live-track-fx.ts).
 *
 * Same topology, same knob resolution (fx-resolve.ts), same biquad formulas as Web
 * Audio, so a song produced on the server sounds like what the artist heard in the
 * Console. Dynamics (compressor, de-esser, limiter, gate) use a standard
 * feed-forward design with the same settings.
 */
import type { PcmStereo } from "@/lib/ap-engine/types";
import { resolveFx, satTransfer, satGains, type ResolvedFx } from "@/lib/audio/fx-resolve";

type BqType = "lowpass" | "highpass" | "bandpass" | "peaking" | "lowshelf" | "highshelf";

/** Web Audio BiquadFilterNode coefficients (Audio EQ Cookbook as in the spec). Q is linear. */
function coeffs(type: BqType, f: number, sr: number, q: number, gainDb: number) {
  const w0 = (2 * Math.PI * Math.max(10, Math.min(f, sr * 0.49))) / sr;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  const alpha = sin / (2 * Math.max(0.05, q));
  switch (type) {
    case "lowpass": b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case "highpass": b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case "bandpass": b0 = alpha; b1 = 0; b2 = -alpha; a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha; break;
    case "peaking": b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A; break;
    case "lowshelf": {
      const al = (sin / 2) * Math.SQRT2; const s = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) - (A - 1) * cos + s); b1 = 2 * A * ((A - 1) - (A + 1) * cos); b2 = A * ((A + 1) - (A - 1) * cos - s);
      a0 = (A + 1) + (A - 1) * cos + s; a1 = -2 * ((A - 1) + (A + 1) * cos); a2 = (A + 1) + (A - 1) * cos - s; break;
    }
    case "highshelf": {
      const al = (sin / 2) * Math.SQRT2; const s = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) + (A - 1) * cos + s); b1 = -2 * A * ((A - 1) + (A + 1) * cos); b2 = A * ((A + 1) + (A - 1) * cos - s);
      a0 = (A + 1) - (A - 1) * cos + s; a1 = 2 * ((A - 1) - (A + 1) * cos); a2 = (A + 1) - (A - 1) * cos - s; break;
    }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function biquad(buf: Float32Array, type: BqType, f: number, sr: number, q = 0.707, gainDb = 0): void {
  const c = coeffs(type, f, sr, q, gainDb);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    const y = c.b0 * x + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    buf[i] = y; x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
}

/** One-pole envelope coefficient for a time constant in ms. */
const coef = (ms: number, sr: number) => Math.exp(-1 / (Math.max(0.05, ms) * 0.001 * sr));

/** Soft-knee static curve: gain reduction in dB for an input level in dB. */
function grDb(inDb: number, th: number, ratio: number, knee: number): number {
  const over = inDb - th;
  if (knee > 0 && Math.abs(over) <= knee / 2) {
    const x = over + knee / 2;
    return ((1 / ratio - 1) * x * x) / (2 * knee);
  }
  return over > 0 ? over * (1 / ratio - 1) : 0;
}

/** Stereo-linked feed-forward compressor. */
export function compressLinked(
  L: Float32Array, R: Float32Array, sr: number,
  p: { threshDb: number; ratio: number; kneeDb: number; attackMs: number; releaseMs: number; makeupDb: number }
): void {
  const at = coef(p.attackMs, sr), rl = coef(p.releaseMs, sr);
  const mk = Math.pow(10, p.makeupDb / 20);
  // 6 ms look-ahead like the live DynamicsCompressor: the detector sees the loudest
  // sample in the next 6 ms, so transients are caught before they arrive.
  const la = Math.round(0.006 * sr);
  const n = L.length;
  const lvl = new Float32Array(n);
  for (let i = 0; i < n; i++) lvl[i] = Math.max(Math.abs(L[i]), Math.abs(R[i]));
  const dq = new Int32Array(n + 1);
  let h = 0, t = 0;
  for (let j = 0; j < Math.min(n, la + 1); j++) {
    while (t > h && lvl[dq[t - 1]] <= lvl[j]) t--;
    dq[t++] = j;
  }
  let env = 0;
  for (let i = 0; i < n; i++) {
    const add = i + la + 1;
    if (add < n) {
      while (t > h && lvl[dq[t - 1]] <= lvl[add]) t--;
      dq[t++] = add;
    }
    while (dq[h] < i) h++;
    const lv = lvl[dq[h]];
    const d = lv > 1e-9 ? 20 * Math.log10(lv) : -180;
    const target = grDb(d, p.threshDb, p.ratio, p.kneeDb);
    env = target < env ? at * env + (1 - at) * target : rl * env + (1 - rl) * target;
    const g = Math.pow(10, env / 20) * mk;
    L[i] *= g; R[i] *= g;
  }
}

/** Dynamic de-esser: x − band + compressed(band). Untouched below threshold. */
export function deEss(buf: Float32Array, sr: number, hz: number, threshDb: number, maxCutDb: number): void {
  const band = new Float32Array(buf);
  biquad(band, "bandpass", hz, sr, 1.4);
  const ratio = 1 + (maxCutDb / 14) * 19;
  const at = coef(2, sr), rl = coef(60, sr);
  let env = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = band[i];
    const a = Math.abs(b);
    const d = a > 1e-9 ? 20 * Math.log10(a) : -180;
    const target = grDb(d, threshDb, ratio, 0);
    env = target < env ? at * env + (1 - at) * target : rl * env + (1 - rl) * target;
    buf[i] = buf[i] - b + b * Math.pow(10, env / 20);
  }
}

/** Peak limiter with 1 ms attack and adjustable release. */
export function limitLinked(L: Float32Array, R: Float32Array, sr: number, ceilingDb: number, releaseMs: number): void {
  const ceil = Math.pow(10, ceilingDb / 20);
  const at = coef(1, sr), rl = coef(releaseMs, sr);
  let g = 1;
  for (let i = 0; i < L.length; i++) {
    const pk = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    const want = pk > ceil ? ceil / pk : 1;
    g = want < g ? at * g + (1 - at) * want : rl * g + (1 - rl) * want;
    let l = L[i] * g, r = R[i] * g;
    // Safety clamp so the ceiling is never exceeded on fast transients
    if (Math.abs(l) > ceil) l = Math.sign(l) * ceil;
    if (Math.abs(r) > ceil) r = Math.sign(r) * ceil;
    L[i] = l; R[i] = r;
  }
}

/** Noise gate with threshold, attack, hold, release and range (floor). Linked across channels. */
export function gateLinked(
  chans: Float32Array[], sr: number,
  p: { threshDb: number; attackMs: number; holdMs: number; releaseMs: number; rangeDb: number }
): void {
  if (!chans.length) return;
  const thOpen = Math.pow(10, p.threshDb / 20);
  const thClose = Math.pow(10, (p.threshDb - 4) / 20); // hysteresis
  const floor = Math.pow(10, p.rangeDb / 20);
  const detA = coef(0.5, sr), detR = coef(15, sr);
  // Gain moves in dB: Attack/Release are the time to travel the full range
  const range = Math.max(1, -p.rangeDb);
  const upStep = range / Math.max(1, (p.attackMs / 1000) * sr);
  const downStep = range / Math.max(1, (p.releaseMs / 1000) * sr);
  const holdN = Math.round((p.holdMs / 1000) * sr);
  let det = 0, gDb = p.rangeDb, open = false, hold = 0;
  void floor;
  const n = chans[0].length;
  for (let i = 0; i < n; i++) {
    let pk = 0;
    for (const c of chans) pk = Math.max(pk, Math.abs(c[i]));
    det = pk > det ? detA * det + (1 - detA) * pk : detR * det + (1 - detR) * pk;
    if (det >= thOpen) { open = true; hold = holdN; }
    else if (open && det < thClose) { if (hold > 0) hold--; else open = false; }
    gDb = open ? Math.min(0, gDb + upStep) : Math.max(p.rangeDb, gDb - downStep);
    const g = Math.pow(10, gDb / 20);
    for (const c of chans) c[i] *= g;
  }
}

/** Fractional-delay read from a ring buffer. */
function readFrac(ring: Float32Array, w: number, delaySamp: number): number {
  const N = ring.length;
  let p = w - delaySamp;
  while (p < 0) p += N;
  const i0 = Math.floor(p);
  const f = p - i0;
  return ring[i0 % N] * (1 - f) + ring[(i0 + 1) % N] * f;
}

/** Render the full mirrored chain in place. */
export function renderFxMirror(pcm: PcmStereo, raw: Record<string, unknown> | null | undefined): void {
  const r: ResolvedFx = resolveFx(raw);
  const sr = pcm.sampleRate;
  const L = pcm.left, R = pcm.right;
  const n = Math.min(L.length, R.length);
  const top = Math.min(22000, sr * 0.475);

  // —— Tone ——
  for (const ch of [L, R]) {
    if (r.hpOn) { biquad(ch, "highpass", r.hpHz, sr, r.hpQ); if (r.hp24) biquad(ch, "highpass", r.hpHz, sr, r.hpQ); }
    if (r.lpOn && r.lpHz < top) { biquad(ch, "lowpass", r.lpHz, sr, r.lpQ); if (r.lp24) biquad(ch, "lowpass", r.lpHz, sr, r.lpQ); }
    if (Math.abs(r.lowDb) > 0.05) biquad(ch, "lowshelf", r.lowHz, sr, 0.707, r.lowDb);
    if (Math.abs(r.midDb) > 0.05) biquad(ch, "peaking", r.midHz, sr, r.midQ, r.midDb);
    if (Math.abs(r.highDb) > 0.05) biquad(ch, "highshelf", r.highHz, sr, 0.707, r.highDb);
    if (r.airDb > 0.05) biquad(ch, "highshelf", r.airHz, sr, 0.707, r.airDb);
    if (r.deEssOn) deEss(ch, sr, r.deEssHz, r.deEssThreshDb, r.deEssMaxCutDb);
  }

  // —— Distortion ——
  if (r.satOn) {
    const sg = satGains(r);
    for (const ch of [L, R]) {
      const wet = new Float32Array(n);
      for (let i = 0; i < n; i++) wet[i] = satTransfer(ch[i] * sg.drive, r.satAmt, r.satMode, r.satTilt, r.satBias);
      if (r.satCutoffHz < top) biquad(wet, "lowpass", r.satCutoffHz, sr, 0.707);
      for (let i = 0; i < n; i++) ch[i] = ch[i] * sg.dry + wet[i] * sg.wet;
    }
  }

  // —— Compressor ——
  if (r.compOn) {
    compressLinked(L, R, sr, {
      threshDb: r.compThreshDb, ratio: r.compRatio, kneeDb: r.compKneeDb,
      attackMs: r.compAttackMs, releaseMs: r.compReleaseMs, makeupDb: r.compMakeupDb,
    });
  }

  // —— Sends (mono, like the live merger inputs) ——
  const anySend = r.delayWet > 0.001 || r.slapWet > 0.001 || r.revWet > 0.001 || r.plateWet > 0.001 || r.chorusWet > 0.001 || r.doublerWet > 0.001;
  const wetL = new Float32Array(n), wetR = new Float32Array(n);
  if (anySend) {
    const mono = new Float32Array(n);
    for (let i = 0; i < n; i++) mono[i] = 0.5 * (L[i] + R[i]);

    if (r.delayWet > 0.001) {
      const ring = new Float32Array(Math.ceil(sr * 1.3)); const d = (r.delayMs / 1000) * sr;
      for (let i = 0; i < n; i++) {
        const out = readFrac(ring, i % ring.length, d);
        ring[i % ring.length] = mono[i] + out * r.delayFb;
        wetL[i] += out * r.delayWet; wetR[i] += out * r.delayWet;
      }
    }
    if (r.slapWet > 0.001) {
      const ring = new Float32Array(Math.ceil(sr * 0.32)); const d = (r.slapMs / 1000) * sr;
      for (let i = 0; i < n; i++) {
        const out = readFrac(ring, i % ring.length, d);
        ring[i % ring.length] = mono[i] + out * r.slapFb;
        wetL[i] += out * r.slapWet; wetR[i] += out * r.slapWet;
      }
    }
    if (r.revWet > 0.001) {
      const src = new Float32Array(n);
      const pre = Math.round((r.revPreMs / 1000) * sr);
      for (let i = pre; i < n; i++) src[i] = mono[i - pre];
      biquad(src, "highpass", r.revLowCutHz, sr, 0.707);
      if (r.revHighCutHz < top) biquad(src, "lowpass", r.revHighCutHz, sr, 0.707);
      const d1 = Math.round(0.048 * sr), d2 = Math.round(0.113 * sr), d3 = Math.round(0.227 * sr);
      const r1 = new Float32Array(d1), r2 = new Float32Array(d2), r3 = new Float32Array(d3);
      for (let i = 0; i < n; i++) {
        const o1 = r1[i % d1], o2 = r2[i % d2], o3 = r3[i % d3];
        r3[i % d3] = o2; r2[i % d2] = o1; r1[i % d1] = src[i] + o3 * r.revFb;
        const w = (o1 + o2 + o3) * r.revWet;
        wetL[i] += w; wetR[i] += w;
      }
    }
    if (r.plateWet > 0.001) {
      const src = new Float32Array(n);
      const pre = Math.round((r.platePreMs / 1000) * sr);
      for (let i = pre; i < n; i++) src[i] = mono[i - pre];
      const d1 = Math.round(0.037 * sr), d2 = Math.round(0.061 * sr);
      const r1 = new Float32Array(d1), r2 = new Float32Array(d2);
      const c = coeffs("lowpass", Math.min(r.plateDampHz, top), sr, 0.707, 0);
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < n; i++) {
        const o1 = r1[i % d1], o2 = r2[i % d2];
        const y = c.b0 * o2 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = o2; y2 = y1; y1 = y;
        r2[i % d2] = o1; r1[i % d1] = src[i] + y * r.plateFb;
        const w = (o1 + o2) * r.plateWet;
        wetL[i] += w; wetR[i] += w;
      }
    }
    if (r.chorusWet > 0.001) {
      const ring = new Float32Array(Math.ceil(sr * 0.06));
      const base = Math.max(0.004, r.chorusDepthMs / 1000 / 2 + 0.008);
      const depth = r.chorusDepthMs / 1000 / 2;
      for (let i = 0; i < n; i++) {
        ring[i % ring.length] = mono[i];
        const t = i / sr;
        const d = (base + depth * Math.sin(2 * Math.PI * r.chorusRateHz * t)) * sr;
        const out = readFrac(ring, i % ring.length, d);
        wetL[i] += out * r.chorusWet; wetR[i] += out * r.chorusWet;
      }
    }
    if (r.doublerWet > 0.001) {
      const ring = new Float32Array(Math.ceil(sr * 0.09));
      const dl = r.doublerSpreadMs / 1000, dr = (r.doublerSpreadMs * 1.37) / 1000;
      const cross = r.doublerWet * (1 - r.doublerWidth);
      for (let i = 0; i < n; i++) {
        ring[i % ring.length] = mono[i];
        const m = 0.0006 * Math.sin(2 * Math.PI * 0.23 * (i / sr));
        const oL = readFrac(ring, i % ring.length, (dl + m) * sr);
        const oR = readFrac(ring, i % ring.length, (dr + m) * sr);
        wetL[i] += oL * r.doublerWet + oR * cross;
        wetR[i] += oR * r.doublerWet + oL * cross;
      }
    }
  }

  // —— Dry: mid/side width + Haas on the right ——
  const k = r.widthSide;
  const a = (1 + k) / 2, b = (1 - k) / 2;
  const haas = Math.round((r.haasMs / 1000) * sr);
  const ringR = haas > 0 ? new Float32Array(haas) : null;
  for (let i = 0; i < n; i++) {
    const l = L[i], rr = R[i];
    let outR = rr * a + l * b;
    if (ringR) { const o = ringR[i % haas]; ringR[i % haas] = outR; outR = o; }
    L[i] = l * a + rr * b + wetL[i];
    R[i] = outR + wetR[i];
  }

  // —— Limiter ——
  if (r.limOn) {
    if (r.limInputDb > 0.05) {
      const g = Math.pow(10, r.limInputDb / 20);
      for (let i = 0; i < n; i++) { L[i] *= g; R[i] *= g; }
    }
    limitLinked(L, R, sr, r.limCeilingDb, r.limReleaseMs);
  }

  // —— Gain + StereoPanner (Web Audio stereo-input equal-power law) ——
  const g = Math.pow(10, r.gainDb / 20);
  const p = r.pan;
  if (Math.abs(g - 1) > 1e-4 || Math.abs(p) > 1e-4) {
    const x = p <= 0 ? p + 1 : p;
    const gl = Math.cos((x * Math.PI) / 2), gr = Math.sin((x * Math.PI) / 2);
    for (let i = 0; i < n; i++) {
      const l = L[i] * g, rr = R[i] * g;
      if (p <= 0) { L[i] = l + rr * gl; R[i] = rr * gr; }
      else { L[i] = l * gl; R[i] = rr + l * gr; }
    }
  }
}

/** True when the mirror has nothing to do (fast path). */
export function mirrorIsNeutral(raw: Record<string, unknown> | null | undefined): boolean {
  const r = resolveFx(raw);
  return !r.hpOn && !r.lpOn && Math.abs(r.lowDb) < 0.05 && Math.abs(r.midDb) < 0.05 && Math.abs(r.highDb) < 0.05 &&
    r.airDb < 0.05 && !r.deEssOn && !r.satOn && !r.compOn && r.delayWet < 0.001 && r.slapWet < 0.001 &&
    r.revWet < 0.001 && r.plateWet < 0.001 && r.chorusWet < 0.001 && r.doublerWet < 0.001 &&
    Math.abs(r.widthSide - 1) < 1e-4 && r.haasMs < 0.01 && !r.limOn && Math.abs(r.gainDb) < 0.05 && Math.abs(r.pan) < 0.01;
}
