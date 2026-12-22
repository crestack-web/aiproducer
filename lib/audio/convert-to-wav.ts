/**
 * Server-side: convert phone/beat formats to stereo 16-bit WAV for RoEx.
 * Mixing (Automix/Tonn mixpreview) effectively needs WAV — MP3 is not reliable.
 */
import { spawn } from "child_process";
import { randomBytes } from "crypto";
import { access, readFile, stat, unlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { isWavBuffer } from "@/lib/audio/wav";

/** Max decoded duration accepted from a user file (30 minutes). */
export const FFMPEG_MAX_DURATION_SEC = 30 * 60;

function ffmpegTimeoutMs(): number {
  const n = Math.floor(Number(process.env.FFMPEG_TIMEOUT_MS));
  return Number.isFinite(n) && n > 0 ? n : 120_000;
}

/**
 * Run ffmpeg with a hard timeout (SIGKILL) and bounded stderr capture.
 * User-supplied audio must never hang a request/worker or balloon memory
 * via an endless stderr stream.
 */
export function runFfmpeg(
  bin: string,
  args: string[],
  opts?: { timeoutMs?: number }
): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? ffmpegTimeoutMs();
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      reject(new Error(`ffmpeg timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    proc.stderr?.on("data", (d) => {
      err = (err + String(d)).slice(-8192);
    });
    proc.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(err.slice(-500) || `ffmpeg exit ${code}`));
    });
  });
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/** Only return a binary that actually runs `-version`. */
export async function resolveFfmpegBin(): Promise<string | null> {
  const candidates: string[] = [];
  if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);

  // Prefer ffmpeg-static package path (works when traced into the serverless bundle)
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const staticPath = require("ffmpeg-static") as string | null;
    if (staticPath) candidates.push(staticPath);
  } catch {
    /* optional */
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const resolved = require.resolve("ffmpeg-static");
    // package entry is the binary path string file or index — also try sibling binary names
    if (resolved) {
      candidates.push(resolved);
      const pathMod = await import("path");
      const dir = pathMod.dirname(resolved);
      candidates.push(pathMod.join(dir, "ffmpeg"));
      candidates.push(pathMod.join(dir, "ffmpeg.exe"));
    }
  } catch {
    /* optional */
  }

  // cwd-relative paths common on Vercel after tracing
  candidates.push(
    process.cwd() + "/node_modules/ffmpeg-static/ffmpeg",
    process.cwd() + "/node_modules/ffmpeg-static/ffmpeg.exe",
    "/var/task/node_modules/ffmpeg-static/ffmpeg",
    "/usr/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "ffmpeg"
  );

  const tried: string[] = [];
  for (const candidate of candidates) {
    if (!candidate || tried.includes(candidate)) continue;
    tried.push(candidate);
    if (candidate.includes("/") && !(await pathExists(candidate))) continue;
    try {
      if (candidate.includes("node_modules") || candidate.includes("ffmpeg-static") || candidate.includes("/var/task")) {
        try {
          const { chmod } = await import("fs/promises");
          await chmod(candidate, 0o755);
        } catch {
          /* ignore */
        }
      }
      await runFfmpeg(candidate, ["-version"], { timeoutMs: 5_000 });
      return candidate;
    } catch {
      /* try next */
    }
  }
  console.warn("[ffmpeg] no working binary found", { tried: tried.slice(0, 12) });
  return null;
}

export async function ffmpegAvailable(): Promise<boolean> {
  return Boolean(await resolveFfmpegBin());
}

export async function convertBufferToWav(
  input: Buffer,
  pathHint?: string,
  opts?: { bitDepth?: 16 | 24 }
): Promise<{ buffer: Buffer; converted: boolean; method: string }> {
  // Default stays 16-bit (RoEx / upload callers). The Produce engine passes 24 —
  // lib/audio/wav.ts decodeWav/decodeWavStereo both decode 24-bit PCM.
  const pcmCodec = opts?.bitDepth === 24 ? "pcm_s24le" : "pcm_s16le";
  const maxInputBytes = (() => {
    const n = Math.floor(Number(process.env.FFMPEG_MAX_INPUT_BYTES));
    return Number.isFinite(n) && n > 0 ? n : 200 * 1024 * 1024;
  })();
  if (!input?.length) throw new Error("Empty audio file");
  if (input.length > maxInputBytes) {
    throw new Error(
      `Audio file too large to convert (max ${Math.round(maxInputBytes / (1024 * 1024))}MB)`
    );
  }
  if (isWavBuffer(input)) {
    return { buffer: input, converted: false, method: "already_wav" };
  }

  const bin = await resolveFfmpegBin();
  if (!bin) {
    throw new Error(
      "Server has no working ffmpeg — cannot convert this file to WAV for the mixer. " +
        "Re-record vocals (app saves WAV) or re-upload the beat as WAV."
    );
  }

  const hint = (pathHint || "").toLowerCase().split("?")[0];
  let ext = "bin";
  const isMpegSync = (i: number) =>
    i + 1 < input.length && input[i] === 0xff && (input[i + 1] & 0xe0) === 0xe0;
  if (hint.endsWith(".webm") || (input.length >= 4 && input[0] === 0x1a && input[1] === 0x45))
    ext = "webm";
  else if (hint.endsWith(".ogg") || input.toString("ascii", 0, 4) === "OggS") ext = "ogg";
  else if (hint.endsWith(".m4a") || hint.endsWith(".mp4") || (input.length >= 8 && input.toString("ascii", 4, 8) === "ftyp"))
    ext = "m4a";
  else if (
    hint.endsWith(".mp3") ||
    hint.includes(".mp3") ||
    (input.length >= 3 && input[0] === 0x49 && input[1] === 0x44 && input[2] === 0x33) ||
    isMpegSync(0)
  )
    ext = "mp3";
  else if (hint.endsWith(".flac") || input.toString("ascii", 0, 4) === "fLaC") ext = "flac";
  else if (hint.endsWith(".wav") || (input.length >= 12 && input.toString("ascii", 0, 4) === "RIFF"))
    ext = "wav";
  else {
    // Scan short window for MPEG frame (junk-prefixed mp3)
    for (let i = 1; i < Math.min(input.length - 1, 4096); i++) {
      if (isMpegSync(i)) {
        ext = "mp3";
        break;
      }
    }
    if (ext === "bin") ext = "mp3"; // last resort: many beats are mpeg
  }

  const id = randomBytes(8).toString("hex");
  const inPath = join(tmpdir(), `aiproducer-in-${id}.${ext}`);
  const outPath = join(tmpdir(), `aiproducer-out-${id}.wav`);

  try {
    await writeFile(inPath, input);
    // Output ceiling: 30min stereo 44.1kHz at the chosen bit depth (+ header slack).
    const bytesPerSec = 44100 * 2 * (opts?.bitDepth === 24 ? 3 : 2);
    const maxOutBytes = bytesPerSec * FFMPEG_MAX_DURATION_SEC + 1024 * 1024;
    await runFfmpeg(bin, [
      "-nostdin",
      // Local temp file only: a crafted playlist/container must not make
      // ffmpeg fetch http(s) segments or read other local paths (SSRF/LFI).
      "-protocol_whitelist",
      "file",
      "-i",
      inPath,
      // Cap decoded duration and output size regardless of header claims.
      "-t",
      String(FFMPEG_MAX_DURATION_SEC),
      "-vn",
      "-ac",
      "2",
      "-ar",
      "44100",
      "-c:a",
      pcmCodec,
      "-fs",
      String(maxOutBytes),
      outPath,
    ]);
    const outStat = await stat(outPath).catch(() => null);
    if (!outStat || outStat.size > maxOutBytes) {
      throw new Error("ffmpeg output exceeded size limit");
    }
    const out = await readFile(outPath);
    if (!isWavBuffer(out) || out.length < 100) {
      throw new Error("ffmpeg produced invalid WAV");
    }
    return { buffer: out, converted: true, method: `ffmpeg:${bin}` };
  } finally {
    await unlink(inPath).catch(() => undefined);
    await unlink(outPath).catch(() => undefined);
  }
}
