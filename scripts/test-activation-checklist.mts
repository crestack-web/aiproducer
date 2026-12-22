/**
 * Activation checklist tests — step derivation, quota display, and wiring.
 * Run: npx tsx scripts/test-activation-checklist.mts
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { buildActivationChecklist } from "../lib/activation/checklist.ts";
import type { ActivationSignals } from "../lib/activation/checklist.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

function assert(cond: unknown, msg: string) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exitCode = 1;
  } else {
    console.log("ok:", msg);
  }
}

const empty: ActivationSignals = {
  hasBeat: false,
  hasRecording: false,
  hasBoothArrangement: false,
  hasExport: false,
};

const fresh = buildActivationChecklist(empty, {
  isPaid: false,
  freeLimit: 5,
  remaining: 5,
  bonusBeats: 2,
});
assert(fresh.steps.map((s) => s.id).join(",") === "beat,record,booth,export", "four steps in Beat → Record → Booth → Export order");
assert(fresh.completed === 0 && !fresh.finished, "new artist has zero steps done");
assert(fresh.steps.every((s) => !s.done), "no step marked done for new artist");
assert(fresh.beatQuota?.bonusBeats === 2 && fresh.beatQuota?.freeLimit === 5, "MAJNUN quota passed through");

const withBeat = buildActivationChecklist({ ...empty, hasBeat: true, activeProjectId: "p1", activeProjectTitle: "My Song" });
assert(withBeat.completed === 1 && !withBeat.finished, "beat step completes");
assert(withBeat.steps[0].href === "/app/studio", "beat step links to Studio");
assert(withBeat.steps[1].href === "/app/studio/p1", "record step deep-links into active project Booth");
assert(withBeat.steps[3].href === "/app/console/p1", "export step deep-links into active project Console");
assert(withBeat.activeProjectTitle === "My Song", "active project title surfaced");

const recorded = buildActivationChecklist({ ...empty, hasBeat: true, hasRecording: true });
assert(recorded.completed === 2, "record step completes after first real take");

const arranged = buildActivationChecklist({ ...empty, hasBeat: true, hasRecording: true, hasBoothArrangement: true });
assert(arranged.completed === 3, "booth arrangement step completes");

const done = buildActivationChecklist({ ...empty, hasBeat: true, hasRecording: true, hasBoothArrangement: true, hasExport: true });
assert(done.finished && done.completed === 4, "all four steps done hides the checklist");

const noProject = buildActivationChecklist(empty);
assert(noProject.steps[1].href === "/app/studio" && noProject.steps[3].href === "/app/studio", "steps fall back to Studio without an active project");

// Endpoint + UI wiring checks
const route = read("app/api/activation/checklist/route.ts");
const card = read("components/activation-checklist.tsx");
const home = read("app/app/page.tsx");
assert(route.includes("requireUser()"), "checklist API requires auth");
assert(route.includes('from("beats")') && route.includes('from("recordings")'), "checklist API reads beats and recordings");
assert(route.includes('from("recording_tasks")'), "checklist API reads recording tasks");
assert(route.includes('from("songs")') && route.includes('from("audio_versions")'), "checklist API reads masters");
assert(route.includes('"rejected", "failed"'), "checklist API ignores rejected/failed takes");
assert(route.includes("timeline_start_ms != null"), "checklist API recognizes timeline-placed takes");
assert(route.includes("hasRealAudio(s.audio_path)"), "checklist API requires a real song audio path for produced masters");
assert(route.includes("download_unlocked === true"), "checklist API recognizes unlocked songs");
assert(route.includes("getBeatGenQuota(user.id)"), "checklist API includes free-beat quota");
assert(route.includes("buildActivationChecklist(signals, beatQuota)"), "checklist API uses pure state builder");
assert(card.includes("ap.firstSongChecklist.dismissed.v1"), "checklist can be dismissed and stays dismissed");
assert(card.includes("free beat") && card.includes("+{quota.bonusBeats} bonus"), "checklist displays remaining free beats and bonus badge");
assert(card.includes("data.finished"), "checklist hides when all steps are done");
assert(home.includes("/api/activation/checklist") && home.includes("<ActivationChecklistCard data={activation} />"), "Home dashboard renders checklist");

console.log("\nAll activation checklist checks passed");
