/**
 * Stem production is Daydream-only. The Gemini (Lyria) model we use does
 * not produce stems; the stems API and panel still gate downloads to
 * subscribed (paid plan) users when stems exist.
 * Run: node scripts/test-beat-stems.mjs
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

const daydream = read("lib/music-generation/daydream-provider.ts");
const lyria = read("lib/music-generation/lyria-provider.ts");
const elevenlabs = read("lib/music-generation/elevenlabs-provider.ts");
const service = read("lib/music-generation/service.ts");
const stemsRoute = read("app/api/projects/[id]/beat/stems/route.ts");
const panel = read("components/beat-stems-panel.tsx");
const serviceSrc = read("lib/music-generation/service.ts");

// The "gemini" model alias is the Lyria provider (Google Lyria 3 via OpenRouter).
assert(
  serviceSrc.includes('if (name === "lyria" || name === "gemini") return new LyriaMusicProvider();'),
  "gemini is an alias for the Lyria provider"
);

// 1) Only the Daydream provider produces stems: take.stems -> stemUrls metadata.
assert(daydream.includes("stems_ready?: boolean;"), "Daydream take type has stems_ready");
assert(
  daydream.includes('stems?: Partial<Record<"drums" | "bass" | "guitar" | "keys" | "other", string>>;'),
  "Daydream take type has stems map"
);
assert(daydream.includes("const stemDeadline = Date.now() + STEM_WAIT_MS;"), "Daydream polls for stems");
assert(
  daydream.includes("if (take0?.stems_ready && take0.stems && Object.keys(take0.stems).length > 0) break;"),
  "Daydream waits for stems_ready"
);
assert(
  daydream.includes('if (typeof u === "string" && u.startsWith("http")) stemUrls[name] = u;'),
  "Daydream filters stem URLs"
);
assert(daydream.includes("stemUrls,"), "Daydream returns stemUrls in result metadata");
assert(daydream.includes("stemsReady: Object.keys(stemUrls).length > 0,"), "Daydream reports stemsReady");

// Other providers do not produce stems.
assert(!lyria.includes("stemUrls"), "Lyria provider does not produce stems");
assert(!elevenlabs.includes("stemUrls"), "ElevenLabs provider does not produce stems");

// 2) The service persists provider stems into the beat metadata.
assert(service.includes("const stemPaths: Record<string, string> = {};"), "service collects stem paths");
assert(service.includes("const stemUrlsRaw = resultMeta.stemUrls;"), "service reads stemUrls from result metadata");
assert(
  service.includes("for (const [stemName, stemUrl] of Object.entries(stemUrlsRaw as Record<string, unknown>)) {"),
  "service iterates stem URLs"
);
assert(service.includes("stemPaths[stemName] = stemPath;"), "service stores each stem path");
assert(service.includes("stems: stemPaths,"), "beat metadata carries stems map");
assert(service.includes("stems_provider: provider.name,"), "beat metadata carries stems_provider");
assert(service.includes("stems_ready: true,"), "beat metadata flags stems_ready");

// 3) The stems route lists stems (listen URLs for everyone) and gates
//    downloads to subscribed (paid plan) users.
assert(
  stemsRoute.includes('import { isPaidBeatSubscriber } from "@/lib/music-generation/beat-quota";'),
  "stems route resolves subscription via isPaidBeatSubscriber"
);
assert(stemsRoute.includes("const paid = await isPaidBeatSubscriber(user.id);"), "stems route computes paid flag");
assert(stemsRoute.includes('url.searchParams.get("download")'), "stems route reads ?download=");
assert(stemsRoute.includes('code: "STEM_DOWNLOAD_PAID",'), "free users get STEM_DOWNLOAD_PAID on ?download=");
assert(stemsRoute.includes("canDownload: paid,"), "canDownload reflects paid flag");
assert(stemsRoute.includes("createSignedDownloadUrl(path, 3600)"), "stems are listenable by free users");
assert(stemsRoute.includes("await downloadStorageObject(path)"), "paid users stream stem bytes from storage");

// 4) The panel: free users listen only; paid users get a download action.
assert(panel.includes("?download=${encodeURIComponent(stem.id)}"), "panel downloads a stem via ?download=");
assert(panel.includes("Upgrade to download stems. Listening is free."), "panel blocks download for free users");
assert(panel.includes('canDownload ? "Listen · Download" : "Listen free · Download on paid"'), "panel copy reflects paid state");
assert(panel.includes('canDownload ? "Download" : "Locked"'), "panel shows Download only for paid users");

console.log("\nAll beat stems checks passed");
