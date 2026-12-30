/**
 * AP Chat context — pure builders so the router, the model prompt and the
 * suggestion chips all read the same honest picture of the session.
 * Unknown stays unknown: nothing here invents a genre, a balance or a stage.
 */
import type {
  ApChatContext,
  ApChatOutcome,
  ApChatSectionRef,
  ApChatStage,
  ApChatTrackRef,
} from "./types";

/** Loose rows-ish input from the API route (project row + client selection). */
export type BuildChatContextInput = {
  projectId: string;
  title?: string | null;
  genre?: string | null;
  mood?: string | null;
  tempo?: number | null;
  key?: string | null;
  status?: string | null;
  hasBeat?: boolean | null;
  hasVocal?: boolean | null;
  hasMaster?: boolean | null;
  tracks?: ApChatTrackRef[] | null;
  sections?: ApChatSectionRef[] | null;
  selectedTrackId?: string | null;
  selectedSectionLabel?: string | null;
  creditsBalance?: number | null;
  produce?: { used: number; free: number; nextCost: number } | null;
  beatQuota?: { freeRemaining: number | null; nextCost: number | null } | null;
  downloadUnlocked?: boolean | null;
  directionSummary?: string | null;
  lyricsPresent?: boolean | null;
  /** Raw lyrics text, if the route has it — only presence is kept. */
  lyrics?: string | null;
};

function cleanString(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, max);
  return s ? s : null;
}

function cleanNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function cleanTracks(raw: ApChatTrackRef[] | null | undefined): ApChatTrackRef[] {
  if (!Array.isArray(raw)) return [];
  const out: ApChatTrackRef[] = [];
  for (const t of raw.slice(0, 32)) {
    if (!t || typeof t.id !== "string" || !t.id.trim()) continue;
    if (t.kind !== "beat" && t.kind !== "vocal") continue;
    out.push({
      id: t.id.trim().slice(0, 120),
      label: cleanString(t.label, 80) || (t.kind === "beat" ? "Beat" : "Vocal"),
      kind: t.kind,
      role: cleanString(t.role, 40),
      hasAudio: typeof t.hasAudio === "boolean" ? t.hasAudio : undefined,
    });
  }
  return out;
}

function cleanSections(raw: ApChatSectionRef[] | null | undefined): ApChatSectionRef[] {
  if (!Array.isArray(raw)) return [];
  const out: ApChatSectionRef[] = [];
  for (const s of raw.slice(0, 32)) {
    if (!s || typeof s.id !== "string" || !s.id.trim()) continue;
    const startMs = cleanNumber(s.startMs);
    const endMs = cleanNumber(s.endMs);
    if (startMs === null || endMs === null) continue;
    out.push({
      id: s.id.trim().slice(0, 120),
      label: cleanString(s.label, 60) || "Section",
      type: cleanString(s.type, 40),
      startMs: Math.max(0, Math.round(startMs)),
      endMs: Math.max(Math.round(startMs), Math.round(endMs)),
    });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Stage from what we actually know. Explicit false beats inference;
 * when nothing is known the stage is "unknown", never a guess.
 */
export function deriveStage(input: {
  hasBeat?: boolean | null;
  hasVocal?: boolean | null;
  hasMaster?: boolean | null;
}): ApChatStage {
  if (input.hasMaster === true) return "produced";
  if (input.hasVocal === true) return "vocal_recorded";
  if (input.hasBeat === true) return "beat_no_vocal";
  if (input.hasBeat === false) return "no_beat";
  return "unknown";
}

const PRODUCED_STATUSES = new Set(["produced", "mastered", "complete", "completed", "done"]);

export function buildChatContext(input: BuildChatContextInput): ApChatContext {
  const tracks = cleanTracks(input.tracks);
  const sections = cleanSections(input.sections);
  const status = cleanString(input.status, 40);

  const hasBeat =
    typeof input.hasBeat === "boolean"
      ? input.hasBeat
      : tracks.some((t) => t.kind === "beat" && t.hasAudio !== false);
  const hasVocal =
    typeof input.hasVocal === "boolean"
      ? input.hasVocal
      : tracks.some((t) => t.kind === "vocal" && t.hasAudio === true);
  const hasMaster =
    typeof input.hasMaster === "boolean"
      ? input.hasMaster
      : status !== null && PRODUCED_STATUSES.has(status.toLowerCase());

  const tempoRaw = cleanNumber(input.tempo);
  const tempo =
    tempoRaw === null ? null : Math.max(40, Math.min(200, Math.round(tempoRaw)));

  const selectedTrackId =
    typeof input.selectedTrackId === "string" &&
    tracks.some((t) => t.id === input.selectedTrackId)
      ? input.selectedTrackId
      : null;

  return {
    projectId: String(input.projectId || "").slice(0, 120),
    title: cleanString(input.title, 120) || "Untitled",
    genre: cleanString(input.genre, 60),
    mood: cleanString(input.mood, 60),
    tempo,
    key: cleanString(input.key, 24),
    status,
    stage: deriveStage({ hasBeat, hasVocal, hasMaster }),
    hasBeat,
    hasVocal,
    hasMaster,
    tracks,
    sections,
    selectedTrackId,
    selectedSectionLabel: cleanString(input.selectedSectionLabel, 60),
    creditsBalance: cleanNumber(input.creditsBalance),
    produce:
      input.produce &&
      cleanNumber(input.produce.used) !== null &&
      cleanNumber(input.produce.free) !== null &&
      cleanNumber(input.produce.nextCost) !== null
        ? {
            used: Math.max(0, Math.round(input.produce.used)),
            free: Math.max(0, Math.round(input.produce.free)),
            nextCost: Math.max(0, Math.round(input.produce.nextCost)),
          }
        : null,
    beatQuota: input.beatQuota
      ? {
          freeRemaining:
            cleanNumber(input.beatQuota.freeRemaining) === null
              ? null
              : Math.max(0, Math.round(input.beatQuota.freeRemaining as number)),
          nextCost:
            cleanNumber(input.beatQuota.nextCost) === null
              ? null
              : Math.max(0, Math.round(input.beatQuota.nextCost as number)),
        }
      : null,
    downloadUnlocked: input.downloadUnlocked === true,
    directionSummary: cleanString(input.directionSummary, 300),
    lyricsPresent:
      input.lyricsPresent === true ||
      (typeof input.lyrics === "string" && input.lyrics.trim().length > 0),
  };
}

/** Stage-aware next-step chips. Phrased as things the artist would say. */
export function suggestionsForContext(
  ctx: ApChatContext,
  lastOutcome?: ApChatOutcome | null
): string[] {
  let chips: string[];
  switch (ctx.stage) {
    case "no_beat":
      chips = ["Create an afrobeat beat", "Make an amapiano beat", "Write me a hook"];
      break;
    case "beat_no_vocal":
      chips = ["Guide my recording", "Write me a verse", "What should I record first?"];
      break;
    case "vocal_recorded":
      chips = ["Produce it", "Make the chorus bigger", "Guide me on harmonies"];
      break;
    case "produced":
      chips = ctx.downloadUnlocked
        ? ["Make my vocal louder", "Export WAV", "Write an outro", "What's missing?"]
        : ["Make my vocal louder", "Unlock download", "Write an outro", "What's missing?"];
      break;
    default:
      chips = ["Make a beat", "Guide my recording", "What's missing?"];
      break;
  }
  if (lastOutcome === "cant") {
    // After a "can't", point at the closest doable thing for this stage.
    return chips.slice(0, 3);
  }
  return chips;
}

/** Compact, honest context block for the model prompt. Unknown = "unknown". */
export function summarizeContextForPrompt(ctx: ApChatContext): string {
  const or = (v: string | number | null) => (v === null || v === "" ? "unknown" : String(v));
  const trackLine = ctx.tracks.length
    ? ctx.tracks
        .map(
          (t) =>
            `${t.label} (${t.kind}${t.role ? `, ${t.role}` : ""}${
              t.hasAudio === false ? ", no audio yet" : ""
            }, id=${t.id})`
        )
        .join("; ")
    : "none known";
  const sectionLine = ctx.sections.length
    ? ctx.sections.map((s) => s.label).join(", ")
    : "none known";
  const produceLine = ctx.produce
    ? `${ctx.produce.used} of ${ctx.produce.free} included produces used, next costs ${ctx.produce.nextCost} credits`
    : "unknown";
  const beatLine = ctx.beatQuota
    ? `free beats remaining: ${or(ctx.beatQuota.freeRemaining)}, next beat cost: ${
        ctx.beatQuota.nextCost === null ? "unknown" : `${ctx.beatQuota.nextCost} credits`
      }`
    : "unknown";

  return [
    `Project: "${ctx.title}" (stage: ${ctx.stage})`,
    `Genre: ${or(ctx.genre)} · Mood: ${or(ctx.mood)} · Tempo: ${
      ctx.tempo === null ? "unknown" : `${ctx.tempo} BPM`
    } · Key: ${or(ctx.key)} · Status: ${or(ctx.status)}`,
    `Has beat: ${ctx.hasBeat ? "yes" : "no"} · Has vocal: ${ctx.hasVocal ? "yes" : "no"} · Has produced master: ${
      ctx.hasMaster ? "yes" : "no"
    } · Download unlocked: ${ctx.downloadUnlocked ? "yes" : "no"} · Lyrics saved: ${
      ctx.lyricsPresent ? "yes" : "no"
    }`,
    `Tracks: ${trackLine}`,
    `Sections: ${sectionLine}`,
    `Selected track: ${or(ctx.selectedTrackId)} · Selected section: ${or(ctx.selectedSectionLabel)}`,
    `Credits balance: ${ctx.creditsBalance === null ? "unknown" : ctx.creditsBalance} · Produce quota: ${produceLine} · Beat quota: ${beatLine}`,
    `Current production direction: ${or(ctx.directionSummary)}`,
    "Anything marked unknown is genuinely unknown — do not invent it.",
  ].join("\n");
}

export type PastedLyricsDetection = {
  isLyrics: boolean;
  lineCount: number;
  reason: string;
};

const COMMAND_START =
  /^(make|add|remove|mute|solo|pan|turn|bring|give|create|generate|produce|export|download|rename|write|fix|change|put|set|play|pause|go|jump|undo|delete|increase|decrease|less|more)\b/i;
const SECTION_HEADER = /^\[?\s*(intro|verse|pre[- ]?chorus|chorus|hook|bridge|outro|refrain)\b.*\]?\s*:?\s*$/i;

/**
 * Heuristic: is this message pasted lyrics rather than an instruction?
 * Multi-line, song-line lengths, and command verbs must not dominate.
 */
export function detectPastedLyrics(text: string): PastedLyricsDetection {
  const raw = (text || "").trim();
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const lineCount = lines.length;
  const no = (reason: string): PastedLyricsDetection => ({ isLyrics: false, lineCount, reason });

  if (lineCount < 3) return no("too few lines");
  const headers = lines.filter((l) => SECTION_HEADER.test(l)).length;
  const body = lines.filter((l) => !SECTION_HEADER.test(l));
  if (body.length < 3) return no("mostly section headers");
  if (lineCount === 3 && headers === 0) return no("three lines, no section header");

  const avgChars = body.reduce((a, l) => a + l.length, 0) / body.length;
  const avgWords =
    body.reduce((a, l) => a + l.split(/\s+/).length, 0) / body.length;
  if (avgChars > 90 || avgWords > 14) return no("lines too long for lyrics");
  if (avgWords < 2) return no("lines too short");

  const commandLines = body.filter((l) => COMMAND_START.test(l)).length;
  if (commandLines / body.length >= 0.34) return no("command verbs dominate");
  const questionLines = body.filter((l) => l.endsWith("?")).length;
  if (questionLines / body.length >= 0.34) return no("mostly questions");
  if (raw.length > 8000) return no("too long to be pasted lyrics");

  return {
    isLyrics: true,
    lineCount,
    reason: headers > 0 ? "multi-line with section headers" : "multi-line song-length lines",
  };
}
