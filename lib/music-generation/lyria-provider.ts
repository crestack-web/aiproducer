/**
 * Google Lyria 3 Pro Preview through OpenRouter — instrumental beat generation.
 *
 *   POST https://openrouter.ai/api/v1/chat/completions
 *   headers: Authorization: Bearer <key>, Content-Type: application/json
 *   body: { model, messages, modalities: ["audio", "text"], stream: true }
 *
 * This is the exact request from OpenRouter's Lyria 3 cookbook. Audio output is
 * streamed as base64 fragments in `choices[].delta.audio.data`; EACH fragment
 * is its own padded base64 string and must be decoded to bytes on its own.
 * Joining the strings first makes the decoder stop at the first `=` padding,
 * which silently drops the rest of the (already billed) beat.
 *
 * Lyria's music response is not a standard chat completion: the audio often
 * arrives in a top-level `output_assets: [{ url | data, media_type, text }]`
 * array (plus `duration_ms` / `usage.cost`), so extraction must read that
 * shape as well as `choices[].message.audio` / content blocks.
 *
 * Key: OPENROUTER_API_KEY (or lowercase openrouter_api_key as saved in Vercel).
 * Model: LYRIA_MODEL (default "google/lyria-3-pro-preview"). Never log the key.
 *
 * Lyria makes full songs WITH vocals by default — every prompt gets an explicit
 * instrumental-only instruction. Safety-blocked / no-audio responses throw a
 * fallbackable PROVIDER_ERROR so service.ts can fall back to ElevenLabs.
 */
import type { MusicGenerationProvider } from "./provider";
import type {
  MusicGenerationRequest,
  ProviderGenerateResult,
  ProviderPollResult,
  ProviderSubmitResult,
} from "./types";
import { MusicGenerationError } from "./types";

export const LYRIA_DEFAULT_MODEL = "google/lyria-3-pro-preview";
const LYRIA_MAX_DURATION_SEC = 240;
const INSTRUMENTAL_SUFFIX =
  "NO VOCALS OR HUMAN VOICE: instruments only. No singing, rapping, spoken word, choir, humming, lyrics, or vocal samples.";

export function apiBase(): string {
  return (
    (process.env.LYRIA_API_BASE || "").trim().replace(/\/$/, "") ||
    "https://openrouter.ai/api/v1"
  );
}

function cleanKey(raw: string | undefined | null): string {
  if (!raw) return "";
  let k = String(raw).trim().replace(/^\uFEFF/, "").replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
  for (let i = 0; i < 3; i++) {
    if (k.length < 2) break;
    const a = k[0];
    const b = k[k.length - 1];
    if ((a === '"' && b === '"') || (a === "'" && b === "'")) {
      k = k.slice(1, -1).trim();
      continue;
    }
    break;
  }
  return k.replace(/^Bearer\s+/i, "").replace(/\s+/g, "");
}

/** Reads OPENROUTER_API_KEY, then the lowercase openrouter_api_key saved in Vercel. */
export function openRouterApiKey(): string {
  return cleanKey(process.env.OPENROUTER_API_KEY) || cleanKey(process.env.openrouter_api_key);
}

export function hasOpenRouterKey(): boolean {
  return openRouterApiKey().length > 0;
}

export function lyriaModel(): string {
  return cleanKey(process.env.LYRIA_MODEL) || LYRIA_DEFAULT_MODEL;
}

function timeoutMs(): number {
  const n = Number(process.env.LYRIA_TIMEOUT_MS || 180000);
  return Number.isFinite(n) && n > 5000 ? n : 180000;
}

function requireKey(): string {
  const k = openRouterApiKey();
  if (!k) {
    throw new MusicGenerationError(
      "NOT_CONFIGURED",
      "OPENROUTER_API_KEY or openrouter_api_key is not configured on this deployment",
      { provider: "lyria" }
    );
  }
  return k;
}

function isRiffWav(buffer: Buffer): boolean {
  return (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WAVE"
  );
}

/** Best-effort WAV duration from the fmt/data chunks; null when not parseable. */
function wavDurationSec(buffer: Buffer): number | null {
  try {
    let off = 12;
    let byteRate = 0;
    while (off + 8 <= buffer.length) {
      const id = buffer.toString("ascii", off, off + 4);
      const size = buffer.readUInt32LE(off + 4);
      if (id === "fmt " && off + 16 <= buffer.length) {
        byteRate = buffer.readUInt32LE(off + 8 + 8);
      } else if (id === "data") {
        const dataSize = Math.min(size, buffer.length - off - 8);
        return byteRate > 0 ? dataSize / byteRate : null;
      }
      off += 8 + size + (size % 2);
    }
  } catch {
    /* ignore */
  }
  return null;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function durationWords(sec: number): string {
  if (sec < 60) return `about ${Math.round(sec)} seconds long`;
  const min = sec / 60;
  const rounded = Math.round(min * 2) / 2;
  return `about ${rounded} minute${rounded === 1 ? "" : "s"} long`;
}

/** Timestamped section plan (intro / verse / chorus / outro) matching the ElevenLabs proportions. */
function timestampedStructure(totalSec: number): string {
  const intro = totalSec * 0.12;
  const verse = totalSec * 0.32;
  const chorus = totalSec * 0.36;
  const t1 = intro;
  const t2 = t1 + verse;
  const t3 = t2 + chorus;
  return [
    `[${fmtTime(0)} - ${fmtTime(t1)}] Intro: instrumental opening, sparse, leave headroom.`,
    `[${fmtTime(t1)} - ${fmtTime(t2)}] Verse: groove settles, space in the midrange for a lead vocal.`,
    `[${fmtTime(t2)} - ${fmtTime(t3)}] Chorus: fuller arrangement and higher energy, still instrumental.`,
    `[${fmtTime(t3)} - ${fmtTime(totalSec)}] Outro: instrumental wind-down.`,
  ].join("\n");
}

export function buildLyriaPrompt(req: MusicGenerationRequest & { prompt: string }, durationSec: number): string {
  if (req.lyriaPromptOverride?.trim()) return req.lyriaPromptOverride.trim().slice(0, 4000);
  const hints: string[] = [];
  if (req.genre) hints.push(`${req.genre} beat`);
  const tempoKey: string[] = [];
  if (req.bpm && req.bpm > 0) tempoKey.push(`at ${Math.round(req.bpm)} BPM`);
  if (req.key && req.key.trim()) tempoKey.push(`in ${req.key.trim()}`);
  tempoKey.push(durationWords(durationSec));
  const lines: string[] = [];
  lines.push((req.prompt || "").trim().slice(0, 3000));
  lines.push(
    `Make ${hints.length ? `a ${hints.join(" ")}` : "an instrumental beat"}${req.mood ? ` with a ${req.mood} mood` : ""} ${tempoKey.join(", ")}.`
  );
  if ((process.env.LYRIA_TIMESTAMPED_STRUCTURE || "1").trim() !== "0") {
    lines.push(`Structure:\n${timestampedStructure(durationSec)}`);
  }
  lines.push(INSTRUMENTAL_SUFFIX);
  return lines.filter(Boolean).join("\n\n");
}

type AnyObj = Record<string, unknown>;

function asObj(v: unknown): AnyObj | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as AnyObj) : null;
}
function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

type AudioValue = { data?: string; url?: string; mimeType?: string };
type ExtractedAudio = AudioValue & {
  texts: string[];
  durationMs?: number;
  finishReason?: string;
  blockReason?: string;
};

function formatMime(format: string | undefined): string | undefined {
  if (!format) return undefined;
  const f = format.toLowerCase();
  if (f === "mp3" || f === "mpeg") return "audio/mpeg";
  if (f === "wav" || f === "wave") return "audio/wav";
  if (f === "flac") return "audio/flac";
  if (f === "ogg" || f === "opus") return "audio/ogg";
  return undefined;
}

function audioUrlFromText(text: string): string | undefined {
  const trimmed = text.trim();
  if (/^https:\/\/\S+$/i.test(trimmed) && /\.(mp3|wav|ogg|flac|m4a)(?:\?|$)/i.test(trimmed)) {
    return trimmed;
  }
  return trimmed.match(/https:\/\/[^\s)\]"']+\.(?:mp3|wav|ogg|flac|m4a)(?:\?[^\s)\]"']*)?/i)?.[0];
}

/**
 * Lyria (and other OpenRouter audio models) can return generated audio in a
 * top-level `output_assets` array: `{ url, media_type, size_bytes, text }`.
 * These are usually hosted audio files, but inline base64 is accepted too.
 */
function extractFromChatCompletion(json: AnyObj): ExtractedAudio | null {
  let lastAudio: AudioValue | null = null;
  let durationMs: number | undefined;
  const texts: string[] = [];

  const noteDuration = (value: unknown) => {
    const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (Number.isFinite(n) && n > 0 && durationMs === undefined) durationMs = n;
  };

  const visitAsset = (asset: unknown) => {
    const o = asObj(asset);
    if (!o) return;
    const mimeType =
      str(o.media_type) ??
      str(o.mimeType) ??
      str(o.mime_type) ??
      formatMime(str(o.format));
    const data = str(o.data) ?? str(o.base64) ?? str(o.audio);
    const url =
      str(o.url) ??
      str(o.audio_url) ??
      str(asObj(o.audio_url)?.url) ??
      str(asObj(o.audioUrl)?.url);
    const looksAudio =
      Boolean(mimeType?.startsWith("audio/")) ||
      /audio|music/i.test(str(o.type) ?? "") ||
      // Untyped assets with audio bytes/URL are assumed to be the beat.
      (!mimeType && Boolean(data || url));
    if (!looksAudio) return;
    if (url?.startsWith("data:audio/")) {
      lastAudio = { data: url, ...(mimeType ? { mimeType } : {}) };
    } else if (data || url) {
      lastAudio = {
        ...(data ? { data } : {}),
        ...(url ? { url } : {}),
        ...(mimeType ? { mimeType } : {}),
      };
    }
    noteDuration(o.duration_ms ?? o.durationMs);
    const text = str(o.text) ?? str(o.transcript);
    if (text) {
      const trimmed = text.trim();
      if (trimmed.startsWith("data:audio/")) {
        lastAudio = { data: trimmed };
      } else {
        const textUrl = audioUrlFromText(trimmed);
        if (textUrl && !lastAudio) lastAudio = { url: textUrl };
        else if (trimmed) texts.push(text);
      }
    }
  };

  const visitBlock = (block: unknown) => {
    const o = asObj(block);
    if (!o) return;
    const type = str(o.type) ?? "";
    const nested = asObj(o.audio) ?? asObj(o.output_audio) ?? asObj(o.input_audio) ?? asObj(o.inlineData) ?? asObj(o.inline_data);
    const mimeType =
      str(o.mime_type) ??
      str(o.mimeType) ??
      str(nested?.mime_type) ??
      str(nested?.mimeType) ??
      formatMime(str(nested?.format) ?? str(o.format));
    const data =
      str(nested?.data) ??
      str(o.audio) ??
      (/audio/i.test(type) || mimeType?.startsWith("audio/") ? str(o.data) : undefined);
    const url =
      str(asObj(o.audio_url)?.url) ??
      str(o.audio_url) ??
      str(asObj(o.image_url)?.url) ??
      str(asObj(o.audioUrl)?.url) ??
      str(nested?.url) ??
      (/audio/i.test(type) ? str(o.url) : undefined);
    if (url?.startsWith("data:audio/")) { lastAudio = { data: url, ...(mimeType ? { mimeType } : {}) }; }
    else if (data || url) lastAudio = { ...(data ? { data } : {}), ...(url ? { url } : {}), ...(mimeType ? { mimeType } : {}) };
    const text = str(o.text) ?? str(asObj(o.audio)?.transcript);
    if (text) {
      const trimmed = text.trim();
      if (trimmed.startsWith("data:audio/")) {
        lastAudio = { data: trimmed };
      } else {
        const textUrl = audioUrlFromText(trimmed);
        if (textUrl) lastAudio = { url: textUrl };
        else texts.push(text);
      }
    }
  };

  const visitContent = (content: unknown) => {
    if (typeof content === "string") {
      if (content.trim().startsWith("data:audio/")) {
        lastAudio = { data: content.trim() };
      } else {
        const url = audioUrlFromText(content);
        if (url) lastAudio = { url };
        else if (content.trim()) texts.push(content);
      }
      return;
    }
    for (const block of asArr(content)) visitBlock(block);
  };

  const choice = asObj(asArr(json.choices)[0]);
  const message = asObj(choice?.message);
  visitContent(message?.content);
  if (message?.audio) visitBlock({ type: "audio", audio: message.audio });
  for (const block of asArr(message?.images)) visitBlock(block);

  // Be tolerant of an upstream Gemini-shaped response passed through a gateway.
  const candidate = asObj(asArr(json.candidates)[0]);
  visitContent(asObj(candidate?.content)?.parts);

  // Primary Lyria shape: generated audio/assets live at the top level.
  for (const key of ["output_assets", "outputAssets"] as const) {
    for (const asset of asArr(json[key])) visitAsset(asset);
  }
  for (const asset of asArr(message?.output_assets ?? message?.outputAssets)) visitAsset(asset);
  if (json.audio) visitBlock({ type: "audio", audio: json.audio });
  noteDuration(json.duration_ms ?? json.durationMs);

  if (!lastAudio) return null;
  const audio = lastAudio as AudioValue;
  return {
    ...audio,
    texts,
    ...(durationMs !== undefined ? { durationMs } : {}),
    finishReason: str(choice?.finish_reason) ?? str(choice?.finishReason) ?? str(candidate?.finishReason),
    blockReason:
      str(asObj(json.promptFeedback)?.blockReason) ?? str(asObj(json.prompt_feedback)?.block_reason),
  };
}

/** Redacted response shape for diagnosing "no audio" without leaking prompts or audio. */
function responseShape(json: AnyObj): Record<string, unknown> {
  const choice = asObj(asArr(json.choices)[0]);
  const message = asObj(choice?.message);
  const content = message?.content;
  const audio = asObj(message?.audio);
  return {
    response_keys: Object.keys(json).slice(0, 25),
    choice_keys: choice ? Object.keys(choice).slice(0, 25) : [],
    message_keys: message ? Object.keys(message).slice(0, 25) : [],
    audio_keys: audio ? Object.keys(audio).slice(0, 25) : undefined,
    content_kind: Array.isArray(content) ? "array" : typeof content,
    content_block_types: Array.isArray(content)
      ? content.map((block) => str(asObj(block)?.type) ?? typeof block).slice(0, 12)
      : undefined,
    output_assets: Array.isArray(json.output_assets) ? json.output_assets.length : undefined,
    finish_reason: str(choice?.finish_reason) ?? str(choice?.finishReason),
    has_usage_cost: asObj(json.usage)?.cost !== undefined,
  };
}

function safetyHint(json: AnyObj | null, rawText: string): string | null {
  const lower = rawText.toLowerCase();
  const choice = asObj(asArr(json?.choices)[0]);
  const block =
    str(asObj(json?.promptFeedback)?.blockReason) ??
    str(asObj(json?.prompt_feedback)?.block_reason) ??
    str(choice?.finishReason) ??
    str(choice?.finish_reason) ??
    str(asObj(choice?.message)?.refusal);
  if (block && /safety|block|prohibit|recitation|refus|other/i.test(block)) return block;
  if (/safety|blocked|block_reason|prohibited|policy/.test(lower)) return "safety";
  return null;
}

function classifyHttpError(status: number, body: string): MusicGenerationError {
  const details = { httpStatus: status, body: body.slice(0, 400), endpoint: "openrouter_chat_completions" };
  const lower = body.toLowerCase();
  if (/safety|blocked|prohibited/.test(lower)) {
    return new MusicGenerationError("PROVIDER_ERROR", `Lyria blocked the prompt for safety (HTTP ${status})`, {
      provider: "lyria",
      retryable: false,
      details: { ...details, reason: "safety_blocked", preSubmission: true },
    });
  }
  if (status === 402 || /insufficient\s+credits|payment\s+required|billing/.test(lower)) {
    return new MusicGenerationError("BILLING_REQUIRED", `OpenRouter credits are required (HTTP ${status})`, {
      provider: "lyria",
      details,
    });
  }
  if (status === 401 || status === 403) {
    return new MusicGenerationError("AUTHENTICATION_ERROR", `OpenRouter rejected the key (HTTP ${status})`, {
      provider: "lyria",
      details,
    });
  }
  if (status === 429 || /resource_exhausted|quota/.test(lower)) {
    return new MusicGenerationError("RATE_LIMITED", "OpenRouter rate limit / quota reached", {
      provider: "lyria",
      retryable: true,
      details,
    });
  }
  if (status === 404) {
    return new MusicGenerationError("MODEL_UNAVAILABLE", "Lyria 3 Pro is unavailable through OpenRouter (HTTP 404)", {
      provider: "lyria",
      details,
    });
  }
  return new MusicGenerationError(
    "PROVIDER_ERROR",
    `OpenRouter Lyria request failed (HTTP ${status}): ${body.slice(0, 200)}`,
    { provider: "lyria", retryable: status >= 500, details }
  );
}

async function postJson(
  url: string,
  key: string,
  body: unknown,
  deadline: number
): Promise<{ status: number; ok: boolean; text: string }> {
  const remaining = deadline - Date.now();
  if (remaining <= 1000) {
    throw new MusicGenerationError("TIMEOUT", "Lyria generation timed out", { provider: "lyria", retryable: true });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), remaining);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new MusicGenerationError("TIMEOUT", `Lyria generation timed out after ${timeoutMs()}ms`, {
        provider: "lyria",
        retryable: false,
        details: { uncertainDelivery: true },
      });
    }
    throw new MusicGenerationError(
      "PROVIDER_ERROR",
      `Network error reaching OpenRouter: ${e instanceof Error ? e.message : String(e)}`,
      { provider: "lyria", retryable: false, details: { uncertainDelivery: true } }
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * OpenRouter only delivers generated audio over a streamed (SSE) response; a
 * non-streamed call is billed but carries no audio. Fold the SSE chunks back
 * into one chat-completion-shaped object for extraction.
 */
function foldSse(text: string): AnyObj | null {
  if (!/^\s*(?:data:|event:|id:|retry:|:)/.test(text)) return null;
  const audioChunks: Buffer[] = [];
  let audioFormat: string | undefined;
  let content = "";
  const contentBlocks: unknown[] = [];
  const images: unknown[] = [];
  let audioReference: AnyObj | undefined;
  let id: string | undefined;
  let finish: string | undefined;
  let usage: unknown;
  let error: unknown;
  const assets: unknown[] = [];
  let durationMs: unknown;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("data:")) continue;
    const payload = t.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    const chunk = parseJsonRaw(payload);
    if (!chunk) continue;
    id = id ?? str(chunk.id);
    if (chunk.error) error = chunk.error;
    if (chunk.usage) usage = chunk.usage;
    if (chunk.duration_ms !== undefined) durationMs = chunk.duration_ms;
    for (const a of asArr(chunk.output_assets ?? chunk.outputAssets)) assets.push(a);
    const choice = asObj(asArr(chunk.choices)[0]);
    const delta = asObj(choice?.delta) ?? asObj(choice?.message);
    finish = str(choice?.finish_reason) ?? finish;
    if (finish === "error" && !error) error = { message: "provider returned finish_reason=error" };
    if (typeof delta?.content === "string") content += delta.content;
    else contentBlocks.push(...asArr(delta?.content));
    images.push(...asArr(delta?.images));
    const audio = asObj(delta?.audio);
    if (audio) {
      // Decode every fragment on its own: each one carries its own padding.
      if (typeof audio.data === "string" && audio.data) audioChunks.push(Buffer.from(audio.data, "base64"));
      audioFormat = str(audio.format) ?? audioFormat;
      if (str(audio.url)) audioReference = audio;
    }
    for (const a of asArr(delta?.output_assets ?? delta?.outputAssets)) assets.push(a);
  }
  const message: AnyObj = {
    content: contentBlocks.length ? [...(content ? [{ type: "text", text: content }] : []), ...contentBlocks] : content,
    ...(images.length ? { images } : {}),
    ...(audioReference ? { audio: audioReference } : {}),
  };
  if (audioChunks.length) {
    message.audio = { data: Buffer.concat(audioChunks).toString("base64"), format: audioFormat ?? "mp3" };
  }
  return {
    ...(id ? { id } : {}),
    ...(error ? { error } : {}),
    ...(usage ? { usage } : {}),
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
    ...(assets.length ? { output_assets: assets } : {}),
    choices: [{ message, finish_reason: finish }],
  };
}

function parseJson(text: string): AnyObj | null {
  return foldSse(text) ?? parseJsonRaw(text);
}

function parseJsonRaw(text: string): AnyObj | null {
  try {
    return asObj(JSON.parse(text));
  } catch {
    return null;
  }
}

function decodeAudioData(data: string): { buffer: Buffer; mimeType?: string } {
  if (data.startsWith("data:")) {
    const comma = data.indexOf(",");
    const header = comma > 0 ? data.slice(0, comma) : "";
    if (comma < 0 || !/;base64$/i.test(header)) {
      throw new MusicGenerationError("PROVIDER_ERROR", "OpenRouter returned an invalid audio data URI", {
        provider: "lyria",
      });
    }
    return {
      buffer: Buffer.from(data.slice(comma + 1), "base64"),
      mimeType: header.slice(5).split(";")[0] || undefined,
    };
  }
  return { buffer: Buffer.from(data, "base64") };
}

async function downloadAudio(url: string, deadline: number): Promise<{ buffer: Buffer; mimeType?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new MusicGenerationError("PROVIDER_ERROR", "OpenRouter returned an invalid audio URL", { provider: "lyria" });
  }
  if (parsed.protocol !== "https:") {
    throw new MusicGenerationError("PROVIDER_ERROR", "OpenRouter returned a non-HTTPS audio URL", { provider: "lyria" });
  }
  const remaining = deadline - Date.now();
  if (remaining <= 1000) {
    throw new MusicGenerationError("TIMEOUT", "Lyria audio download timed out", { provider: "lyria", retryable: true });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), remaining);
  try {
    const res = await fetch(parsed, { redirect: "follow", signal: ctrl.signal });
    if (!res.ok) {
      throw new MusicGenerationError("PROVIDER_ERROR", `Generated audio download failed (HTTP ${res.status})`, {
        provider: "lyria",
        retryable: res.status >= 500,
      });
    }
    return {
      buffer: Buffer.from(await res.arrayBuffer()),
      mimeType: (res.headers.get("content-type") || "").split(";")[0] || undefined,
    };
  } catch (e) {
    if (e instanceof MusicGenerationError) throw e;
    if (e instanceof Error && e.name === "AbortError") {
      throw new MusicGenerationError("TIMEOUT", "Lyria audio download timed out", { provider: "lyria", retryable: true });
    }
    throw new MusicGenerationError(
      "PROVIDER_ERROR",
      `Generated audio download failed: ${e instanceof Error ? e.message : String(e)}`,
      { provider: "lyria", retryable: true }
    );
  } finally {
    clearTimeout(timer);
  }
}

function outputDetails(buffer: Buffer, mimeType: string | undefined): { contentType: string; extension: string } {
  if (isRiffWav(buffer) || mimeType?.includes("wav")) return { contentType: "audio/wav", extension: "wav" };
  if (buffer.toString("ascii", 0, 4) === "fLaC" || mimeType?.includes("flac")) {
    return { contentType: "audio/flac", extension: "flac" };
  }
  if (buffer.toString("ascii", 0, 4) === "OggS" || mimeType?.includes("ogg")) {
    return { contentType: "audio/ogg", extension: "ogg" };
  }
  return { contentType: "audio/mpeg", extension: "mp3" };
}

function log(fields: Record<string, unknown>) {
  console.info("[lyria-music]", JSON.stringify(fields));
}

export class LyriaMusicProvider implements MusicGenerationProvider {
  readonly name = "lyria" as const;

  maxDurationSec(kind: "preview" | "full"): number {
    if (kind === "preview") return Number(process.env.MUSIC_PREVIEW_DURATION_SEC || 12);
    return Number(process.env.MUSIC_FULL_DURATION_SEC || 30);
  }

  async checkAvailability(): Promise<void> {
    requireKey();
  }

  async submitPrediction(req: MusicGenerationRequest & { prompt: string }): Promise<ProviderSubmitResult> {
    const result = await this.generate(req);
    return {
      providerPredictionId: result.providerPredictionId,
      status: "succeeded",
      raw: { mode: "sync", model: result.model },
    };
  }

  async pollPrediction(providerPredictionId: string): Promise<ProviderPollResult> {
    return { status: "succeeded", outputUrl: null, error: null, metrics: { providerPredictionId, note: "lyria_sync" } };
  }

  async downloadOutput(_outputUrl: string): Promise<{ buffer: Buffer; contentType: string; extension: string }> {
    throw new MusicGenerationError("PROVIDER_ERROR", "Lyria audio is retrieved during generation; downloadOutput is not used", {
      provider: "lyria",
    });
  }

  async generate(req: MusicGenerationRequest & { prompt: string }): Promise<ProviderGenerateResult> {
    const key = requireKey();
    const model = lyriaModel();
    const kind = req.kind || "preview";
    const requestedSec = Math.min(
      Math.max(req.durationSec ?? this.maxDurationSec(kind), 3),
      LYRIA_MAX_DURATION_SEC
    );
    const prompt = buildLyriaPrompt(req, requestedSec);
    const started = Date.now();
    const deadline = started + timeoutMs();
    const endpoint = "openrouter_chat_completions";

    const res = await postJson(
      `${apiBase()}/chat/completions`,
      key,
      {
        model,
        messages: [{ role: "user", content: prompt }],
        // Exactly OpenRouter's documented Lyria request. Without the audio
        // modality the call can succeed and bill with no beat; speech-only
        // options such as `audio: { voice }` are not part of it.
        modalities: ["audio", "text"],
        // Audio arrives as base64 fragments in streamed delta.audio chunks.
        stream: true,
      },
      deadline
    );

    if (!res.ok) {
      log({ event: "http_error", endpoint, status: res.status, model, body: res.text.slice(0, 300) });
      throw classifyHttpError(res.status, res.text);
    }

    const json = parseJson(res.text);
    if (!json) {
      throw new MusicGenerationError("PROVIDER_ERROR", "OpenRouter returned a non-JSON response", {
        provider: "lyria",
        details: { endpoint, body: res.text.slice(0, 200) },
      });
    }
    if (json.error) {
      throw new MusicGenerationError("PROVIDER_ERROR", `OpenRouter Lyria generation failed: ${JSON.stringify(json.error).slice(0, 200)}`, {
        provider: "lyria",
        details: { endpoint, reason: "provider_error" },
      });
    }

    const extracted = extractFromChatCompletion(json);
    if (!extracted) {
      const safety = safetyHint(json, res.text);
      const shape = responseShape(json);
      log({ event: "no_audio", endpoint, model, reason: safety ? "safety_blocked" : "no_audio", ...shape });
      throw new MusicGenerationError(
        "PROVIDER_ERROR",
        safety
          ? `Lyria returned no audio (likely safety-blocked: ${safety})`
          : "Lyria returned no audio in the OpenRouter response",
        { provider: "lyria", details: { endpoint, reason: safety ? "safety_blocked" : "no_audio", ...shape } }
      );
    }

    const decoded = extracted.data
      ? decodeAudioData(extracted.data)
      : extracted.url
        ? await downloadAudio(extracted.url, deadline)
        : null;
    if (!decoded) {
      throw new MusicGenerationError("PROVIDER_ERROR", "OpenRouter returned no readable audio", {
        provider: "lyria",
        details: { endpoint, reason: "no_audio" },
      });
    }
    const buffer = decoded.buffer;
    if (buffer.length < 500) {
      throw new MusicGenerationError("PROVIDER_ERROR", "Lyria returned empty or tiny audio", {
        provider: "lyria",
        details: { bytes: buffer.length, endpoint },
      });
    }

    const returnedMimeType = decoded.mimeType ?? extracted.mimeType;
    const { contentType, extension } = outputDetails(buffer, returnedMimeType);
    const actualSec =
      (extension === "wav" ? wavDurationSec(buffer) : null) ??
      (extracted.durationMs ? extracted.durationMs / 1000 : null) ??
      requestedSec;
    const cost = asObj(json.usage)?.cost;
    const text = extracted.texts.join("\n").slice(0, 8000);
    let structure: unknown = undefined;
    if (text) {
      try {
        structure = JSON.parse(text);
      } catch {
        structure = undefined;
      }
    }

    log({
      event: "generated",
      model,
      endpoint,
      requested_format: "provider_default",
      output_format: extension,
      returned_mime_type: returnedMimeType || null,
      bytes: buffer.length,
      requested_duration_sec: requestedSec,
      duration_sec: Math.round(actualSec * 10) / 10,
      provider_reported_duration_ms: extracted.durationMs ?? null,
      cost_usd: typeof cost === "number" ? cost : null,
      elapsed_ms: Date.now() - started,
    });

    return {
      buffer,
      contentType,
      extension,
      durationSec: actualSec,
      providerPredictionId: str(json.id) || `lyria-${Date.now()}`,
      model: `lyria/${model}`,
      metadata: {
        provider: "lyria",
        gateway: "openrouter",
        model,
        endpoint,
        output_format: extension,
        returned_mime_type: returnedMimeType || null,
        requested_duration_sec: requestedSec,
        ...(text ? { lyria_text: text } : {}),
        ...(structure !== undefined ? { lyria_structure: structure } : {}),
      },
    };
  }
}
