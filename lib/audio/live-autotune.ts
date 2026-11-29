/**
 * Console playback Auto-Tune: the same polishVocalLayer pass Produce runs, with
 * the same panel mapping (autotune-params), computed in a Web Worker and cached
 * per take + settings so it only runs once per change.
 */
import { polishVocalLayer } from "@/lib/ap-engine/pitch";
import type { VocalRole } from "@/lib/ap-engine/roles";
import {
  autoTunePolishOptions,
  autoTuneSignature,
  type AutoTunePolishOptions,
} from "@/lib/ap-engine/pitch/autotune-params";

export type TunedChannels = { left: Float32Array; right: Float32Array; applied: boolean };

let worker: Worker | null = null;
let workerBroken = false;
let seq = 0;
const waiting = new Map<number, (r: TunedChannels | null) => void>();

function getWorker(): Worker | null {
  if (workerBroken || typeof window === "undefined" || typeof Worker === "undefined") return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL("./autotune.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent) => {
      const d = e.data as { id: number; ok: boolean; applied?: boolean; left?: Float32Array; right?: Float32Array };
      const cb = waiting.get(d.id);
      if (!cb) return;
      waiting.delete(d.id);
      if (!d.ok) cb(null);
      else if (d.applied && d.left && d.right) cb({ left: d.left, right: d.right, applied: true });
      else cb({ left: new Float32Array(0), right: new Float32Array(0), applied: false });
    };
    worker.onerror = () => {
      workerBroken = true;
      for (const cb of waiting.values()) cb(null);
      waiting.clear();
      try { worker?.terminate(); } catch { /* */ }
      worker = null;
    };
    return worker;
  } catch {
    workerBroken = true;
    return null;
  }
}

function runInline(left: Float32Array, right: Float32Array, sampleRate: number, role: VocalRole, opts: AutoTunePolishOptions): TunedChannels | null {
  try {
    const r = polishVocalLayer({ pcm: { left, right, sampleRate }, role, ...opts });
    if (r.applied && r.pcm) return { left: r.pcm.left, right: r.pcm.right, applied: true };
    return { left: new Float32Array(0), right: new Float32Array(0), applied: false };
  } catch {
    return null;
  }
}

/** Tune raw channels (worker when available, otherwise inline after a tick). */
export function tuneChannels(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  role: VocalRole,
  fx: Record<string, unknown>
): Promise<TunedChannels | null> {
  const opts = autoTunePolishOptions(fx, role);
  const w = getWorker();
  if (!w) {
    return new Promise((res) => setTimeout(() => res(runInline(left, right, sampleRate, role, opts)), 0));
  }
  const id = ++seq;
  return new Promise((res) => {
    waiting.set(id, res);
    try {
      const l = new Float32Array(left);
      const r = new Float32Array(right);
      w.postMessage({ id, left: l, right: r, sampleRate, role, opts }, [l.buffer, r.buffer]);
    } catch {
      waiting.delete(id);
      res(runInline(left, right, sampleRate, role, opts));
    }
  });
}

type Entry = { promise: Promise<AudioBuffer | null>; result?: AudioBuffer | null };
const cache = new Map<string, Entry>();
const MAX_CACHE = 24;

export function liveAutoTuneKey(url: string, fx: Record<string, unknown>, role: VocalRole): string {
  return `${url}#${autoTuneSignature(fx, role)}`;
}

/** Already-finished tuned buffer for this take + settings, if any (sync). */
export function getTunedBuffer(url: string, fx: Record<string, unknown>, role: VocalRole): AudioBuffer | null | undefined {
  const e = cache.get(liveAutoTuneKey(url, fx, role));
  return e ? e.result : undefined;
}

/**
 * Start (or join) tuning of a decoded take. Resolves to the tuned buffer, or to
 * the source when there was nothing to correct, or null on failure.
 */
export function ensureTunedBuffer(
  ctx: BaseAudioContext,
  url: string,
  source: AudioBuffer,
  fx: Record<string, unknown>,
  role: VocalRole
): Promise<AudioBuffer | null> {
  const key = liveAutoTuneKey(url, fx, role);
  const hit = cache.get(key);
  if (hit) return hit.promise;
  const left = source.getChannelData(0);
  const right = source.numberOfChannels > 1 ? source.getChannelData(1) : left;
  const entry: Entry = {
    promise: tuneChannels(left, right, source.sampleRate, role, fx).then((t) => {
      let out: AudioBuffer | null = null;
      if (t && !t.applied) out = source;
      else if (t && t.applied) {
        out = ctx.createBuffer(source.numberOfChannels, source.length, source.sampleRate);
        const n = Math.min(source.length, t.left.length);
        const l = new Float32Array(source.length);
        l.set(t.left.subarray(0, n));
        out.copyToChannel(l as unknown as Float32Array<ArrayBuffer>, 0);
        if (source.numberOfChannels > 1) {
          const r = new Float32Array(source.length);
          r.set(t.right.subarray(0, n));
          out.copyToChannel(r as unknown as Float32Array<ArrayBuffer>, 1);
        }
      }
      entry.result = out;
      if (!out) cache.delete(key); // allow retry after a failure
      return out;
    }),
  };
  cache.set(key, entry);
  while (cache.size > MAX_CACHE) {
    const first = cache.keys().next().value as string | undefined;
    if (!first) break;
    cache.delete(first);
  }
  return entry.promise;
}
