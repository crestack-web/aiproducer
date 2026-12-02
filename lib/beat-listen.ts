import "server-only";
import { downloadStorageOrUrl } from "@/lib/audio/roex-assets";
import { normalizeToInternalPcm } from "@/lib/ap-engine/ingestion/normalize";
import { barMsFor, energyByBar, normalizeBpm } from "@/lib/song-form";

export type BeatListen = { barEnergy: number[]; durationMs: number };

/**
 * Decode the beat and measure its energy bar by bar, so the plan can follow
 * what the beat actually does (intro, drops, hooks, outro). Never throws:
 * returns null when the audio can't be read in time, and the plan falls back
 * to the genre form on the bar grid.
 */
export async function listenToBeat(
  audioPath: string | null | undefined,
  bpm: number | null | undefined,
  timeoutMs = 20_000
): Promise<BeatListen | null> {
  if (!audioPath) return null;
  const work = (async (): Promise<BeatListen | null> => {
    const buf = await downloadStorageOrUrl(String(audioPath));
    const norm = await normalizeToInternalPcm(buf, String(audioPath));
    const { left, right, sampleRate } = norm.pcm;
    const mono = new Float32Array(left.length);
    for (let i = 0; i < left.length; i++) mono[i] = 0.5 * ((left[i] || 0) + (right[i] ?? left[i] ?? 0));
    const barEnergy = energyByBar(mono, sampleRate, barMsFor(normalizeBpm(bpm)));
    return { barEnergy, durationMs: norm.durationMs };
  })();
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), timeoutMs));
  try {
    return await Promise.race([work.catch(() => null), timeout]);
  } catch {
    return null;
  }
}
