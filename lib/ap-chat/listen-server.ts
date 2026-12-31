/**
 * AP Chat listening — server side. Downloads the real audio from R2,
 * builds a capped excerpt, sends it to an audio-capable OpenRouter
 * model as an `input_audio` part, returns its observations.
 * Never throws: failure => status "unavailable" with no summary, so AP
 * answers from inventory/analysis and says listening didn't run.
 */
import { downloadStorageObject, headStorageObject, isStoragePath } from "@/lib/storage";
import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { apiBase, hasOpenRouterKey, openRouterApiKey } from "@/lib/music-generation/lyria-provider";
import type { ApChatListening, ApChatSectionRef } from "./types";
import {
  audioModel,
  buildExcerptWav,
  buildListeningPrompt,
  listenMaxSeconds,
  listeningEnabled,
  pickExcerptWindows,
  wavDurationMs,
  LISTEN_MAX_BYTES_DEFAULT,
} from "./listening";

export type ListenTarget = {
  audioPath: string;
  /** e.g. "produced master v2" */
  label: string;
  durationMs: number | null;
};

function formatOf(path: string): "wav" | "mp3" | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".wav")) return "wav";
  if (lower.endsWith(".mp3")) return "mp3";
  return null;
}

export async function listenToAudio(input: {
  target: ListenTarget | null;
  sections: ApChatSectionRef[];
  title: string;
  genre: string | null;
  question: string;
}): Promise<ApChatListening> {
  const base: ApChatListening = { status: "unavailable", summary: null, model: null, target: null, heardAt: null };
  if (!listeningEnabled()) return { ...base, status: "disabled" };
  if (!input.target || !isStoragePath(input.target.audioPath)) return { ...base, status: "no_audio" };
  if (!hasOpenRouterKey()) return base;
  const format = formatOf(input.target.audioPath);
  if (!format) return { ...base, target: input.target.label };

  try {
    const head = await headStorageObject(input.target.audioPath).catch(() => null);
    if (head && head.size > LISTEN_MAX_BYTES_DEFAULT && format === "mp3") {
      return { ...base, target: input.target.label };
    }
    const bytes = await downloadStorageObject(input.target.audioPath);
    if (bytes.length > LISTEN_MAX_BYTES_DEFAULT * 4) return { ...base, target: input.target.label };

    let audio: Buffer;
    let audioFormat: "wav" | "mp3";
    let windows = pickExcerptWindows(input.sections, input.target.durationMs, listenMaxSeconds());
    if (format === "wav") {
      const durationMs = input.target.durationMs ?? wavDurationMs(bytes);
      windows = pickExcerptWindows(input.sections, durationMs, listenMaxSeconds());
      const excerpt = buildExcerptWav(bytes, windows);
      if (!excerpt) return { ...base, target: input.target.label };
      audio = excerpt;
      audioFormat = "wav";
    } else {
      if (bytes.length > LISTEN_MAX_BYTES_DEFAULT) return { ...base, target: input.target.label };
      audio = bytes;
      audioFormat = "mp3";
      windows = [{ startMs: 0, endMs: input.target.durationMs ?? 0, label: "full song" }];
    }

    const model = audioModel();
    const targetLabel = `${input.target.label}, ${windows.map((w) => w.label).join("+")} excerpt`;
    const res = await fetchWithTimeout(
      `${apiBase()}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openRouterApiKey()}`,
          "X-Title": "AP Studio",
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 700,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: buildListeningPrompt({
                    title: input.title,
                    genre: input.genre,
                    target: targetLabel,
                    windows,
                    question: input.question,
                  }),
                },
                {
                  type: "input_audio",
                  input_audio: { data: audio.toString("base64"), format: audioFormat },
                },
              ],
            },
          ],
        }),
      },
      45_000
    );
    if (!res.ok) {
      console.warn("[ap-chat] listening model error", res.status);
      return { ...base, target: targetLabel, model };
    }
    const json = (await res.json()) as { choices?: { message?: { content?: string | null } }[] };
    const summary = json.choices?.[0]?.message?.content?.trim();
    if (!summary) return { ...base, target: targetLabel, model };
    return {
      status: "heard",
      summary: summary.slice(0, 2400),
      model,
      target: targetLabel,
      heardAt: new Date().toISOString(),
    };
  } catch (e) {
    console.warn("[ap-chat] listening failed", e instanceof Error ? e.message : e);
    return { ...base, target: input.target.label };
  }
}
