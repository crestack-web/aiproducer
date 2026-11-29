/**
 * Loads style profiles (JSON, measurements only) and picks one for a project's genre.
 * Profiles live in lib/ap-engine/profiles/styles/{id}.json and are built offline with
 * scripts/build-style-profiles.mts from reference songs the owner has rights to.
 */
import { existsSync, readFileSync } from "fs";
import path from "path";
import type { StyleProfile } from "./style-profile";

const GENRE_TO_PROFILE: Record<string, string> = {
  afrobeats: "afrobeats",
  afrobeat: "afrobeats",
  "afro-fusion": "afrobeats",
  afropop: "afrobeats",
  amapiano: "afrobeats",
  highlife: "afrobeats",
  "r&b": "rnb",
  rnb: "rnb",
  soul: "rnb",
  "neo-soul": "rnb",
  trap: "trap",
  "hip-hop": "trap",
  hiphop: "trap",
  drill: "trap",
};

export function profileIdForGenre(genre: string | null | undefined): string | null {
  const g = (genre || "").toLowerCase().trim();
  return GENRE_TO_PROFILE[g] ?? null;
}

const cache = new Map<string, StyleProfile | null>();

export function loadStyleProfile(genre: string | null | undefined): StyleProfile | null {
  const id = profileIdForGenre(genre);
  if (!id) return null;
  if (cache.has(id)) return cache.get(id) ?? null;
  let profile: StyleProfile | null = null;
  try {
    const file = path.join(process.cwd(), "lib", "ap-engine", "profiles", "styles", `${id}.json`);
    if (existsSync(file)) profile = JSON.parse(readFileSync(file, "utf8")) as StyleProfile;
  } catch {
    profile = null;
  }
  cache.set(id, profile);
  return profile;
}

/**
 * Profile-driven refinement re-renders the mix. It stays OFF by default until blind listening
 * confirms it sounds better (AP_PROFILE_REFINE=1 to enable). Scoring/logging always runs when a
 * profile exists, so the data is there to judge it.
 */
export function profileRefineEnabled(): boolean {
  const v = (process.env.AP_PROFILE_REFINE || "").toLowerCase();
  return v === "1" || v === "true";
}
