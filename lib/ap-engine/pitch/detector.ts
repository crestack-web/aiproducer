/**
 * YIN fundamental-frequency detector for monophonic vocals.
 * Pure TypeScript — no ML / GPU deps.
 */
import type { PitchFrame } from "./types";

const YIN_THRESHOLD = 0.15;
const MIN_HZ = 70;
const MAX_HZ = 1000;

export function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function centsBetween(aHz: number, bHz: number): number {
  if (aHz <= 0 || bHz <= 0) return 0;
  return 1200 * Math.log2(aHz / bHz);
}

function fftInPlace(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const a = i + j;
        const b = a + half;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr;
        im[b] = im[a] - vi;
        re[a] += vr;
        im[a] += vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export function detectPitchYin(
  mono: Float32Array,
  sampleRate: number,
  opts?: { hopMs?: number; frameMs?: number; threshold?: number }
): PitchFrame[] {
  const hopMs = opts?.hopMs ?? 10;
  const frameMs = opts?.frameMs ?? 40;
  const threshold = opts?.threshold ?? YIN_THRESHOLD;
  const hop = Math.max(1, Math.floor((sampleRate * hopMs) / 1000));
  const frameSize = Math.max(64, Math.floor((sampleRate * frameMs) / 1000));
  const tauMax = Math.min(frameSize - 2, Math.floor(sampleRate / MIN_HZ));
  const tauMin = Math.max(2, Math.floor(sampleRate / MAX_HZ));
  const frames: PitchFrame[] = [];
  const yinBuffer = new Float32Array(tauMax + 1);
  let fftN = 1;
  while (fftN < frameSize * 2) fftN <<= 1;
  const fre = new Float64Array(fftN);
  const fim = new Float64Array(fftN);
  const sq = new Float64Array(frameSize + 1);

  for (let start = 0; start + frameSize < mono.length; start += hop) {
    const time = start / sampleRate;
    let energy = 0;
    for (let i = 0; i < frameSize; i++) {
      const v = mono[start + i] || 0;
      energy += v * v;
    }
    energy = Math.sqrt(energy / frameSize);
    if (energy < 0.008) {
      frames.push({ time, frequencyHz: null, midiNote: null, confidence: 0, voiced: false });
      continue;
    }

    // Difference function d(tau) = E0(tau) + E1(tau) - 2 r(tau), with the
    // autocorrelation r computed by FFT (same values as the direct double loop,
    // roughly 10x faster so Auto-Tune can also run during playback).
    for (let i = 0; i < fftN; i++) {
      fre[i] = i < frameSize ? mono[start + i] || 0 : 0;
      fim[i] = 0;
    }
    fftInPlace(fre, fim, false);
    for (let i = 0; i < fftN; i++) {
      fre[i] = fre[i] * fre[i] + fim[i] * fim[i];
      fim[i] = 0;
    }
    fftInPlace(fre, fim, true);
    // prefix sums of squares for the two partial energies
    sq[0] = 0;
    for (let i = 0; i < frameSize; i++) {
      const v = mono[start + i] || 0;
      sq[i + 1] = sq[i] + v * v;
    }
    yinBuffer[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      const e0 = sq[frameSize - tau];
      const e1 = sq[frameSize] - sq[tau];
      const d = e0 + e1 - 2 * (fre[tau] / fftN);
      yinBuffer[tau] = d > 0 ? d : 0;
    }

    let running = 0;
    yinBuffer[0] = 1;
    for (let tau = 1; tau <= tauMax; tau++) {
      running += yinBuffer[tau];
      yinBuffer[tau] = running > 0 ? (yinBuffer[tau] * tau) / running : 1;
    }

    let tauEstimate = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (yinBuffer[tau] < threshold) {
        while (tau + 1 <= tauMax && yinBuffer[tau + 1] < yinBuffer[tau]) tau++;
        tauEstimate = tau;
        break;
      }
    }

    if (tauEstimate < 0) {
      let minVal = 1;
      let minTau = -1;
      for (let tau = tauMin; tau <= tauMax; tau++) {
        if (yinBuffer[tau] < minVal) {
          minVal = yinBuffer[tau];
          minTau = tau;
        }
      }
      if (minTau > 0 && minVal < 0.45) tauEstimate = minTau;
    }

    if (tauEstimate <= 0) {
      frames.push({ time, frequencyHz: null, midiNote: null, confidence: 0, voiced: false });
      continue;
    }

    const x0 = tauEstimate > 0 ? yinBuffer[tauEstimate - 1] : yinBuffer[tauEstimate];
    const x1 = yinBuffer[tauEstimate];
    const x2 = tauEstimate + 1 <= tauMax ? yinBuffer[tauEstimate + 1] : yinBuffer[tauEstimate];
    const denom = 2 * (2 * x1 - x2 - x0);
    const betterTau = denom !== 0 ? tauEstimate + (x2 - x0) / denom : tauEstimate;
    const hz = sampleRate / Math.max(1e-6, betterTau);

    if (hz < MIN_HZ || hz > MAX_HZ || !Number.isFinite(hz)) {
      frames.push({ time, frequencyHz: null, midiNote: null, confidence: 0, voiced: false });
      continue;
    }

    const conf = Math.max(0, Math.min(1, 1 - yinBuffer[tauEstimate]));
    const voiced = conf >= 0.35 && energy >= 0.012;
    frames.push({
      time,
      frequencyHz: voiced ? hz : null,
      midiNote: voiced ? hzToMidi(hz) : null,
      confidence: conf,
      voiced,
    });
  }
  return frames;
}
