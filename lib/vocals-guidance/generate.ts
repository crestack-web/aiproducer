/**
 * Generates vocal guidance text with a TEXT model.
 *
 * Previously this called the Lyria music model (google/lyria-3-pro-preview)
 * through chat completions, which cannot return coaching JSON — so every
 * project silently fell back to the static PART_COACH copy and then cached
 * it forever. Now: Mistral chat (already configured for the producer/coach
 * layers) first, then an explicitly configured OpenRouter text model
 * (VOCALS_GUIDANCE_MODEL), else static guidance.
 */
import { isMistralConfigured, mistralChat } from "@/lib/providers/mistral";
import { hasOpenRouterKey } from "../music-generation/lyria-provider";
import {
  buildVocalsGuidancePrompt,
  parseVocalsGuidance,
  staticVocalsGuidance,
  type PartGuidance,
  type VocalGuidancePart,
  type VocalsGuidanceContext,
} from "./prompt";
import { callOpenRouterText } from "./openrouter-text";

export type VocalsGuidanceResult = {
  parts: Record<VocalGuidancePart, PartGuidance>;
  /** "model" when a text model produced the guidance, else "static". */
  source: "model" | "static";
};

export async function generateVocalsGuidance(
  ctx: VocalsGuidanceContext
): Promise<VocalsGuidanceResult> {
  const prompt = buildVocalsGuidancePrompt(ctx);

  if (isMistralConfigured()) {
    try {
      const raw = await mistralChat([{ role: "user", content: prompt }], {
        temperature: 0.2,
        maxTokens: 1500,
        responseFormat: "json_object",
      });
      const parsed = parseVocalsGuidance(raw);
      if (parsed) return { parts: parsed, source: "model" };
    } catch (e) {
      console.warn("[vocals-guidance] Mistral call failed; trying fallback", e);
    }
  }

  const openRouterModel = process.env.VOCALS_GUIDANCE_MODEL?.trim();
  if (openRouterModel && hasOpenRouterKey()) {
    try {
      const raw = await callOpenRouterText({
        model: openRouterModel,
        messages: [{ role: "user", content: prompt }],
      });
      const parsed = parseVocalsGuidance(raw);
      if (parsed) return { parts: parsed, source: "model" };
    } catch (e) {
      console.warn("[vocals-guidance] OpenRouter call failed; using static guidance", e);
    }
  }

  return { parts: staticVocalsGuidance(), source: "static" };
}
