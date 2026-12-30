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
import { apChat, isApModelConfigured } from "@/lib/providers/ap-model";
import {
  buildVocalsGuidancePrompt,
  parseVocalsGuidance,
  staticVocalsGuidance,
  type PartGuidance,
  type VocalGuidancePart,
  type VocalsGuidanceContext,
} from "./prompt";

export type VocalsGuidanceResult = {
  parts: Record<VocalGuidancePart, PartGuidance>;
  /** "model" when a text model produced the guidance, else "static". */
  source: "model" | "static";
};

export async function generateVocalsGuidance(
  ctx: VocalsGuidanceContext
): Promise<VocalsGuidanceResult> {
  const prompt = buildVocalsGuidancePrompt(ctx);

  if (isApModelConfigured()) {
    try {
      const { text: raw } = await apChat([{ role: "user", content: prompt }], {
        tier: "light",
        temperature: 0.2,
        maxTokens: 1500,
        responseFormat: "json_object",
        modelOverride: process.env.VOCALS_GUIDANCE_MODEL?.trim() || undefined,
      });
      const parsed = parseVocalsGuidance(raw);
      if (parsed) return { parts: parsed, source: "model" };
    } catch (e) {
      console.warn("[vocals-guidance] model call failed; using static guidance", e);
    }
  }

  return { parts: staticVocalsGuidance(), source: "static" };
}
