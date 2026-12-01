/**
 * Lossless vocal capture (DAW-grade path).
 *
 * MediaRecorder only produces lossy AAC/Opus. A DAW records uncompressed PCM,
 * so this taps the raw mic stream with an AudioWorklet and keeps every sample
 * as Float32 at the device's native rate (usually 48 kHz). On stop it writes a
 * 24-bit PCM mono WAV — no lossy generation, no browser gain, no resampling.
 *
 * Channel handling: interfaces often expose In 1 / In 2. We keep up to two
 * channels and pick the live one (or average genuinely shared signals), so a
 * mic on one input is never halved or summed into clipping.
 *
 * Returns null whenever the platform can't do this (no AudioWorklet, context
 * stays suspended, take too long) so callers fall back to MediaRecorder.
 */

export type PcmTake = {
  blob: Blob;
  sampleRate: number;
  durationSec: number;
  frames: number;
  bitDepth: 24;
  peakDbfs: number;
  rmsDbfs: number;
  clippedSamples: number;
  channelUsed: "mono" | "left" | "right" | "average";
};

export type PcmCapture = {
  sampleRate: number;
  start: () => void;
  stop: () => Promise<PcmTake | null>;
  dispose: () => void;
};

/** Hard cap so very long takes cannot exhaust phone memory (falls back to MediaRecorder). */
const MAX_SECONDS = 12 * 60;

const WORKLET_SRC = `
class ApPcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.size = 4096;
    this.bufs = null;
    this.n = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'start') { this.on = true; }
      else if (e.data === 'stop') { this.on = false; this.flush(); this.port.postMessage({ done: true }); }
    };
  }
  flush() {
    if (this.bufs && this.n > 0) {
      const out = this.bufs.map((b) => b.slice(0, this.n));
      this.port.postMessage({ chs: out }, out.map((a) => a.buffer));
    }
    this.bufs = null; this.n = 0;
  }
  process(inputs) {
    const inp = inputs[0];
    if (!this.on || !inp || inp.length === 0) return true;
    const chCount = Math.min(2, inp.length);
    const frames = inp[0].length;
    if (!this.bufs || this.bufs.length !== chCount) {
      this.flush();
      this.bufs = [];
      for (let c = 0; c < chCount; c++) this.bufs.push(new Float32Array(this.size));
      this.n = 0;
    }
    let off = 0;
    while (off < frames) {
      const take = Math.min(frames - off, this.size - this.n);
      for (let c = 0; c < chCount; c++) this.bufs[c].set(inp[c].subarray(off, off + take), this.n);
      this.n += take; off += take;
      if (this.n >= this.size) {
        const out = this.bufs;
        this.port.postMessage({ chs: out }, out.map((a) => a.buffer));
        this.bufs = [];
        for (let c = 0; c < chCount; c++) this.bufs.push(new Float32Array(this.size));
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('ap-pcm-tap', ApPcmTap);
`;

function concat(parts: Float32Array[], total: number): Float32Array {
  const out = new Float32Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p.subarray(0, Math.min(p.length, total - o)), o);
    o += p.length;
    if (o >= total) break;
  }
  return out;
}

function rms(x: Float32Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, x.length));
}

/** Pick the live input: a mic on In 1 only must not be halved; shared signals are averaged. */
export function chooseVocalChannel(
  chans: Float32Array[]
): { samples: Float32Array; channelUsed: PcmTake["channelUsed"] } {
  if (chans.length <= 1) return { samples: chans[0] ?? new Float32Array(0), channelUsed: "mono" };
  const [l, r] = chans;
  const rl = rms(l);
  const rr = rms(r);
  const hi = Math.max(rl, rr);
  const lo = Math.min(rl, rr);
  // Other side more than ~20 dB down → treat as empty input, keep the live one.
  if (hi <= 0 || lo / hi < 0.1) {
    return rl >= rr ? { samples: l, channelUsed: "left" } : { samples: r, channelUsed: "right" };
  }
  const n = Math.min(l.length, r.length);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (l[i] + r[i]) * 0.5;
  return { samples: out, channelUsed: "average" };
}

/** 24-bit PCM mono WAV (studio standard). TPDF dither is unnecessary at 24-bit. */
export function encodeWav24Mono(samples: Float32Array, sampleRate: number): Blob {
  const bytesPerSample = 3;
  const dataSize = samples.length * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  const w = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) u8[o + i] = s.charCodeAt(i);
  };
  w(0, "RIFF");
  v.setUint32(4, 36 + dataSize, true);
  w(8, "WAVE");
  w(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * bytesPerSample, true);
  v.setUint16(32, bytesPerSample, true);
  v.setUint16(34, 24, true);
  w(36, "data");
  v.setUint32(40, dataSize, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] || 0));
    let x = Math.round(s < 0 ? s * 8388608 : s * 8388607);
    if (x < 0) x += 0x1000000;
    u8[o] = x & 0xff;
    u8[o + 1] = (x >> 8) & 0xff;
    u8[o + 2] = (x >> 16) & 0xff;
    o += 3;
  }
  return new Blob([buf], { type: "audio/wav" });
}

export function analyzeTake(samples: Float32Array): { peakDbfs: number; rmsDbfs: number; clipped: number } {
  let peak = 0;
  let clipped = 0;
  let s2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    if (a >= 0.999) clipped++;
    s2 += samples[i] * samples[i];
  }
  const r = Math.sqrt(s2 / Math.max(1, samples.length));
  const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -120);
  return { peakDbfs: db(peak), rmsDbfs: db(r), clipped };
}

/** True when the take clipped enough to be audible (not a single stray sample). */
export function takeClippedAudibly(t: Pick<PcmTake, "clippedSamples" | "frames">): boolean {
  return t.clippedSamples >= Math.max(24, t.frames * 0.0002);
}

export async function createPcmCapture(stream: MediaStream): Promise<PcmCapture | null> {
  if (typeof window === "undefined") return null;
  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC || typeof AudioWorkletNode === "undefined") return null;
  if (!stream.getAudioTracks().length) return null;

  let ctx: AudioContext | null = null;
  let url: string | null = null;
  try {
    ctx = new AC({ latencyHint: "interactive" });
    if (!ctx.audioWorklet) throw new Error("no audioWorklet");
    url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));
    await ctx.audioWorklet.addModule(url);
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        /* checked below */
      }
    }
    if (ctx.state !== "running") throw new Error("context not running");

    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "ap-pcm-tap", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCountMode: "max",
      channelInterpretation: "discrete",
    });
    // Keep the node pulled by the graph without making any sound.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    src.connect(node);
    node.connect(sink);
    sink.connect(ctx.destination);

    const sampleRate = ctx.sampleRate;
    const maxFrames = Math.floor(sampleRate * MAX_SECONDS);
    const parts: Float32Array[][] = [];
    let frames = 0;
    let overflow = false;
    let doneResolve: (() => void) | null = null;

    node.port.onmessage = (e: MessageEvent) => {
      const d = e.data as { chs?: Float32Array[]; done?: boolean };
      if (d?.chs && d.chs.length) {
        if (frames + d.chs[0].length > maxFrames) {
          overflow = true;
          return;
        }
        // Normalise channel count across chunks (device can change mid-take).
        if (parts.length === 0) for (let c = 0; c < d.chs.length; c++) parts.push([]);
        for (let c = 0; c < parts.length; c++) parts[c].push(d.chs[c] ?? d.chs[0]);
        frames += d.chs[0].length;
      } else if (d?.done) {
        doneResolve?.();
      }
    };

    let disposed = false;
    const localCtx = ctx;
    const localUrl = url;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      try {
        src.disconnect();
        node.disconnect();
        sink.disconnect();
      } catch {
        /* ignore */
      }
      try {
        node.port.onmessage = null;
      } catch {
        /* ignore */
      }
      void localCtx.close().catch(() => undefined);
      if (localUrl) URL.revokeObjectURL(localUrl);
    };

    return {
      sampleRate,
      start: () => {
        try {
          node.port.postMessage("start");
        } catch {
          /* ignore */
        }
      },
      stop: async () => {
        if (disposed) return null;
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 1500);
          doneResolve = () => {
            clearTimeout(t);
            resolve();
          };
          try {
            node.port.postMessage("stop");
          } catch {
            clearTimeout(t);
            resolve();
          }
        });
        if (overflow || frames < sampleRate * 0.3 || parts.length === 0) return null;
        const chans = parts.map((p) => concat(p, frames));
        const { samples, channelUsed } = chooseVocalChannel(chans);
        const stats = analyzeTake(samples);
        return {
          blob: encodeWav24Mono(samples, sampleRate),
          sampleRate,
          durationSec: samples.length / sampleRate,
          frames: samples.length,
          bitDepth: 24,
          peakDbfs: stats.peakDbfs,
          rmsDbfs: stats.rmsDbfs,
          clippedSamples: stats.clipped,
          channelUsed,
        };
      },
      dispose,
    };
  } catch (e) {
    console.warn("[pcm-capture] lossless capture unavailable — using MediaRecorder", e);
    try {
      if (ctx) void ctx.close();
    } catch {
      /* ignore */
    }
    if (url) URL.revokeObjectURL(url);
    return null;
  }
}
