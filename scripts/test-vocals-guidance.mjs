/**
 * Checks for the Gemini/Lyria-driven vocals guidance feature:
 * - pure prompt/parser with static PART_COACH fallback
 * - OpenRouter text call helper
 * - generator (model call, parse, static fallback)
 * - API route with project-metadata caching
 * - guidance sheet modal (not a full page)
 * - Booth advanced menu entry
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
const sheet = read("components/vocals-guidance-sheet.tsx");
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

// Generator: TEXT model (Mistral), never the Lyria music model.
assert(generate.includes("mistralChat"), "generator uses Mistral text chat");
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

// Modal: fetches the guidance and renders each part (not a full page).
assert(sheet.includes("fetch(`/api/projects/${projectId}/vocals-guidance`)"), "modal fetches /api/projects/:id/vocals-guidance");
assert(sheet.includes("VOCAL_GUIDANCE_PARTS.map((k) => {"), "modal maps each vocal part");
assert(sheet.includes("g.what") && sheet.includes("g.steps") && sheet.includes("g.example"), "modal renders what/steps/example");
assert(sheet.includes("className=\"ap-sheet-backdrop\""), "modal uses the sheet backdrop (not a full page)");

// Booth wiring: advanced menu entry + sheet render.
assert(sessionUi.includes('key: "vocals-guidance"'), "Booth advanced menu has a Vocals guidance entry");
assert(sessionUi.includes('setVocalsGuidanceOpen(true);'), "menu entry opens the guidance sheet");
assert(sessionUi.includes("<VocalsGuidanceSheet"), "Booth renders VocalsGuidanceSheet");
assert(sessionUi.includes("projectId={id}"), "sheet gets the project id");

// Console wiring: an opener must exist (state alone never opens the sheet).
assert(consolePage.includes("setVocalsGuidanceOpen(true)"), "Console has a Vocals guidance opener");
assert(consolePage.includes("<VocalsGuidanceSheet"), "Console renders VocalsGuidanceSheet");
assert(sheet.includes("Loading guidance"), "sheet shows a loading state");

// Example vocals: Lyria acapella per part, cached, capped.
assert(examplePrompt.includes("acapella"), "example prompt is acapella");
assert(examplePrompt.includes("no instruments"), "example prompt forbids instruments");
for (const k of ["lead", "double", "harmony", "adlib", "background"]) {
  assert(examplePrompt.includes(`${k}:`), `example direction for ${k}`);
}
assert(lyriaProvider.includes("lyriaPromptOverride"), "Lyria provider supports prompt override");
assert(exampleRoute.includes("assertDailyProviderCap"), "example route is daily-capped");
assert(exampleRoute.includes('kind: "vocals_example"'), "example attempts recorded as jobs");
assert(exampleRoute.includes("vocals_guidance_examples"), "example audio cached on project");
assert(sheet.includes("hearExample"), "modal can request example vocals");
assert(sheet.includes("<audio"), "modal plays example vocals");

// Static copy still covers the same part kinds.
for (const k of ["lead", "double", "harmony", "adlib", "background"]) {
  assert(coach.includes(`  ${k}: {`), `coach has a ${k} entry`);
}

if (process.exitCode) { console.error("\nVocals guidance checks FAILED"); } else { console.log("\nAll vocals guidance checks passed"); }
