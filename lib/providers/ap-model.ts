import { fetchWithTimeout } from "@/lib/fetch-timeout";
import { isMistralConfigured, mistralChat, getMistralModel } from "./mistral";
import { hasOpenRouterKey, openRouterApiKey, apiBase } from "@/lib/music-generation/lyria-provider";

/**
 * AP text-model layer (server-side only).
 *
 * More capable OpenRouter models for the surfaces where quality matters,
 * Mistral preserved as fallback. Verified against OpenRouter's public
 * models API 2026-12-30:
 *  - chat / plan: anthropic/claude-sonnet-5.6  ($2 / $10 per 1M in/out, 1M ctx,
 *    response_format + structured_outputs + tools)
 *  - light:       openai/gpt-6.1-terra         ($1 / $5 per 1M, 1.05M ctx,
 *    response_format + structured_outputs + tools)
 * Previously every text call ran mistral-small-latest.
 *
 * Env (all optional; defaults above):
 *  OPENROUTER_CHAT_MODEL, OPENROUTER_PLAN_MODEL, OPENROUTER_LIGHT_MODEL
 *  AP_OPENROUTER_TEXT=0  kill switch -> Mistral-only, as before.
 * Key: OPENROUTER_API_KEY (shared with Lyria). Never logged.
 *
 * Cost guardrails: callers keep their existing maxTokens caps and credit
 * metering; a failed OpenRouter call falls back to Mistral instead of
 * retrying the paid flagship, so worst case is one flagship attempt.
 */

export type ApModelTier = "chat" | "plan" | "light";

export type ApChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type ApChatOptions = {
  tier: ApModelTier;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: "text" | "json_object";
  /** Explicit model override (e.g. VOCALS_GUIDANCE_MODEL); OpenRouter only. */
  modelOverride?: string;
};

export type ApChatResult = {
  text: string;
  provider: "openrouter" | "mistral";
  model: string;
};

const DEFAULT_MODELS: Record<ApModelTier, string> = {
  chat: "anthropic/claude-sonnet-5.6",
  plan: "anthropic/claude-sonnet-5.6",
  light: "openai/gpt-6.1-terra",
};

const ENV_BY_TIER: Record<ApModelTier, string> = {
  chat: "OPENROUTER_CHAT_MODEL",
  plan: "OPENROUTER_PLAN_MODEL",
  light: "OPENROUTER_LIGHT_MODEL",
};

export function apModelForTier(tier: ApModelTier): string {
  return process.env[ENV_BY_TIER[tier]]?.trim() || DEFAULT_MODELS[tier];
}

export function isOpenRouterTextEnabled(): boolean {
  return process.env.AP_OPENROUTER_TEXT?.trim() !== "0" && hasOpenRouterKey();
}

/** True when any AP text model can run (OpenRouter flagship or Mistral). */
export function isApModelConfigured(): boolean {
  return isOpenRouterTextEnabled() || isMistralConfigured();
}

/** Provider/model that would serve a tier right now, for metadata/reporting. */
export function apModelInfo(tier: ApModelTier): { provider: string; model: string } {
  if (isOpenRouterTextEnabled()) return { provider: "openrouter", model: apModelForTier(tier) };
  if (isMistralConfigured()) return { provider: "mistral", model: getMistralModel() };
  return { provider: "deterministic", model: "none" };
}

async function openRouterChat(
  messages: ApChatMessage[],
  opts: ApChatOptions
): Promise<ApChatResult> {
  const model = opts.modelOverride?.trim() || apModelForTier(opts.tier);
  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: opts.temperature ?? 0.4,
    max_tokens: opts.maxTokens ?? 2048,
  };
  if (opts.responseFormat === "json_object") {
    body.response_format = { type: "json_object" };
  }
  const res = await fetchWithTimeout(
    `${apiBase()}/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${openRouterApiKey()}`,
        "X-Title": "AP Studio",
      },
      body: JSON.stringify(body),
    },
    opts.tier === "light" ? 30_000 : 45_000
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const safe = text.slice(0, 300).replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
    throw new Error(`OpenRouter ${opts.tier} model error ${res.status}: ${safe || res.statusText}`);
  }
  const json = (await res.json()) as {
    choices?: { message?: { content?: string | null } }[];
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content || typeof content !== "string" || !content.trim()) {
    throw new Error("OpenRouter returned empty content");
  }
  return { text: content.trim(), provider: "openrouter", model };
}

/**
 * AP chat completion: capable OpenRouter model first, Mistral fallback.
 * Throws only when every configured provider fails (callers already have
 * deterministic/static fallbacks for that case).
 */
export async function apChat(
  messages: ApChatMessage[],
  opts: ApChatOptions
): Promise<ApChatResult> {
  if (isOpenRouterTextEnabled()) {
    try {
      return await openRouterChat(messages, opts);
    } catch (e) {
      if (!isMistralConfigured()) throw e;
      console.warn(
        `[ap-model] OpenRouter ${opts.tier} failed, falling back to Mistral:`,
        e instanceof Error ? e.message : e
      );
    }
  }
  const text = await mistralChat(messages, {
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    responseFormat: opts.responseFormat,
  });
  return { text, provider: "mistral", model: getMistralModel() };
}
