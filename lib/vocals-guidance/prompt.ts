/**
 * Vocal guidance prompt building + parsing (pure, no React, no network).
 *
 * The Gemini/Lyria model (OpenRouter chat completions) is asked to produce,
 * for each vocal part (lead, double, harmony, adlib, background), a
 * plain-language "what / steps / example" coaching entry. The static
 * PART_COACH from lib/booth/coach.ts is the fallback when the model is
 * unavailable or returns something unparseable.
 */
import { PART_COACH, type PartCoach } from "@/lib/booth/coach";

export const VOCAL_GUIDANCE_PARTS = [
  "lead",
  "double",
  "harmony",
  "adlib",
  "background",
] as const;
export type VocalGuidancePart = (typeof VOCAL_GUIDANCE_PARTS)[number];
export type PartGuidance = PartCoach;

/** Static coaching copy, used when the model is not configured or fails. */
export function staticVocalsGuidance(): Record<VocalGuidancePart, PartGuidance> {
  const out = {} as Record<VocalGuidancePart, PartGuidance>;
  for (const k of VOCAL_GUIDANCE_PARTS) {
    out[k] = PART_COACH[k];
  }
  return out;
}

export type VocalsGuidanceContext = {
  title?: string | null;
  genre?: string | null;
  mood?: string | null;
  tempo?: string | null;
  sectionLabels?: string[];
};

export function buildVocalsGuidancePrompt(ctx: VocalsGuidanceContext): string {
  const lines: string[] = [];
  lines.push(
    "You are a plain-language vocal coach for an artist who is planning to record vocal takes over an AP Studio beat."
  );
  lines.push(
    "The artist may not know music terms, so explain each vocal part in everyday language."
  );
  if (ctx.title) lines.push(`Project: ${ctx.title}.`);
  if (ctx.genre) lines.push(`Genre: ${ctx.genre}.`);
  if (ctx.mood) lines.push(`Mood: ${ctx.mood}.`);
  if (ctx.tempo) lines.push(`Tempo: ${ctx.tempo} BPM.`);
  if (ctx.sectionLabels && ctx.sectionLabels.length) {
    lines.push(`Sections: ${ctx.sectionLabels.join(", ")}.`);
  }
  lines.push("The artist will record these vocal parts: lead, double, harmony, adlib, background.");
  lines.push("For EACH part, output one object with exactly these keys:");
  lines.push('- "what": one plain-language sentence for artists who may not know music terms.');
  lines.push('- "steps": 2-3 short plain-language instructions for recording this part.');
  lines.push('- "example": one concrete example the artist can copy.');
  lines.push(
    "Respond with only a JSON object (no markdown, no extra text) mapping each part name to its object:"
  );
  lines.push(
    '{"lead":{"what":"...","steps":["...","..."],"example":"..."},"double":{...},"harmony":{...},"adlib":{...},"background":{...}}'
  );
  return lines.join(" ");
}

/** Parses the model's JSON reply into per-part guidance; null when unusable. */
export function parseVocalsGuidance(raw: string): Record<VocalGuidancePart, PartGuidance> | null {
  if (!raw || typeof raw !== "string") return null;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const out = {} as Record<VocalGuidancePart, PartGuidance>;
  for (const k of VOCAL_GUIDANCE_PARTS) {
    const v = obj[k];
    if (!v || typeof v !== "object") return null;
    const g = v as Record<string, unknown>;
    if (typeof g.what !== "string" || typeof g.example !== "string") return null;
    if (!Array.isArray(g.steps) || g.steps.length < 1 || g.steps.length > 5) return null;
    for (const s of g.steps) {
      if (typeof s !== "string") return null;
    }
    out[k] = { what: g.what, steps: g.steps as string[], example: g.example };
  }
  return out;
}

export type NormalizedVocalsGuidancePart = { part: VocalGuidancePart } & PartGuidance;

const PART_ALIASES: Record<string, VocalGuidancePart> = {
  lead: "lead", main: "lead", double: "double", doubles: "double",
  harmony: "harmony", harmonies: "harmony", harm: "harmony",
  adlib: "adlib", adlibs: "adlib", background: "background",
  backgrounds: "background", backing: "background", bgv: "background", bgvs: "background",
};

/** Maps free-form part names ("ad-lib", "Ad Libs", "backing vocals") to a part. */
export function resolveVocalsGuidancePart(value: unknown): VocalGuidancePart | null {
  if (typeof value !== "string") return null;
  const key = value.toLowerCase().replace(/[^a-z]/g, "");
  if (PART_ALIASES[key]) return PART_ALIASES[key];
  for (const [alias, part] of Object.entries(PART_ALIASES)) {
    if (key.includes(alias)) return part;
  }
  return null;
}

function validEntry(part: VocalGuidancePart, v: unknown): NormalizedVocalsGuidancePart | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const g = v as Record<string, unknown>;
  if (typeof g.what !== "string" || !g.what.trim()) return null;
  if (typeof g.example !== "string" || !g.example.trim()) return null;
  if (!Array.isArray(g.steps)) return null;
  const steps = g.steps.filter((s): s is string => typeof s === "string" && !!s.trim());
  if (!steps.length) return null;
  return { part, what: g.what, steps, example: g.example };
}

/**
 * Normalizes any vocals-guidance payload shape into validated entries.
 * Accepts the API Record map ({harmony:{what,steps,example},...}), an
 * array of {part,...} entries, nested {parts}/{guidance:{parts}} wrappers;
 * string/null/malformed input yields [] instead of throwing.
 */
export function normalizeVocalsGuidanceParts(input: unknown): NormalizedVocalsGuidancePart[] {
  if (!input || typeof input !== "object") return [];
  if (Array.isArray(input)) {
    const out: NormalizedVocalsGuidancePart[] = [];
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const part = resolveVocalsGuidancePart(rec.part ?? rec.id ?? rec.name);
      if (!part || out.some((e) => e.part === part)) continue;
      const entry = validEntry(part, rec);
      if (entry) out.push(entry);
    }
    return out;
  }
  const obj = input as Record<string, unknown>;
  if ("parts" in obj) return normalizeVocalsGuidanceParts(obj.parts);
  if ("guidance" in obj) return normalizeVocalsGuidanceParts(obj.guidance);
  const out: NormalizedVocalsGuidancePart[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const part = resolveVocalsGuidancePart(key);
    if (!part || out.some((e) => e.part === part)) continue;
    const entry = validEntry(part, value);
    if (entry) out.push(entry);
  }
  return out;
}
