/**
 * Generates vocal guidance via the Gemini/Lyria model (OpenRouter chat
 * completions). Falls back to the static PART_COACH guidance when the
 * model is not configured or the reply cannot be parsed.
 */
import { hasOpenRouterKey, lyriaModel } from "../music-generation/lyria-provider";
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
  /** "model" when the Gemini/Lyria model produced the guidance, else "static". */
  source: "model" | "static";
};

export async function generateVocalsGuidance(
  ctx: VocalsGuidanceContext
): Promise<VocalsGuidanceResult> {
  if (!hasOpenRouterKey()) {
    return { parts: staticVocalsGuidance(), source: "static" };
  }
  try {
    const prompt = buildVocalsGuidancePrompt(ctx);
    const raw = await callOpenRouterText({
      model: lyriaModel(),
      messages: [{ role: "user", content: prompt }],
    });
    const parsed = parseVocalsGuidance(raw);
    if (parsed) {
      return { parts: parsed, source: "model" };
    }
  } catch (e) {
    console.warn("[vocals-guidance] model call failed; using static guidance", e);
  }
  return { parts: staticVocalsGuidance(), source: "static" };
}
