/// <reference lib="webworker" />
/**
 * Runs Produce's Auto-Tune (polishVocalLayer) off the main thread so Console
 * playback can play the tuned take without freezing the page.
 */
import { polishVocalLayer } from "@/lib/ap-engine/pitch";
import type { VocalRole } from "@/lib/ap-engine/roles";
import type { AutoTunePolishOptions } from "@/lib/ap-engine/pitch/autotune-params";

type Req = {
  id: number;
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  role: VocalRole;
  opts: AutoTunePolishOptions;
};

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, left, right, sampleRate, role, opts } = e.data;
  try {
    const r = polishVocalLayer({ pcm: { left, right, sampleRate }, role, ...opts });
    if (r.applied && r.pcm) {
      const l = r.pcm.left;
      const rr = r.pcm.right;
      (self as unknown as Worker).postMessage(
        { id, ok: true, applied: true, left: l, right: rr, notesCorrected: r.qc?.notesCorrected ?? 0 },
        [l.buffer, rr.buffer]
      );
    } else {
      (self as unknown as Worker).postMessage({ id, ok: true, applied: false });
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: String((err as Error)?.message || err) });
  }
};
