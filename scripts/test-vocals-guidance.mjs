/**
 * Checks for the Gemini/Lyria-driven vocals guidance feature:
 * - pure prompt/parser with static PART_COACH fallback
 * - OpenRouter text call helper
 * - generator (model call, parse, static fallback)
 * - API route with project-metadata caching
 * - per-track guidance panel (one part, for the clicked track — no stacked modal)
 * - Booth per-part coach card + AI guidance toggle
 * Run: node scripts/test-vocals-guidance.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
  } else {
    console.log("ok:", msg);
  }
}

const prompt = read("lib/vocals-guidance/prompt.ts");
const openrouterText = read("lib/vocals-guidance/openrouter-text.ts");
const generate = read("lib/vocals-guidance/generate.ts");
const route = read("app/api/projects/[id]/vocals-guidance/route.ts");
const sheet = read("components/track-vocal-guidance.tsx");
const producerView = read("components/producer-view.tsx");
const boothStage = read("components/booth/booth-record-stage.tsx");
const sessionUi = read("components/project-session-ui.tsx");
const consolePage = read("components/console-page.tsx");
const exampleRoute = read("app/api/projects/[id]/vocals-guidance/example/route.ts");
const examplePrompt = read("lib/vocals-guidance/example.ts");
const lyriaProvider = read("lib/music-generation/lyria-provider.ts");
const lyria = read("lib/music-generation/lyria-provider.ts");
const coach = read("lib/booth/coach.ts");

// Vocal part list: lead, double, harmony, adlib, background (matches PART_COACH).
assert(prompt.includes('"lead"') && prompt.includes('"double"') && prompt.includes('"harmony"') && prompt.includes('"adlib"') && prompt.includes('"background"'), "prompt lists lead, double, harmony, adlib, background");
assert(prompt.includes("import { PART_COACH, type PartCoach } from \"@/lib/booth/coach\";"), "prompt reuses the static PART_COACH");
assert(prompt.includes("export function staticVocalsGuidance()"), "staticVocalsGuidance fallback exists");
assert(prompt.includes("export function buildVocalsGuidancePrompt(ctx: VocalsGuidanceContext): string"), "prompt builder exists");
assert(prompt.includes("export function parseVocalsGuidance(raw: string)"), "parser exists");
assert(prompt.includes("if (!raw || typeof raw !== \"string\") return null;"), "parser rejects missing raw");

// The model is asked for JSON with what/steps/example per part.
assert(prompt.includes('"what"') && prompt.includes('"steps"') && prompt.includes('"example"'), "prompt asks for what/steps/example");

// Generator: TEXT model via AP model layer (OpenRouter light, Mistral fallback), never Lyria.
assert(generate.includes("apChat"), "generator uses AP text model layer");
assert(!generate.includes("lyriaModel()"), "generator does not call the Lyria music model");
assert(generate.includes("const parsed = parseVocalsGuidance(raw);"), "generator parses the model reply");
assert(generate.includes("if (parsed) return"), "generator uses parsed guidance");
assert(generate.includes("return { parts: staticVocalsGuidance(), source: \"static\" };"), "generator falls back to static on parse failure");

// OpenRouter text call uses the shared key/model/base resolution.
assert(openrouterText.includes("from \"../music-generation/lyria-provider\""), "openrouter-text imports key/model/base helpers");
assert(openrouterText.includes("apiBase()"), "openrouter-text uses apiBase");
assert(openrouterText.includes("lyriaModel()"), "openrouter-text defaults the model to lyriaModel()");
assert(openrouterText.includes("openRouterApiKey()"), "openrouter-text reads the key");
assert(openrouterText.includes("/chat/completions"), "openrouter-text posts to chat/completions");
assert(lyria.includes("export function apiBase()"), "apiBase is exported from the lyria provider");

// Route: auth + ownership, caches generated guidance on project metadata.
assert(route.includes('import { requireUser } from "@/lib/auth";'), "route requires auth");
assert(route.includes(".eq(\"user_id\", user.id)"), "route checks project ownership");
assert(route.includes("vocals_guidance: result.parts,"), "route caches guidance in project metadata");
assert(route.includes("vocals_guidance_source: result.source,"), "route caches the guidance source");
assert(route.includes('meta.vocals_guidance_source === "model"'), "route only serves model guidance from cache");
assert(route.includes('if (result.source === "model")'), "route does not cache static guidance");

// Per-track panel: one part for the clicked track, never the stacked list.
assert(sheet.includes("fetch(`/api/projects/${projectId}/vocals-guidance`)"), "panel fetches /api/projects/:id/vocals-guidance");
assert(!sheet.includes("VOCAL_GUIDANCE_PARTS.map"), "panel does not stack every part");
assert(sheet.includes("resolveTrackGuidancePart(track)"), "panel resolves the clicked track's part");
assert(sheet.includes("guidance.what") && sheet.includes("guidance.steps") && sheet.includes("guidance.example"), "panel renders what/steps/example");
assert(sheet.includes("staticVocalsGuidance()"), "panel shows static coaching instantly / on fetch failure");
assert(sheet.includes("guidanceCache"), "coaching fetch is cached per project (no refetch storms)");

// Booth wiring: AI guidance toggle + per-part coach card with example vocal.
assert(sessionUi.includes('key: "ai-guidance"'), "Booth advanced menu has the AI guidance toggle");
assert(sessionUi.includes("AI_GUIDANCE_PREF_KEY"), "Booth toggle shares the Console preference");
assert(sessionUi.includes("guidancePart={"), "Booth passes the current part to the stage");
assert(boothStage.includes("usePartGuidance("), "Booth stage loads AI coaching for the current part");
assert(boothStage.includes("<HearExampleButton"), "Booth stage can play the part example");
assert(!sessionUi.includes("VocalsGuidanceSheet"), "Booth no longer renders the stacked sheet");

// Console wiring: track click shows that track's guidance; toggle respected.
assert(producerView.includes("<TrackVocalGuidancePanel"), "Console renders the per-track panel");
assert(producerView.includes("noteGuidanceTrackClick(tr.id)"), "track clicks request guidance");
assert(producerView.includes("shouldShowTrackGuidance({"), "panel visibility uses the tested rules");
assert(producerView.includes("toggleAiGuide"), "AI guide toggle handler exists");
assert(!consolePage.includes("VocalsGuidanceSheet"), "Console no longer renders the stacked sheet");

// Example vocals: Lyria acapella per part, cached, capped.
assert(examplePrompt.includes("acapella"), "example prompt is acapella");
assert(examplePrompt.includes("no instruments"), "example prompt forbids instruments");
for (const k of ["lead", "double", "harmony", "adlib", "background"]) {
  assert(examplePrompt.includes(`${k}:`), `example direction for ${k}`);
}
assert(lyriaProvider.includes("lyriaPromptOverride"), "Lyria provider supports prompt override");
assert(exampleRoute.includes("assertDailyProviderCap"), "example route is daily-capped");
assert(exampleRoute.includes('kind: "vocals_example"'), "example attempts recorded as jobs");
assert(exampleRoute.includes("getSharedExample"), "example audio shared across users via durable storage");
assert(sheet.includes("hearExample"), "panel can request example vocals");
assert(sheet.includes("<audio"), "panel plays example vocals");

// Static copy still covers the same part kinds.
for (const k of ["lead", "double", "harmony", "adlib", "background"]) {
  assert(coach.includes(`  ${k}: {`), `coach has a ${k} entry`);
}

assert(prompt.includes("export function normalizeVocalsGuidanceParts"), "shared guidance normalizer exists");
const apChat = read("components/ap-chat.tsx");
assert(apChat.includes("normalizeVocalsGuidanceParts(j)"), "AP chat normalizes guidance payload (no .find on Record map)");
assert(apChat.includes("staticVocalsGuidance()[want]"), "AP chat falls back to static guidance");
assert(sheet.includes("normalizeVocalsGuidanceParts(j)"), "track panel validates guidance entries before steps.map");

if (process.exitCode) { console.error("\nVocals guidance checks FAILED"); } else { console.log("\nAll vocals guidance checks passed"); }
