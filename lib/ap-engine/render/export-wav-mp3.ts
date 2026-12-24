import { encodeStereoWav } from "../dsp";
import type { PcmStereo } from "../types";
import { writeFile, unlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { randomBytes } from "crypto";
import { FFMPEG_MAX_DURATION_SEC, resolveFfmpegBin, runFfmpeg } from "@/lib/audio/convert-to-wav";

export function exportWav(pcm: PcmStereo): Buffer {
  return encodeStereoWav(pcm);
}

/**
 * Convert an existing WAV buffer to 320k MP3 via ffmpeg (libmp3lame).
 * Used by download-on-demand and produce export when PCM is not in memory.
 */
export async function wavBufferToMp3(wav: Buffer): Promise<Buffer | null> {
  if (!wav?.length) return null;
  const bin = await resolveFfmpegBin();
  if (!bin) {
    console.warn("[exportMp3] no ffmpeg binary — cannot encode MP3");
    return null;
  }
  const id = randomBytes(6).toString("hex");
  const inPath = join(tmpdir(), `ap-out-${id}.wav`);
  const outPath = join(tmpdir(), `ap-out-${id}.mp3`);
  try {
    await writeFile(inPath, wav);
    await runFfmpeg(
      bin,
      [
        "-nostdin",
        "-protocol_whitelist",
        "file",
        "-i",
        inPath,
        "-t",
        String(FFMPEG_MAX_DURATION_SEC),
        "-vn",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        "320k",
        "-q:a",
        "0",
        "-ar",
        "44100",
        outPath,
      ],
      { timeoutMs: 180_000 }
    );
    const { readFile } = await import("fs/promises");
    const mp3 = await readFile(outPath);
    return mp3.length > 0 ? mp3 : null;
  } catch (e) {
    console.warn("[exportMp3] encode failed", e instanceof Error ? e.message : e);
    return null;
  } finally {
    await unlink(inPath).catch(() => undefined);
    await unlink(outPath).catch(() => undefined);
  }
}

export async function exportMp3(pcm: PcmStereo): Promise<Buffer | null> {
  // 24-bit intermediate (was 16-bit dithered — pointless generation loss).
  const wav = encodeStereoWav(pcm, 24);
  return wavBufferToMp3(wav);
}
