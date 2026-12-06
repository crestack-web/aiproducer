/**
 * Google Lyria 3.5 (Gemini API) — instrumental beat generation.
 *
 * Primary path: Interactions API
 *   POST https://generativelanguage.googleapis.com/v1beta/interactions
 *   headers: x-goog-api-key, Content-Type: application/json
 *   body: { model, input, response_format? }
 * Legacy fallback (when Interactions returns 404/405):
 *   POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent
 *
 * Key: GEMINI_API_KEY (or lowercase gemini_api_key as saved in Vercel). Never logged in full.
 * Model: LYRIA_MODEL (default "lyria-3.5").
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

export const LYRIA_DEFAULT_MODEL = "lyria-3.5";
const LYRIA_MAX_DURATION_SEC = 240;
const INSTRUMENTAL_SUFFIX = "Instrumental only, no vocals, no singing, no lyrics.";

function apiBase(): string {
  return (
    (process.env.LYRIA_API_BASE || "").trim().replace(/\/$/, "") ||
    "https://generativelanguage.googleapis.com/v1beta"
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

/** Reads GEMINI_API_KEY, then the lowercase gemini_api_key the owner saved in Vercel. */
export function geminiApiKey(): string {
  return cleanKey(process.env.GEMINI_API_KEY ?? process.env.gemini_api_key);
}

export function hasGeminiKey(): boolean {
  return geminiApiKey().length > 0;
}

export function lyriaModel(): string {
  return cleanKey(process.env.LYRIA_MODEL) || LYRIA_DEFAULT_MODEL;
}

function timeoutMs(): number {
  const n = Number(process.env.LYRIA_TIMEOUT_MS || 180000);
  return Number.isFinite(n) && n > 5000 ? n : 180000;
}

function requireKey(): string {
  const k = geminiApiKey();
  if (!k) {
    throw new MusicGenerationError("NOT_CONFIGURED", "GEMINI_API_KEY is not configured on this deployment", {
      provider: "lyria",
    });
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

type ExtractedAudio = { data: string; mimeType?: string; texts: string[]; finishReason?: string; blockReason?: string };

/** Interactions API: steps[] -> model_output -> content[] -> audio {data, mime_type}. Takes the LAST audio block. */
function extractFromInteraction(json: AnyObj): ExtractedAudio | null {
  let lastAudio: { data: string; mimeType?: string } | null = null;
  const texts: string[] = [];
  const visitContent = (blocks: unknown[]) => {
    for (const b of blocks) {
      const o = asObj(b);
      if (!o) continue;
      const type = str(o.type);
      if (type === "audio" || str(o.data) && /audio/.test(String(o.mime_type ?? o.mimeType ?? ""))) {
        const data = str(o.data) ?? str(asObj(o.audio)?.data);
        if (data) lastAudio = { data, mimeType: str(o.mime_type) ?? str(o.mimeType) };
      } else if (type === "text") {
        const t = str(o.text);
        if (t) texts.push(t);
      }
    }
  };
  const steps = asArr(json.steps);
  for (const s of steps) {
    const so = asObj(s);
    if (!so) continue;
    const type = str(so.type);
    if (type && type !== "model_output") continue;
    visitContent(asArr(so.content));
  }
  // Some responses may put outputs at the top level.
  visitContent(asArr(json.outputs));
  visitContent(asArr(json.content));
  const audio = lastAudio as { data: string; mimeType?: string } | null;
  if (!audio) return null;
  return { data: audio.data, mimeType: audio.mimeType, texts };
}

/** Legacy generateContent: candidates[0].content.parts[].inlineData {mimeType, data}. */
function extractFromGenerateContent(json: AnyObj): ExtractedAudio | null {
  const cands = asArr(json.candidates);
  const c0 = asObj(cands[0]);
  const texts: string[] = [];
  let audio: { data: string; mimeType?: string } | null = null;
  for (const p of asArr(asObj(c0?.content)?.parts)) {
    const po = asObj(p);
    if (!po) continue;
    const inline = asObj(po.inlineData) ?? asObj(po.inline_data);
    const data = str(inline?.data);
    if (data) audio = { data, mimeType: str(inline?.mimeType) ?? str(inline?.mime_type) };
    const t = str(po.text);
    if (t) texts.push(t);
  }
  const finishReason = str(c0?.finishReason) ?? str(c0?.finish_reason);
  const blockReason =
    str(asObj(json.promptFeedback)?.blockReason) ?? str(asObj(json.prompt_feedback)?.block_reason);
  if (!audio) return null;
  return { data: audio.data, mimeType: audio.mimeType, texts, finishReason, blockReason };
}

function safetyHint(json: AnyObj | null, rawText: string): string | null {
  const lower = rawText.toLowerCase();
  const block =
    str(asObj(json?.promptFeedback)?.blockReason) ??
    str(asObj(json?.prompt_feedback)?.block_reason) ??
    str(asObj(asArr(json?.candidates)[0])?.finishReason);
  if (block && /safety|block|prohibit|recitation|other/i.test(block)) return block;
  if (/safety|blocked|block_reason|prohibited|policy/.test(lower)) return "safety";
  return null;
}

function classifyHttpError(status: number, body: string, endpoint: string): MusicGenerationError {
  const details = { httpStatus: status, body: body.slice(0, 400), endpoint };
  const lower = body.toLowerCase();
  if (/safety|blocked|prohibited/.test(lower)) {
    return new MusicGenerationError("PROVIDER_ERROR", `Lyria blocked the prompt for safety (HTTP ${status})`, {
      provider: "lyria",
      retryable: false,
      details: { ...details, reason: "safety_blocked" },
    });
  }
  if (status === 401 || status === 403) {
    return new MusicGenerationError("AUTHENTICATION_ERROR", `Gemini API rejected the key (HTTP ${status})`, {
      provider: "lyria",
      details,
    });
  }
  if (status === 429 || /resource_exhausted|quota/.test(lower)) {
    return new MusicGenerationError("RATE_LIMITED", "Lyria rate limit / quota reached", {
      provider: "lyria",
      retryable: true,
      details,
    });
  }
  if (status === 404) {
    return new MusicGenerationError("MODEL_UNAVAILABLE", `Lyria model/endpoint not found (HTTP 404)`, {
      provider: "lyria",
      details,
    });
  }
  return new MusicGenerationError(
    "PROVIDER_ERROR",
    `Lyria request failed (HTTP ${status}): ${body.slice(0, 200)}`,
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
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new MusicGenerationError("TIMEOUT", `Lyria generation timed out after ${timeoutMs()}ms`, {
        provider: "lyria",
        retryable: true,
      });
    }
    throw new MusicGenerationError(
      "PROVIDER_ERROR",
      `Network error reaching Gemini API: ${e instanceof Error ? e.message : String(e)}`,
      { provider: "lyria", retryable: true }
    );
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text: string): AnyObj | null {
  try {
    return asObj(JSON.parse(text));
  } catch {
    return null;
  }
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
    return { providerPredictionId: result.providerPredictionId, status: "succeeded", raw: { mode: "sync", model: result.model } };
  }

  async pollPrediction(providerPredictionId: string): Promise<ProviderPollResult> {
    return { status: "succeeded", outputUrl: null, error: null, metrics: { providerPredictionId, note: "lyria_sync" } };
  }

  async downloadOutput(_outputUrl: string): Promise<{ buffer: Buffer; contentType: string; extension: string }> {
    throw new MusicGenerationError("PROVIDER_ERROR", "Lyria returns audio inline; downloadOutput is not used", {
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
    const base = apiBase();

    let extracted: ExtractedAudio | null = null;
    let endpoint = "interactions";
    let requestedFormat = "audio/wav";
    let interactionId: string | undefined;

    // 1) Interactions API, WAV first; on 400 retry without response_format (default MP3).
    const interactionsUrl = `${base}/interactions`;
    const attempts: Array<{ format: string; body: AnyObj }> = [
      { format: "audio/wav", body: { model, input: prompt, response_format: { type: "audio", mime_type: "audio/wav" } } },
      { format: "default", body: { model, input: prompt } },
    ];
    let legacy = false;
    let lastErr: MusicGenerationError | null = null;
    for (const att of attempts) {
      const res = await postJson(interactionsUrl, key, att.body, deadline);
      if (res.ok) {
        const json = parseJson(res.text);
        if (!json) {
          lastErr = new MusicGenerationError("PROVIDER_ERROR", "Lyria returned a non-JSON response", {
            provider: "lyria",
            details: { endpoint: "interactions", body: res.text.slice(0, 200) },
          });
          break;
        }
        interactionId = str(json.id) ?? str(json.name);
        extracted = extractFromInteraction(json);
        requestedFormat = att.format;
        if (!extracted) {
          const safety = safetyHint(json, res.text);
          lastErr = new MusicGenerationError(
            "PROVIDER_ERROR",
            safety
              ? `Lyria returned no audio (likely safety-blocked: ${safety})`
              : "Lyria returned no audio in the interaction response",
            { provider: "lyria", details: { endpoint: "interactions", reason: safety ? "safety_blocked" : "no_audio" } }
          );
        }
        break;
      }
      log({ event: "http_error", endpoint: "interactions", status: res.status, model, output_format: att.format, body: res.text.slice(0, 300) });
      if (res.status === 404 || res.status === 405) {
        legacy = true;
        break;
      }
      lastErr = classifyHttpError(res.status, res.text, "interactions");
      if (res.status === 400 && att.format === "audio/wav" && !/safety|blocked/i.test(res.text)) continue;
      break;
    }

    // 2) Legacy generateContent when Interactions isn't available.
    if (legacy) {
      endpoint = "generateContent";
      requestedFormat = "default";
      const url = `${base}/models/${encodeURIComponent(model)}:generateContent`;
      const res = await postJson(url, key, { contents: [{ parts: [{ text: prompt }] }] }, deadline);
      if (!res.ok) {
        log({ event: "http_error", endpoint, status: res.status, model, body: res.text.slice(0, 300) });
        throw classifyHttpError(res.status, res.text, endpoint);
      }
      const json = parseJson(res.text);
      extracted = json ? extractFromGenerateContent(json) : null;
      if (!extracted) {
        const safety = safetyHint(json, res.text);
        throw new MusicGenerationError(
          "PROVIDER_ERROR",
          safety ? `Lyria returned no audio (likely safety-blocked: ${safety})` : "Lyria returned no audio",
          { provider: "lyria", details: { endpoint, reason: safety ? "safety_blocked" : "no_audio" } }
        );
      }
    }

    if (!extracted) {
      throw lastErr || new MusicGenerationError("PROVIDER_ERROR", "Lyria generation failed", { provider: "lyria" });
    }

    const buffer = Buffer.from(extracted.data, "base64");
    if (buffer.length < 500) {
      throw new MusicGenerationError("PROVIDER_ERROR", "Lyria returned empty or tiny audio", {
        provider: "lyria",
        details: { bytes: buffer.length, endpoint },
      });
    }
    const isWav = isRiffWav(buffer);
    const outputFormat = isWav ? "wav" : "mp3";
    const contentType = isWav ? "audio/wav" : "audio/mpeg";
    const actualSec = (isWav ? wavDurationSec(buffer) : null) ?? requestedSec;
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
      requested_format: requestedFormat,
      output_format: outputFormat,
      returned_mime_type: extracted.mimeType || null,
      bytes: buffer.length,
      requested_duration_sec: requestedSec,
      duration_sec: Math.round(actualSec * 10) / 10,
      elapsed_ms: Date.now() - started,
      keyLen: key.length,
    });

    const id = interactionId || `lyria-${Date.now()}`;
    return {
      buffer,
      contentType,
      extension: outputFormat,
      durationSec: actualSec,
      providerPredictionId: id,
      model: `lyria/${model}`,
      metadata: {
        provider: "lyria",
        model,
        endpoint,
        output_format: outputFormat,
        returned_mime_type: extracted.mimeType || null,
        requested_duration_sec: requestedSec,
        ...(text ? { lyria_text: text } : {}),
        ...(structure !== undefined ? { lyria_structure: structure } : {}),
      },
    };
  }
}
