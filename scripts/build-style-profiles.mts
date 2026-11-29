/**
 * Build style profiles from reference songs the owner has rights to.
 * Measurements only: no audio is copied into the repo or uploaded anywhere.
 *
 *   REF_DIR=/path/to/refs PROVENANCE="owner's own releases" node --import tsx scripts/build-style-profiles.mts
 *
 * Layout: REF_DIR/{afrobeats|rnb|trap}/song.wav  (MP3 also works if ffmpeg is installed)
 * Optional stems for vocal measurements: song.vocal.wav + song.beat.wav next to song.wav
 * Writes: lib/ap-engine/profiles/styles/{genre}.json
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { normalizeToInternalPcm } from "../lib/ap-engine/ingestion/normalize";
import { buildStyleProfile, measureStyleFeatures, type StyleFeatures } from "../lib/ap-engine/profiles/style-profile";

const refDir = process.env.REF_DIR;
const provenance = process.env.PROVENANCE || "owner-supplied references (rights confirmed by owner)";
if (!refDir || !existsSync(refDir)) {
  console.error("Set REF_DIR to a folder with afrobeats/, rnb/, trap/ subfolders.");
  process.exit(1);
}
const outDir = path.join(process.cwd(), "lib", "ap-engine", "profiles", "styles");
mkdirSync(outDir, { recursive: true });

const isMain = (f: string) => /\.(wav|mp3|m4a|flac)$/i.test(f) && !/\.(vocal|beat)\.[a-z0-9]+$/i.test(f);
const load = async (p: string) => (await normalizeToInternalPcm(readFileSync(p), p)).pcm;

for (const genre of readdirSync(refDir)) {
  const dir = path.join(refDir, genre);
  let songs: string[] = [];
  try {
    songs = readdirSync(dir).filter(isMain);
  } catch {
    continue;
  }
  if (!songs.length) continue;
  const features: StyleFeatures[] = [];
  for (const f of songs) {
    const base = f.replace(/\.[^.]+$/, "");
    const stem = (kind: string) => readdirSync(dir).find((x) => x.startsWith(`${base}.${kind}.`));
    try {
      const master = await load(path.join(dir, f));
      const v = stem("vocal");
      const b = stem("beat");
      const stems = v && b ? { vocal: await load(path.join(dir, v)), beat: await load(path.join(dir, b)) } : undefined;
      const feat = measureStyleFeatures(master, stems);
      features.push(feat);
      console.log(`  ${genre}/${f}: ${feat.lufs} LUFS, PLR ${feat.plr}, width ${feat.widthDb} dB${stems ? `, vocal-beat ${feat.vocalToBeatLu} LU` : ""}`);
    } catch (e) {
      console.warn(`  ${genre}/${f}: skipped (${e instanceof Error ? e.message : e})`);
    }
  }
  if (!features.length) continue;
  const profile = buildStyleProfile({ id: genre, genre, provenance, features });
  writeFileSync(path.join(outDir, `${genre}.json`), JSON.stringify(profile, null, 2) + "\n");
  console.log(`Wrote ${genre}.json from ${features.length} song(s)${features.length < 3 ? "  (fewer than 3: ranges will be narrow; add more songs)" : ""}`);
}
