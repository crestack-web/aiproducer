/**
 * Automatic take selection / light phrase comping.
 * Pure TS: score takes, pick best, optionally stitch high-energy segments.
 */
import { peakOf, rmsOf, stereoToMono, cloneStereo } from "../dsp";
import type { PcmStereo } from "../types";

export type TakeScore = {
  score: number;
  rms: number;
  peak: number;
  crest: number;
  silenceRatio: number;
  clipRatio: number;
  notes: string[];
};

export function scoreTake(pcm: PcmStereo): TakeScore {
  const mono = stereoToMono(pcm);
  const rms = rmsOf(mono);
  const peak = peakOf(mono);
  const crest = rms > 1e-9 ? peak / rms : 0;
  let silent = 0;
  let clip = 0;
  for (let i = 0; i < mono.length; i++) {
    const a = Math.abs(mono[i] || 0);
    if (a < 0.012) silent++;
    if (a > 0.98) clip++;
  }
  const silenceRatio = mono.length ? silent / mono.length : 1;
  const clipRatio = mono.length ? clip / mono.length : 0;
  const notes: string[] = [];

  // Prefer solid level, moderate crest (not crushed, not tiny), low clip, moderate silence
  let score = 0;
  // RMS in a healthy phone-vocal range
  if (rms > 0.02 && rms < 0.25) score += 3;
  else if (rms > 0.01) score += 1.5;
  else {
    score -= 2;
    notes.push("quiet");
  }

  if (crest > 2.5 && crest < 12) score += 2;
  else if (crest >= 12) {
    score += 0.5;
    notes.push("dynamic");
  } else {
    score -= 1;
    notes.push("flat_or_tiny");
  }

  if (clipRatio > 0.002) {
    score -= 3;
    notes.push("clipping");
  } else score += 1;

  if (silenceRatio > 0.85) {
    score -= 2;
    notes.push("mostly_silent");
  } else if (silenceRatio < 0.55) score += 1;

  // Slight preference for longer usable content
  const dur = mono.length / pcm.sampleRate;
  if (dur > 3 && dur < 90) score += 0.5;

  return { score, rms, peak, crest, silenceRatio, clipRatio, notes };
}

export function pickBestTake<T extends { pcm: PcmStereo }>(
  takes: T[]
): { best: T; scores: TakeScore[]; index: number } {
  if (!takes.length) throw new Error("No takes to comp");
  const scores = takes.map((t) => scoreTake(t.pcm));
  let bestI = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i].score > scores[bestI].score) bestI = i;
  }
  return { best: takes[bestI], scores, index: bestI };
}

/**
 * Phrase-ish stitch: for each window, pick the take with highest local energy
 * among non-clipped frames. Crossfade 8ms. Only when 2+ takes same length-ish.
 */
function stitchBestPhrasesLegacy(takes: PcmStereo[], windowMs = 400): {
  pcm: PcmStereo;
  switches: number;
} {
  if (takes.length === 0) throw new Error("No takes");
  if (takes.length === 1) return { pcm: takes[0], switches: 0 };

  const sr = takes[0].sampleRate;
  const n = Math.min(...takes.map((t) => t.left.length));
  const win = Math.max(64, Math.floor((windowMs / 1000) * sr));
  const fade = Math.max(16, Math.floor(0.008 * sr));
  const out = cloneStereo({ left: new Float32Array(n), right: new Float32Array(n), sampleRate: sr });
  let switches = 0;
  let prev = 0;

  for (let start = 0; start < n; start += win) {
    const end = Math.min(n, start + win);
    let bestT = 0;
    let bestE = -1;
    for (let t = 0; t < takes.length; t++) {
      let e = 0;
      let clips = 0;
      for (let i = start; i < end; i++) {
        const a = Math.max(Math.abs(takes[t].left[i] || 0), Math.abs(takes[t].right[i] || 0));
        e += a * a;
        if (a > 0.98) clips++;
      }
      e = e / Math.max(1, end - start);
      if (clips > (end - start) * 0.01) e *= 0.2;
      if (e > bestE) {
        bestE = e;
        bestT = t;
      }
    }
    if (bestT !== prev) switches++;
    prev = bestT;

    for (let i = start; i < end; i++) {
      let g = 1;
      if (i - start < fade && start > 0) g = (i - start) / fade;
      if (end - i < fade) g = Math.min(g, (end - i) / fade);
      // Crossfade with previous material already in out for fade region
      const ol = out.left[i] || 0;
      const or_ = out.right[i] || 0;
      const nl = takes[bestT].left[i] || 0;
      const nr = takes[bestT].right[i] || 0;
      if (i - start < fade && start > 0) {
        out.left[i] = ol * (1 - g) + nl * g;
        out.right[i] = or_ * (1 - g) + nr * g;
      } else {
        out.left[i] = nl;
        out.right[i] = nr;
      }
    }
  }
  return { pcm: out, switches };
}

// ---------------------------------------------------------------------------
// Phrase-aware comping (AP_PHRASE_COMP=0 restores the legacy loudest-window stitch)
// ---------------------------------------------------------------------------

export function phraseCompEnabled(): boolean {
  return process.env.AP_PHRASE_COMP !== "0";
}

const PC_HOP_SEC = 0.005;
/** Shared silence: combined envelope below -45 dBFS. */
const PC_SILENT = Math.pow(10, -45 / 20);
/** A fallback switch point (no long silence) must stay below -30 dBFS across the crossfade. */
const PC_QUIET_MAX = Math.pow(10, -30 / 20);
const PC_MIN_SILENCE_SEC = 0.12;
const PC_SEARCH_SEC = 0.15;
const PC_MAX_LAG_SEC = 0.08;
const PC_FADE_SEC = 0.032;
const PC_MIN_PHRASE_SEC = 0.25;
/** Keep the current take when its cost is within 10% of the best. */
const PC_HYSTERESIS = 1.1;
const PC_MAX_MATCH_DB = 6;

export type PhraseCompPlan = {
  /** Phrase boundaries (sample indices, excluding 0 and n). */
  boundaries: number[];
  /** Selected take per phrase (boundaries.length + 1 entries). */
  choice: number[];
  /** Boundaries where the selected take changes (sample indices). */
  switchPoints: number[];
  /** Applied alignment per take, in samples (take read at i + lag). */
  lagsSamples: number[];
  /** Applied loudness-match gain per take (linear). */
  gains: number[];
  /** Aligned + loudness-matched takes, trimmed to n. */
  aligned: PcmStereo[];
  n: number;
  fadeSamples: number;
};

function hopEnvelope(pcm: PcmStereo, n: number, hop: number): Float32Array {
  const nH = Math.max(1, Math.ceil(n / hop));
  const env = new Float32Array(nH);
  for (let h = 0; h < nH; h++) {
    const s = h * hop;
    const e = Math.min(n, s + hop);
    let acc = 0;
    for (let i = s; i < e; i++) {
      const l = pcm.left[i] || 0;
      const r = pcm.right[i] || 0;
      acc += 0.5 * (l * l + r * r);
    }
    env[h] = Math.sqrt(acc / Math.max(1, e - s));
  }
  return env;
}

/** Lag (in hops) maximising the normalised cross-correlation of the two envelopes. */
function bestEnvelopeLag(ref: Float32Array, tk: Float32Array, maxLag: number): number {
  const m = Math.min(ref.length, tk.length);
  if (m < 8) return 0;
  let mr = 0;
  let mt = 0;
  for (let h = 0; h < m; h++) {
    mr += ref[h];
    mt += tk[h];
  }
  mr /= m;
  mt /= m;
  let best = 0;
  let bestC = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let c = 0;
    let er = 0;
    let et = 0;
    for (let h = 0; h < m; h++) {
      const k = h + lag;
      if (k < 0 || k >= m) continue;
      const a = ref[h] - mr;
      const b = tk[k] - mt;
      c += a * b;
      er += a * a;
      et += b * b;
    }
    const nc = er > 0 && et > 0 ? c / Math.sqrt(er * et) : -Infinity;
    if (nc > bestC + 1e-9 || (Math.abs(nc - bestC) <= 1e-9 && Math.abs(lag) < Math.abs(best))) {
      bestC = nc;
      best = lag;
    }
  }
  return Number.isFinite(bestC) ? best : 0;
}

function shiftedCopy(pcm: PcmStereo, n: number, lag: number, gain: number): PcmStereo {
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const len = Math.min(pcm.left.length, pcm.right.length);
  for (let i = 0; i < n; i++) {
    const j = i + lag;
    if (j >= 0 && j < len) {
      left[i] = (pcm.left[j] || 0) * gain;
      right[i] = (pcm.right[j] || 0) * gain;
    }
  }
  return { left, right, sampleRate: pcm.sampleRate };
}

/** RMS over 50 ms blocks above -45 dBFS (0 when nothing is active). */
function activeRmsStereo(pcm: PcmStereo, n: number): number {
  const block = Math.max(64, Math.floor(pcm.sampleRate * 0.05));
  const gateSq = PC_SILENT * PC_SILENT;
  let sum = 0;
  let count = 0;
  for (let s = 0; s < n; s += block) {
    const e = Math.min(n, s + block);
    let bs = 0;
    for (let i = s; i < e; i++) {
      const l = pcm.left[i] || 0;
      const r = pcm.right[i] || 0;
      bs += 0.5 * (l * l + r * r);
    }
    if (e > s && bs / (e - s) > gateSq) {
      sum += bs;
      count += e - s;
    }
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

/**
 * Stability cost of one phrase of one take (lower = steadier/cleaner, NOT louder):
 * spectral-flux proxy (hop-to-hop change of the HF/total energy ratio), level
 * steadiness (dB std over active hops) and clipped samples.
 */
function phraseCost(pcm: PcmStereo, a: number, b: number, hop: number): { cost: number; active: number } {
  let prevBright: number | null = null;
  let fluxSum = 0;
  let fluxN = 0;
  let clips = 0;
  const levels: number[] = [];
  let hops = 0;
  for (let s = a; s < b; s += hop) {
    const e = Math.min(b, s + hop);
    let en = 0;
    let df = 0;
    for (let i = s; i < e; i++) {
      const l = pcm.left[i] || 0;
      const r = pcm.right[i] || 0;
      const m = 0.5 * (l + r);
      const pm = i > 0 ? 0.5 * ((pcm.left[i - 1] || 0) + (pcm.right[i - 1] || 0)) : m;
      en += m * m;
      df += (m - pm) * (m - pm);
      if (Math.max(Math.abs(l), Math.abs(r)) >= 0.98) clips++;
    }
    hops++;
    const rms = Math.sqrt(en / Math.max(1, e - s));
    if (rms > PC_SILENT) {
      levels.push(20 * Math.log10(rms));
      const bright = Math.log10((df + 1e-12) / (en + 1e-12));
      if (prevBright !== null) {
        fluxSum += Math.abs(bright - prevBright);
        fluxN++;
      }
      prevBright = bright;
    } else {
      prevBright = null;
    }
  }
  const flux = fluxN ? fluxSum / fluxN : 0;
  let levelStd = 0;
  if (levels.length > 1) {
    const mean = levels.reduce((x, y) => x + y, 0) / levels.length;
    let v = 0;
    for (const d of levels) v += (d - mean) * (d - mean);
    levelStd = Math.sqrt(v / levels.length);
  }
  const clipFrac = clips / Math.max(1, b - a);
  return {
    cost: flux + 0.04 * levelStd + 400 * clipFrac,
    active: hops ? levels.length / hops : 0,
  };
}

/** Plan a phrase-aware comp (exported for tests). takes[0] is the reference take. */
export function planPhraseComp(takes: PcmStereo[], windowMs = 450): PhraseCompPlan {
  if (takes.length < 2) throw new Error("planPhraseComp needs 2+ takes");
  const sr = takes[0].sampleRate;
  for (const t of takes) {
    if (t.sampleRate !== sr) throw new Error("planPhraseComp: sample rate mismatch");
  }
  const n = Math.min(...takes.map((t) => Math.min(t.left.length, t.right.length)));
  const hop = Math.max(16, Math.round(PC_HOP_SEC * sr));
  const fadeSamples = Math.max(32, Math.round(PC_FADE_SEC * sr));
  const halfFade = Math.floor(fadeSamples / 2);

  // (c) Align every take to the reference by envelope cross-correlation (max ±80 ms)
  const refEnv = hopEnvelope(takes[0], n, hop);
  const maxLagHops = Math.max(1, Math.round(PC_MAX_LAG_SEC / PC_HOP_SEC));
  const lagsSamples: number[] = [0];
  for (let t = 1; t < takes.length; t++) {
    const lag = bestEnvelopeLag(refEnv, hopEnvelope(takes[t], n, hop), maxLagHops);
    lagsSamples.push(lag * hop);
  }
  // (e) Loudness-match takes to the reference (active RMS, max ±6 dB)
  const refActive = activeRmsStereo(takes[0], n);
  const gains: number[] = [1];
  const aligned: PcmStereo[] = [shiftedCopy(takes[0], n, 0, 1)];
  for (let t = 1; t < takes.length; t++) {
    const tmp = shiftedCopy(takes[t], n, lagsSamples[t], 1);
    const act = activeRmsStereo(tmp, n);
    let g = 1;
    if (refActive > 0 && act > 0) {
      const lim = Math.pow(10, PC_MAX_MATCH_DB / 20);
      g = Math.max(1 / lim, Math.min(lim, refActive / act));
    }
    if (g !== 1) {
      for (let i = 0; i < n; i++) {
        tmp.left[i] *= g;
        tmp.right[i] *= g;
      }
    }
    gains.push(g);
    aligned.push(tmp);
  }

  // (a) Shared silences / quiet points on the combined (max) envelope
  const envs = aligned.map((p) => hopEnvelope(p, n, hop));
  const nH = envs[0].length;
  const comb = new Float32Array(nH);
  for (let h = 0; h < nH; h++) {
    let m = 0;
    for (const e of envs) if (e[h] > m) m = e[h];
    comb[h] = m;
  }
  const spanQuiet = (centerSample: number): boolean => {
    const h0 = Math.max(0, Math.floor((centerSample - halfFade) / hop));
    const h1 = Math.min(nH - 1, Math.floor((centerSample + halfFade) / hop));
    for (let h = h0; h <= h1; h++) if (comb[h] >= PC_QUIET_MAX) return false;
    return true;
  };
  const edge = fadeSamples + hop;
  const cands: number[] = [];
  const minRun = Math.max(1, Math.ceil(PC_MIN_SILENCE_SEC / PC_HOP_SEC));
  let runStart = -1;
  for (let h = 0; h <= nH; h++) {
    const silent = h < nH && comb[h] < PC_SILENT;
    if (silent && runStart < 0) runStart = h;
    if (!silent && runStart >= 0) {
      if (h - runStart >= minRun) {
        const center = Math.round(((runStart + h) / 2) * hop);
        if (center > edge && center < n - edge) cands.push(center);
      }
      runStart = -1;
    }
  }
  // Fallback: quietest point within ±150 ms of each regular candidate when no silence is near.
  const winHops = Math.max(1, Math.round(windowMs / 1000 / PC_HOP_SEC));
  const searchHops = Math.max(1, Math.round(PC_SEARCH_SEC / PC_HOP_SEC));
  const silenceCands = cands.slice();
  for (let c = winHops; c < nH - 1; c += winHops) {
    const cs = c * hop;
    if (silenceCands.some((b) => Math.abs(b - cs) < (winHops * hop) / 2)) continue;
    let bestH = -1;
    let bestV = Infinity;
    for (let h = Math.max(0, c - searchHops); h <= Math.min(nH - 1, c + searchHops); h++) {
      if (comb[h] < bestV) {
        bestV = comb[h];
        bestH = h;
      }
    }
    if (bestH < 0) continue;
    const center = bestH * hop + Math.floor(hop / 2);
    if (center > edge && center < n - edge && spanQuiet(center)) cands.push(center);
  }
  cands.sort((x, y) => x - y);
  const minPhrase = Math.round(PC_MIN_PHRASE_SEC * sr);
  const boundaries: number[] = [];
  let last = 0;
  for (const b of cands) {
    if (b - last < minPhrase || n - b < minPhrase) continue;
    if (!spanQuiet(b)) continue;
    boundaries.push(b);
    last = b;
  }

  // (b) Choose per phrase by stability, with 10% hysteresis to minimise switches
  const edges = [0, ...boundaries, n];
  const choice: number[] = [];
  let cur = 0;
  for (let p = 0; p + 1 < edges.length; p++) {
    const a = edges[p];
    const b = edges[p + 1];
    const scored = aligned.map((pcm) => phraseCost(pcm, a, b, hop));
    const maxActive = Math.max(...scored.map((s) => s.active));
    const costs = scored.map((s) => s.cost + 3 * (maxActive - s.active));
    let best = 0;
    for (let t = 1; t < costs.length; t++) if (costs[t] < costs[best]) best = t;
    if (!(costs[cur] <= costs[best] * PC_HYSTERESIS + 1e-9)) cur = best;
    choice.push(cur);
  }
  const switchPoints: number[] = [];
  for (let p = 1; p < choice.length; p++) {
    if (choice[p] !== choice[p - 1]) switchPoints.push(boundaries[p - 1]);
  }
  return { boundaries, choice, switchPoints, lagsSamples, gains, aligned, n, fadeSamples };
}

/** Render a plan: whole phrases from the chosen take, equal-power crossfades at switches. */
export function renderPhraseComp(plan: PhraseCompPlan): PcmStereo {
  const { aligned, n, boundaries, choice, fadeSamples } = plan;
  const sr = aligned[0].sampleRate;
  const out: PcmStereo = { left: new Float32Array(n), right: new Float32Array(n), sampleRate: sr };
  const edges = [0, ...boundaries, n];
  for (let p = 0; p + 1 < edges.length; p++) {
    const src = aligned[choice[p]];
    out.left.set(src.left.subarray(edges[p], edges[p + 1]), edges[p]);
    out.right.set(src.right.subarray(edges[p], edges[p + 1]), edges[p]);
  }
  const half = Math.floor(fadeSamples / 2);
  for (let p = 1; p < choice.length; p++) {
    if (choice[p] === choice[p - 1]) continue;
    const b = boundaries[p - 1];
    const A = aligned[choice[p - 1]];
    const B = aligned[choice[p]];
    const f0 = Math.max(0, b - half);
    const f1 = Math.min(n, b + half);
    const len = Math.max(1, f1 - f0);
    for (let i = f0; i < f1; i++) {
      const x = ((i - f0) / len) * (Math.PI / 2);
      const gOut = Math.cos(x);
      const gIn = Math.sin(x);
      out.left[i] = A.left[i] * gOut + B.left[i] * gIn;
      out.right[i] = A.right[i] * gOut + B.right[i] * gIn;
    }
  }
  return out;
}

/**
 * Comp 2+ similar takes. Phrase-aware by default: takes are aligned and loudness
 * matched, switches happen only at shared silences / quiet points, phrases are chosen
 * by stability (not loudness) and joined with 32 ms equal-power crossfades.
 * Any failure (or AP_PHRASE_COMP=0) falls back to the legacy window stitch.
 */
export function stitchBestPhrases(takes: PcmStereo[], windowMs = 400): {
  pcm: PcmStereo;
  switches: number;
} {
  if (takes.length === 0) throw new Error("No takes");
  if (takes.length === 1) return { pcm: takes[0], switches: 0 };
  const sr = takes[0].sampleRate;
  const n = Math.min(...takes.map((t) => t.left.length));
  if (phraseCompEnabled() && n >= sr * 0.5) {
    try {
      const plan = planPhraseComp(takes, windowMs);
      const pcm = renderPhraseComp(plan);
      return { pcm, switches: plan.switchPoints.length };
    } catch (e) {
      console.warn("[comping] phrase comp failed — legacy stitch", e instanceof Error ? e.message : e);
    }
  }
  return stitchBestPhrasesLegacy(takes, windowMs);
}
