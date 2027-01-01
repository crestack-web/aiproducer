/**
 * AP Chat listening — pure helpers.
 *
 * A producer should be able to hear. When the artist asks how the song
 * sounds / what's missing, the route sends real audio (produced master
 * first, else beat/selected vocal) to an audio-capable model on
 * OpenRouter (`input_audio` content part, base64) and feeds its
 * structured observations into AP's context. Verified 2026-12-31 via
 * OpenRouter public models API (?input_modalities=audio):
 * google/gemini-3.8-flash lists audio input. Override with
 * OPENROUTER_AUDIO_MODEL; kill switch AP_CHAT_LISTEN=0.
 *
 * Cost caps: one listen per master version (cached in project
 * metadata), excerpts capped (default 90s total, 16kHz mono WAV),
 * output capped. Nothing here fakes hearing: no audio / model failure
 * => status says so and AP answers from inventory + analysis only.
 */
import type { ApChatSectionRef } from "./types";

export const DEFAULT_AUDIO_MODEL = "google/gemini-3.8-flash";
export const LISTEN_MAX_SECONDS_DEFAULT = 90;
export const LISTEN_MAX_BYTES_DEFAULT = 12 * 1024 * 1024;

export function audioModel(): string {
  return process.env.OPENROUTER_AUDIO_MODEL?.trim() || DEFAULT_AUDIO_MODEL;
}
export function listeningEnabled(): boolean {
  return process.env.AP_CHAT_LISTEN?.trim() !== "0";
}
export function listenMaxSeconds(): number {
  const n = Number(process.env.AP_CHAT_LISTEN_MAX_SECONDS);
  return Number.isFinite(n) && n >= 15 ? Math.min(240, Math.round(n)) : LISTEN_MAX_SECONDS_DEFAULT;
}

const SOUND_SUBJECT =
  "(?:beat|instrumental|groove|drums|bass|chords|song|master|mix|chorus|hook|verse|vocal|voice|it|this|that)";

/**
 * Opinion / assessment phrasing: the artist asks AP to JUDGE, not to
 * change anything ("@beat what do you think about the beat??").
 * Shared by listening detection and the router's question-vs-command
 * precedence so the two never drift apart.
 */
export function isOpinionQuestion(message: string): boolean {
  const raw = (message || "").toLowerCase().trim();
  if (!raw) return false;
  const mentionedBeat = /^@beat\b/.test(raw);
  const p = raw.replace(/^(?:@\w+[\s,]+)+/, "");
  // Explicit change requests in question clothing are commands:
  // "can you make the beat slap?" must stay an action.
  if (/^(?:can|could|would|will) you (?:please )?(?:make|add|remove|turn|bring|give|create|generate|produce|export|download|write|fix|change|put|set|mute|pan|solo|fade|build|drop)\b/.test(p)) return false;
  if (/^(?:make|add|remove|turn|bring|give|create|generate|produce|export|download|write|fix|change|put|set|mute|pan|solo|fade|build|drop|more|less)\b/.test(p)) return false;
  return (
    // "what do you think about/of the beat", "wetin you think about am"
    new RegExp(`\\b(?:what|wetin) do you think (?:about|of) (?:the |my |this |that )?${SOUND_SUBJECT}\\b`).test(p) ||
    /\b(?:what|wetin) do you think\b[^.?!]*\b(?:should|about making|about adding|about changing)\b/.test(p) ||
    /\b(?:what|wetin) do you think\s*\?/.test(p) ||
    (mentionedBeat && /\b(?:what|wetin) do you think\b|\byour (?:thoughts|opinion|verdict)\b|\bhow (?:is|does|do)\b/.test(p)) ||
    new RegExp(`\\byour (?:thoughts|opinion|verdict) (?:on|about) (?:the |my |this |that )?${SOUND_SUBJECT}\\b`).test(p) ||
    new RegExp(`\\b(?:rate|judge|assess|evaluate|review) (?:the |my |this |that )?${SOUND_SUBJECT}\\b`).test(p) ||
    new RegExp(`\\bfeedback on (?:the |my |this |that )?${SOUND_SUBJECT}\\b`).test(p) ||
    // "does the beat fit/work for this vibe/genre/lyrics"
    new RegExp(`\\bdoes (?:the |my |this |that )?${SOUND_SUBJECT} (?:fit|work|suit|match)\\b`).test(p) ||
    // "is the beat good/strong/sweet", "how is the beat"
    new RegExp(`\\b(?:is|does)\\b[^.?!]*\\b${SOUND_SUBJECT}\\b[^.?!]*\\b(?:good|strong|weak|big|flat|thin|wide|close|emotional|ready|finished|done|sweet|hard|slap|full|empty|busy|muddy)\\b`).test(p) ||
    new RegExp(`\\bhow (?:is|are) (?:the |my |this |that )?${SOUND_SUBJECT}\\b`).test(p) ||
    /\bwhat about the (?:beat|groove|drums|bass|chords)\s*\?/.test(p) ||
    // Advice questions: "should I make the chorus bigger?" asks, not orders.
    /\bshould (?:i|we|the chorus|the hook|the beat|it)\b[^.?!]*\?/.test(p)
  );
}

/** Does this message ask AP to judge the actual sound? */
export function needsListening(message: string): boolean {
  const raw = (message || "").toLowerCase().trim();
  if (!raw) return false;
  const p = raw.replace(/^(?:@\w+[\s,]+)+/, "");
  // Imperative production commands are actions, not listening questions.
  if (/^(make|add|remove|turn|bring|give|create|generate|produce|export|download|write|fix|change|put|set|more|less)\b/.test(p)) return false;
  if (isOpinionQuestion(message)) return true;
  return (
    /\bwhat'?s missing\b|\bwhat is missing\b|\bwhat else (does|do) (it|i|the song) need\b/.test(p) ||
    /\b(listen|hear|heard)\b[^.?!]*\b(song|master|mix|chorus|verse|vocal|beat|it|this)\b/.test(p) ||
    /\bhow (does|do|is)\b[^.?!]*\b(sound|sounding|feel|feeling)\b/.test(p) ||
    /\b(chorus|hook)\b[^.?!]*\b(bigger|strong|weak|lift|energy|flat|thin|full)\b/.test(p) ||
    /\b(width|wide|doubles?|harmonies|ad-?libs?|gaps?|emotion|emotional|beat drop|drop|build)\b[^.?!]*\?/.test(p) ||
    /\bready (to|for) release\b|\brelease ready\b|\bfeedback\b|\breview (my|the|this) (song|mix|master|beat)\b/.test(p)
  );
}

export type ExcerptWindow = { startMs: number; endMs: number; label: string };

/**
 * Pick excerpt windows that answer hook-vs-verse questions: first verse
 * + first chorus when sections are known, else head + middle. Total
 * duration capped; windows merged when overlapping.
 */
export function pickExcerptWindows(
  sections: ApChatSectionRef[],
  durationMs: number | null,
  maxSeconds: number
): ExcerptWindow[] {
  const capMs = maxSeconds * 1000;
  const verse = sections.find((s) => /verse/i.test(`${s.type || ""} ${s.label}`));
  const chorus = sections.find((s) => /chorus|hook|refrain/i.test(`${s.type || ""} ${s.label}`));
  let windows: ExcerptWindow[] = [];
  if (verse && chorus) {
    const half = Math.floor(capMs / 2);
    windows = [
      { startMs: verse.startMs, endMs: Math.min(verse.endMs, verse.startMs + half), label: verse.label },
      { startMs: chorus.startMs, endMs: Math.min(chorus.endMs, chorus.startMs + half), label: chorus.label },
    ];
  } else if (chorus) {
    windows = [{ startMs: Math.max(0, chorus.startMs - 15000), endMs: chorus.startMs - 15000 + capMs, label: `into ${chorus.label}` }];
  } else if (durationMs && durationMs > capMs * 1.5) {
    const half = Math.floor(capMs / 2);
    windows = [
      { startMs: 0, endMs: half, label: "opening" },
      { startMs: Math.floor(durationMs / 2), endMs: Math.floor(durationMs / 2) + half, label: "middle" },
    ];
  } else {
    windows = [{ startMs: 0, endMs: capMs, label: "full song" }];
  }
  windows = windows
    .map((w) => ({ ...w, startMs: Math.max(0, w.startMs), endMs: Math.max(w.startMs + 1000, w.endMs) }))
    .sort((a, b) => a.startMs - b.startMs);
  const merged: ExcerptWindow[] = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, w.endMs);
      last.label = `${last.label}+${w.label}`;
    } else merged.push({ ...w });
  }
  return merged;
}

type WavInfo = {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataLength: number;
  blockAlign: number;
};

/** Parse a PCM WAV header (fmt + data chunks). Null when not PCM WAV. */
export function parseWav(buf: Buffer): WavInfo | null {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let fmt: Omit<WavInfo, "dataOffset" | "dataLength"> | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt " && size >= 16) {
      const audioFormat = buf.readUInt16LE(body);
      if (audioFormat !== 1 && audioFormat !== 3) return null; // PCM / float only
      fmt = {
        channels: Math.max(1, buf.readUInt16LE(body + 2)),
        sampleRate: buf.readUInt32LE(body + 4),
        blockAlign: Math.max(1, buf.readUInt16LE(body + 12)),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (!fmt) return null;
      return { ...fmt, dataOffset: body, dataLength: Math.min(size, buf.length - body) };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

export function wavDurationMs(buf: Buffer): number | null {
  const info = parseWav(buf);
  if (!info || !info.sampleRate) return null;
  const frames = Math.floor(info.dataLength / info.blockAlign);
  return Math.round((frames / info.sampleRate) * 1000);
}

/**
 * Build a 16kHz mono PCM16 WAV from excerpt windows of a PCM WAV.
 * Decimation with simple averaging (anti-alias enough for a listening
 * model; this is judgement audio, not a master). Null if unsupported.
 */
export function buildExcerptWav(buf: Buffer, windows: ExcerptWindow[]): Buffer | null {
  const info = parseWav(buf);
  if (!info || (info.bitsPerSample !== 16 && info.bitsPerSample !== 24 && info.bitsPerSample !== 32)) return null;
  const bytesPerSample = info.bitsPerSample / 8;
  const totalFrames = Math.floor(info.dataLength / info.blockAlign);
  const targetRate = 16000;
  const ratio = info.sampleRate / targetRate;
  const outSamples: number[] = [];
  const readSample = (frame: number, ch: number): number => {
    const off = info.dataOffset + frame * info.blockAlign + ch * bytesPerSample;
    if (info.bitsPerSample === 16) return buf.readInt16LE(off) / 32768;
    if (info.bitsPerSample === 24) {
      const v = buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16);
      return (v & 0x800000 ? v - 0x1000000 : v) / 8388608;
    }
    return buf.readFloatLE(off);
  };
  for (const w of windows) {
    const startFrame = Math.min(totalFrames, Math.floor((w.startMs / 1000) * info.sampleRate));
    const endFrame = Math.min(totalFrames, Math.ceil((w.endMs / 1000) * info.sampleRate));
    for (let f = startFrame; f < endFrame; f += ratio) {
      const base = Math.floor(f);
      const span = Math.max(1, Math.round(ratio));
      let sum = 0;
      let n = 0;
      for (let k = 0; k < span && base + k < endFrame; k++) {
        for (let ch = 0; ch < info.channels; ch++) {
          sum += readSample(base + k, ch);
          n++;
        }
      }
      outSamples.push(n ? sum / n : 0);
    }
    // 0.4s silence between windows so the model hears the join.
    for (let i = 0; i < targetRate * 0.4; i++) outSamples.push(0);
  }
  if (!outSamples.length) return null;
  const data = Buffer.alloc(outSamples.length * 2);
  outSamples.forEach((v, i) => {
    const clamped = Math.max(-1, Math.min(1, v));
    data.writeInt16LE(Math.round(clamped * 32767), i * 2);
  });
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(targetRate, 24);
  header.writeUInt32LE(targetRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export function buildListeningPrompt(input: {
  title: string;
  genre: string | null;
  target: string;
  windows: ExcerptWindow[];
  question: string;
}): string {
  const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;
  return [
    `You are a record producer listening to "${input.title}"${input.genre ? ` (${input.genre})` : ""}. Audio attached: ${input.target}; windows ${input.windows.map((w) => `${w.label} ${fmt(w.startMs)}–${fmt(w.endMs)}`).join(", ")} (0.4s silence marks joins).`,
    `Artist asks: ${input.question.slice(0, 500)}`,
    "Report ONLY what you actually hear, concrete and timestamped where possible, in under 220 words, as plain lines:",
    "Hook vs verse: energy/lift difference, or no lift.",
    "Layers/width: doubles, harmonies, ad-libs audible or absent; stereo width.",
    "Lead vocal: closeness/intimacy, clarity vs beat, tuning/timing issues, harshness/mud.",
    "Gaps: empty spaces between lines that want an ad-lib/fill.",
    "Beat itself: groove/pocket, drums, bass, chords/harmony, energy, drops/builds/movement or flat loop, and whether it fits the stated genre/mood.",
    "Weakest one thing + the single fix that matters most.",
    "If a window is silent/corrupt, say so. Never invent sections you did not hear.",
  ].join("\n");
}

/** Cache identity for a listened audio object (path+version+size-ish). */
export function listeningCacheKey(parts: {
  audioPath: string;
  version: number | null;
  createdAt: string | null;
  model: string;
}): string {
  const raw = `${parts.audioPath}|${parts.version ?? ""}|${parts.createdAt ?? ""}|${parts.model}`;
  let h = 5381;
  for (let i = 0; i < raw.length; i++) h = ((h << 5) + h + raw.charCodeAt(i)) >>> 0;
  return `lk_${h.toString(16)}`;
}
