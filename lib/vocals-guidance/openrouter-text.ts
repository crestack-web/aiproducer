/**
 * Minimal OpenRouter chat-completions text caller for guidance generation.
 * Reuses the key/model/base resolution from the Lyria provider module.
 */
import { apiBase, lyriaModel, openRouterApiKey } from "../music-generation/lyria-provider";

export async function callOpenRouterText(opts: {
  model?: string;
  messages: Array<{ role: string; content: string }>;
  timeoutMs?: number;
}): Promise<string> {
  const key = openRouterApiKey();
  if (!key) throw new Error("OPENROUTER_API_KEY is not configured");
  const model = opts.model || lyriaModel();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30000);
  try {
    const res = await fetch(`${apiBase()}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: opts.messages,
        temperature: 0.2,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`OpenRouter text call failed (HTTP ${res.status})`);
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("OpenRouter returned no text");
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}
