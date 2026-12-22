/**
 * Checks for beat-generation tuning controls (genre blend, key, structure,
 * groove/feel, density, brightness, avoid) from prompt builder through API/UI.
 * Run: node scripts/test-beat-tuning.mjs
 */
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import ts from "typescript";

const require = createRequire(import.meta.url);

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

// Compile the provider module in-memory so we can exercise the real prompt builder.
const providerSrc = read("lib/music-generation/provider.ts");
const compiled = ts.transpileModule(providerSrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const mod = { exports: {} };
new Function("exports", "require", "module", compiled)(mod.exports, require, mod);
const { buildInstrumentalPrompt } = mod.exports;

const base = buildInstrumentalPrompt({ genre: "R&B", mood: "Emotional", bpm: 95 });
assert(base.includes("Create an instrumental R&B production"), "baseline prompt unchanged");
assert(!base.includes("Avoid:"), "baseline prompt has no avoid clause");

const tuned = buildInstrumentalPrompt({
  genre: "R&B",
  genreSecondary: "Afrobeats",
  genreBlend: 60,
  key: "F# minor",
  structure: "intro, drop/chorus, breakdown, drop/chorus, outro",
  groove: "Swung",
  drumDensity: "Sparse",
  brightness: "Dark",
  avoid: "no guitars, less hi-hats",
});
assert(
  tuned.includes("R&B as the foundation (60%) blended with Afrobeats influences (40%)"),
  "genre blend renders primary/secondary weights"
);
assert(tuned.includes("Harmonic center / key feel: F# minor"), "key included in prompt");
assert(tuned.includes("intro, drop/chorus, breakdown, drop/chorus, outro"), "structure included in prompt");
assert(tuned.includes("swung groove with a laid-back bounce"), "groove language included in prompt");
assert(tuned.includes("sparse arrangement, lots of space, minimal layers"), "density language included in prompt");
assert(tuned.includes("dark, moody tone with warm low end and muted highs"), "brightness language included in prompt");
assert(tuned.includes("Avoid: no guitars, less hi-hats"), "avoid clause included in prompt");

const clamped = buildInstrumentalPrompt({
  genre: "R&B",
  genreSecondary: "Afrobeats",
  genreBlend: 200,
});
assert(
  clamped.includes("R&B as the foundation (100%) blended with Afrobeats influences (0%)"),
  "genre blend clamps to 0-100"
);

const sameGenre = buildInstrumentalPrompt({
  genre: "R&B",
  genreSecondary: "R&B",
});
assert(!sameGenre.includes("influences"), "identical primary/secondary genres skip blend clause");

// Plumbing: types, plan builder, enqueue, route schema + both enqueue paths, Studio UI.
const types = read("lib/music-generation/types.ts");
const service = read("lib/music-generation/service.ts");
const route = read("app/api/projects/[id]/generate-beat/route.ts");
const studio = read("app/app/studio/page.tsx");

for (const field of [
  "genreSecondary",
  "genreBlend",
  "groove",
  "drumDensity",
  "brightness",
  "avoid",
  "key",
  "structure",
]) {
  assert(types.includes(`${field}?:`), `MusicGenerationRequest has ${field}`);
  assert(new RegExp(`^\\s*${field}: z\\.`, "m").test(route), `route schema accepts ${field}`);
  assert(route.includes(`${field}: parsed.data.${field}`), `route forwards ${field}`);
  assert(service.includes(`${field}: req.${field}`), `service passes ${field} into plan`);
  assert(studio.includes(`${field}:`), `studio sends ${field}`);
}
assert((route.match(/genreSecondary: parsed\.data\.genreSecondary/g) || []).length === 2, "route forwards tuning to both variants");
assert(studio.includes("tuningFields") && studio.includes("...tuningFields"), "studio shares tuning fields across generate and tweak");
assert(studio.includes("Blend with (optional)") && studio.includes("Avoid"), "studio renders blend and avoid controls");

console.log("\nAll beat tuning checks passed");
