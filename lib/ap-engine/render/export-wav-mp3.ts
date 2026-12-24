import { encodeStereoWav } from "../dsp";
import type { PcmStereo } from "../types";
import { writeFile, unlink } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { randomBytes } from "crypto";
import { FFMPEG_MAX_DURATION_SEC, resolveFfmpegBin, runFfmpeg } from "@/lib/audio/convert-to-wav";

export function exportWav(pcm: PcmStereo, bitDepth: 16 | 24 = 24): Buffer {
  // Default 24-bit like the Produce master. The old 16-bit default silently
  // downgraded every tweak render (which replaces the paid master) and the
  // full-engine master; 16-bit remains available explicitly (dithered).
  return encodeStereoWav(pcm, bitDepth);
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
        // No -q:a (conflicts with CBR bitrate) and no forced 44.1 kHz
        // resample: a 48 kHz master stays 48 kHz in MP3.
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
