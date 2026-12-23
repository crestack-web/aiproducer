/**
 * Example-vocal prompts for the vocals guidance modal.
 *
 * Each part gets a short acapella Lyria performance so the artist can HEAR
 * what a lead / double / harmony / ad-lib / background part sounds like
 * before recording their own. One shared original hook line across parts
 * makes the difference between parts obvious.
 */
import type { VocalGuidancePart } from "./prompt";

export const EXAMPLE_HOOK = "We rise together, shining through the night";

const PART_DIRECTION: Record<VocalGuidancePart, string> = {
  lead: "one solo singer performing the main lead vocal, clear and upfront, singing the hook line twice with confident phrasing",
  double:
    "the same lead vocal doubled: two identical takes of the hook line sung in perfect unison, slightly wider and thicker, no harmony notes",
  harmony:
    "a lead vocal singing the hook line with a second voice harmonizing a third above it throughout, both voices clearly audible",
  adlib:
    "a lead vocal singing the hook line while a second voice adds short ad-lib shouts and responses in the gaps, like 'yeah!', 'oh!', 'let's go!'",
  background:
    "soft background vocals only: a small group singing gentle 'ooh' and 'aah' pads and echoing the last words of the hook line, no lead vocal",
};

export function buildExampleVocalPrompt(opts: {
  part: VocalGuidancePart;
  genre?: string | null;
  mood?: string | null;
  bpm?: number | null;
}): string {
  const style = [opts.genre, opts.mood].filter(Boolean).join(", ");
  const tempo = opts.bpm && opts.bpm > 0 ? ` at about ${Math.round(opts.bpm)} BPM` : "";
  return [
    `Short acapella vocal example, about 15 seconds long${tempo}.`,
    `Performance: ${PART_DIRECTION[opts.part]}.`,
    `Hook line to sing: "${EXAMPLE_HOOK}".`,
    style ? `Style: ${style}.` : "",
    "Voices only. Absolutely no instruments, no drums, no bass, no beat, no backing track — pure unaccompanied singing, dry and close-mic'd, like a studio vocal take.",
  ]
    .filter(Boolean)
    .join("\n");
}
