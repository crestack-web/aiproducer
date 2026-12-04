/**
 * High-quality windowed-sinc resampler (pure TS, Kaiser window, polyphase table).
 *
 * - Cutoff = 0.95 * min(Nyquist_in, Nyquist_out): when downsampling the kernel is
 *   widened/scaled so content above the new Nyquist is attenuated (anti-aliasing).
 * - 32 taps per side at the lower of the two rates, Kaiser beta 8.6 (~80 dB stopband).
 * - Kernel rows are precomputed for 1024 fractional phases and cached per rate pair;
 *   each row is normalised to unity DC gain.
 *
 * AP_SINC_RESAMPLE=0 restores the legacy linear interpolation (see normalize.ts).
 */

export type SincResampleOptions = {
  /** Taps per side at the lower rate (8..64, default 32). */
  halfTaps?: number;
  /** Fractional phases in the polyphase table (64..4096, default 1024). */
  phases?: number;
  /** Kaiser window beta (default 8.6). */
  beta?: number;
  /** Cutoff as a fraction of the lower Nyquist (default 0.95). */
  cutoff?: number;
};

type SincKernel = {
  table: Float32Array;
  taps: number;
  half: number;
  phases: number;
};

const kernelCache = new Map<string, SincKernel>();

export function sincResampleEnabled(): boolean {
  return process.env.AP_SINC_RESAMPLE !== "0";
}

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const hx = x / 2;
  for (let k = 1; k < 60; k++) {
    const r = hx / k;
    term *= r * r;
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

function buildKernel(fromRate: number, toRate: number, o: SincResampleOptions): SincKernel {
  const halfTaps = Math.max(8, Math.min(64, Math.round(o.halfTaps ?? 32)));
  const phases = Math.max(64, Math.min(4096, Math.round(o.phases ?? 1024)));
  const beta = typeof o.beta === "number" && o.beta > 0 ? o.beta : 8.6;
  const cutoff = typeof o.cutoff === "number" && o.cutoff > 0 && o.cutoff <= 1 ? o.cutoff : 0.95;
  // Downsampling factor (>1 only when the output rate is lower).
  const down = toRate < fromRate ? fromRate / toRate : 1;
  // Cutoff in cycles per INPUT sample.
  const fc = (cutoff * 0.5) / down;
  // Kernel half-width in input samples.
  const halfWidth = halfTaps * down;
  const half = Math.min(512, Math.ceil(halfWidth));
  const taps = 2 * half;
  const table = new Float32Array((phases + 1) * taps);
  const i0b = besselI0(beta);
  for (let p = 0; p <= phases; p++) {
    const frac = p / phases;
    const row = p * taps;
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      // Input sample (i0 + k - half + 1) sits at offset t from the read position x = i0 + frac.
      const t = k - half + 1 - frac;
      const u = t / halfWidth;
      let v = 0;
      if (Math.abs(u) < 1) {
        const arg = 2 * fc * t;
        const s = Math.abs(arg) < 1e-9 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
        v = (2 * fc * s * besselI0(beta * Math.sqrt(1 - u * u))) / i0b;
      }
      table[row + k] = v;
      sum += v;
    }
    if (Math.abs(sum) > 1e-12) {
      for (let k = 0; k < taps; k++) table[row + k] = table[row + k] / sum;
    }
  }
  return { table, taps, half, phases };
}

function kernelFor(fromRate: number, toRate: number, o: SincResampleOptions): SincKernel {
  const key = [fromRate, toRate, o.halfTaps ?? 32, o.phases ?? 1024, o.beta ?? 8.6, o.cutoff ?? 0.95].join(":");
  const hit = kernelCache.get(key);
  if (hit) return hit;
  const k = buildKernel(fromRate, toRate, o);
  if (kernelCache.size > 16) kernelCache.clear();
  kernelCache.set(key, k);
  return k;
}

/**
 * Resample one channel. Output length matches the legacy linear resampler
 * (max(1, floor(len * to / from))) so downstream timing is unchanged.
 */
export function resampleSinc(
  input: Float32Array,
  fromRate: number,
  toRate: number,
  opts: SincResampleOptions = {}
): Float32Array {
  if (!(fromRate > 0) || !(toRate > 0) || !Number.isFinite(fromRate) || !Number.isFinite(toRate)) {
    throw new Error("resampleSinc: invalid sample rate");
  }
  if (fromRate === toRate) return new Float32Array(input);
  const ratio = toRate / fromRate;
  const outLen = Math.max(1, Math.floor(input.length * ratio));
  const out = new Float32Array(outLen);
  const n = input.length;
  if (n === 0) return out;
  const { table, taps, half, phases } = kernelFor(fromRate, toRate, opts);
  const step = fromRate / toRate;
  for (let j = 0; j < outLen; j++) {
    const x = j * step;
    const i0 = Math.floor(x);
    const p = Math.round((x - i0) * phases);
    const row = p * taps;
    const base = i0 - half + 1;
    let acc = 0;
    if (base >= 0 && base + taps <= n) {
      for (let k = 0; k < taps; k++) acc += input[base + k] * table[row + k];
    } else {
      for (let k = 0; k < taps; k++) {
        const idx = base + k;
        if (idx >= 0 && idx < n) acc += input[idx] * table[row + k];
      }
    }
    out[j] = Number.isFinite(acc) ? acc : 0;
  }
  return out;
}
