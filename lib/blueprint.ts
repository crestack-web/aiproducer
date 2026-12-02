/**
 * Deterministic song blueprint for DEV_MODE / fallback.
 * Later: replace with LLM JSON (Zod-validated).
 */
import { planSongForm, type SongForm } from "./song-form";

export type SectionType =
  | "intro"
  | "verse"
  | "pre_chorus"
  | "chorus"
  | "bridge"
  | "outro";

export type TaskType = "lead" | "double" | "harmony" | "adlib" | "hum" | "background_vocal";

export interface BlueprintTask {
  type: TaskType;
  instruction: string;
  required: boolean;
  priority: number;
}

export interface BlueprintSection {
  /** Bar position on the beat grid (4/4), when known. */
  start_bar?: number;
  bars?: number;
  type: SectionType;
  label: string;
  role: string;
  start_ms: number;
  end_ms: number;
  order_index: number;
  energy: string;
  tasks: BlueprintTask[];
}

const LAYER: Record<TaskType, { instruction: string; required: boolean; priority: number }> = {
  lead: {
    instruction: "Sing the main melody here. Keep it clear and natural.",
    required: true,
    priority: 10,
  },
  double: {
    instruction: "Sing the same line again with slightly less intensity.",
    required: false,
    priority: 7,
  },
  harmony: {
    instruction: "Sing softly underneath your main vocal.",
    required: false,
    priority: 6,
  },
  adlib: {
    instruction: "Add a few short vocal responses in the empty spaces.",
    required: false,
    priority: 4,
  },
  hum: {
    instruction: "Give me a soft hum to set the mood.",
    required: false,
    priority: 3,
  },
  background_vocal: {
    instruction: "Layer a quiet background vocal under this section.",
    required: false,
    priority: 5,
  },
};

function tasks(...types: TaskType[]): BlueprintTask[] {
  return types.map((t) => ({ type: t, ...LAYER[t] }));
}

const TASKS_FOR: Record<SectionType, TaskType[]> = {
  intro: ["hum"],
  verse: ["lead"],
  pre_chorus: ["lead"],
  chorus: ["lead", "double", "adlib"],
  bridge: ["lead", "harmony"],
  outro: ["hum"],
};

/**
 * Song blueprint on the beat's real bar grid (see lib/song-form.ts): genre-typical
 * section lengths in bars, fitted to the beat's length and, when barEnergy is
 * given, to where the beat's intro, hooks and outro actually are.
 */
export function generateDevBlueprint(input: {
  genre?: string | null;
  mood?: string | null;
  bpm?: number | null;
  durationMs?: number | null;
  barEnergy?: number[] | null;
}): BlueprintSection[] {
  return generateSongBlueprint(input).sections;
}

export function generateSongBlueprint(input: {
  genre?: string | null;
  mood?: string | null;
  bpm?: number | null;
  durationMs?: number | null;
  barEnergy?: number[] | null;
}): { sections: BlueprintSection[]; form: SongForm } {
  const genre = (input.genre || "R&B").toLowerCase();
  const duration = input.durationMs && input.durationMs > 5000 ? input.durationMs : 180_000;
  const form = planSongForm({ genre, bpm: input.bpm, durationMs: duration, barEnergy: input.barEnergy });
  const family = form.family;
  const sections = form.sections.map((s, i) => {
    let types = TASKS_FOR[s.type];
    if (s.type === "intro" && family === "hiphop") types = ["adlib"];
    if (s.type === "chorus" && family === "rnb_pop") types = ["lead", "double", "harmony", "adlib"];
    if (s.type === "chorus" && form.sections.length === 1) types = ["lead", "double", "adlib"];
    return {
      type: s.type,
      label: s.label,
      role: s.role,
      start_ms: s.start_ms,
      end_ms: s.end_ms,
      order_index: i,
      energy: s.energy,
      start_bar: s.start_bar,
      bars: s.bars,
      tasks: tasks(...types),
    };
  });
  return { sections, form };
}

export interface AnalysisSnapshot {
  duration_ms: number;
  bpm: number | null;
  key: string | null;
  source: "dev_mock" | "audio_analysis" | "mistral_producer";
}
