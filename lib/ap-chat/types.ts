/**
 * AP Chat — producer-session conversation contract.
 *
 * The chat brain (server) turns anything an artist would tell a real
 * producer into one of four honest outcomes:
 *  - execute: structured actions the app can do now
 *  - plan: multi-step / credit-spending / destructive work needing one
 *    explicit user confirmation (with cost) before anything runs
 *  - coach: only the artist can do it (re-sing, perform) — concrete steps
 *  - cant: not possible yet — closest alternative offered, never a dead end
 *
 * Spending actions are NEVER executed by the chat route itself. They are
 * returned as client actions and run through the existing endpoints
 * (produce / generate-beat / unlock-with-credits / download) after the
 * user taps confirm, so every existing quota/credit/entitlement check
 * still applies exactly as in the button flows.
 */
import type { DawAction } from "@/lib/ap-engine/console-commands";
import type { ProductionDirection } from "@/lib/ap-engine/direction/types";

export type ApChatOutcome = "execute" | "plan" | "coach" | "cant" | "clarify";

export type ApChatCategory =
  | "beat"
  | "songwriting"
  | "vocal_production"
  | "arrangement"
  | "mix"
  | "mastering"
  | "session"
  | "coaching"
  | "general";

export type BeatActionParams = {
  genre?: string;
  mood?: string;
  tempo?: number;
  key?: string;
  prompt?: string;
  groove?: string;
  instrumentation?: string;
  energy?: string;
  avoid?: string;
  /** Section rework target when editing part of the beat. */
  editSection?: string;
};

/**
 * Allowlisted actions. Anything outside this union is dropped by
 * validateChatActions — the model can never invent a capability.
 */
export type ApChatAction =
  /** Local Console DAW action, executed by the client executor. */
  | { kind: "daw"; action: DawAction; label: string }
  /** Production-direction bias for next Produce; persisted server-side. */
  | { kind: "direction"; direction: ProductionDirection; label: string }
  /** Offline mix/take tweak render via existing POST /tweak. */
  | {
      kind: "tweak";
      prompt: string;
      scope: "song" | "track";
      taskId?: string | null;
      label: string;
    }
  /** Undo last tweak version via existing /tweak revert. */
  | { kind: "tweak_undo"; label: string }
  /** Generate / rework a beat via existing POST /generate-beat. May cost credits. */
  | { kind: "generate_beat"; params: BeatActionParams; label: string }
  /** Produce / re-produce via existing POST /produce. May cost credits. */
  | { kind: "produce"; label: string }
  /** Unlock download with credits via existing endpoint. Costs credits. */
  | { kind: "unlock_download"; label: string }
  /** Download already-unlocked audio (existing gated GET). */
  | { kind: "download"; format: "wav" | "mp3"; label: string }
  /** Fetch per-part vocal guidance text (existing endpoint, cached). */
  | { kind: "vocal_guidance"; part?: string; label: string }
  /** Rename the project (server-side, owner only). */
  | { kind: "rename_project"; title: string; label: string }
  /** Save supplied/pasted lyrics into project metadata for the session. */
  | { kind: "save_lyrics"; lyrics: string; label: string };

export type ApChatActionKind = ApChatAction["kind"];

/** Actions that can spend credits / provider budget / destroy work. */
export const CONFIRM_REQUIRED_KINDS: ReadonlySet<ApChatActionKind> = new Set([
  "generate_beat",
  "produce",
  "unlock_download",
]);

export type ApChatCostQuote = {
  /** Credits this plan will spend if confirmed (0 = free/included). */
  credits: number;
  /** Human line, e.g. "5 credits · balance 120" or "Included — 3 of 5 free produces left". */
  note: string;
  /** False when balance/quota cannot cover it — confirm must be disabled. */
  affordable: boolean;
};

export type ApChatClarifyOption = { id: string; label: string; send: string };

export type ApChatPlan = {
  outcome: ApChatOutcome;
  category: ApChatCategory;
  /** AP's reply in producer voice. Never claims an action happened unless it did. */
  reply: string;
  actions: ApChatAction[];
  /** True when actions include spending/destructive work awaiting confirm. */
  needsConfirmation: boolean;
  cost?: ApChatCostQuote;
  clarifyOptions?: ApChatClarifyOption[];
  /** Contextual next-step chips after this turn. */
  suggestions: string[];
  /** How this was resolved — for honest UI/debugging, not shown as jargon. */
  source: "rules" | "model" | "fallback";
  /** Target remembered for follow-ups ("make it bigger" → this). */
  lastTarget?: string | null;
};

export type ApChatTrackRef = {
  id: string;
  label: string;
  kind: "beat" | "vocal";
  role?: string | null;
  hasAudio?: boolean;
  /** Recorded takes/clips on this track (server-counted). */
  takeCount?: number;
  selectedTakeCount?: number;
  /** Console clips laid out on this track (server-counted). */
  clipCount?: number;
  /** Timeline placement of recorded clips, ms (server rows). */
  clipStartMs?: number | null;
  clipEndMs?: number | null;
};

/** Factual produced-master state, resolved server-side from real rows. */
export type ApChatMasterRef = {
  exists: boolean;
  version: number | null;
  source: string | null;
  createdAt: string | null;
  durationMs: number | null;
};

/** What AP actually heard (audio model), cached per master version. */
export type ApChatListening = {
  status: "heard" | "cached" | "unavailable" | "disabled" | "no_audio";
  /** Structured observations from the audio model; null unless heard. */
  summary: string | null;
  model: string | null;
  /** What was listened to, e.g. "produced master v2, verse+chorus excerpts". */
  target: string | null;
  heardAt: string | null;
};

/** Project-wide recorded-take inventory (server rows, any selection/status). */
export type ApChatVocalInventory = {
  totalTakes: number;
  selectedTakes: number;
  totalClips: number;
  resolvedClips: number;
  clipReferencedTakes: number;
  tracksWithAudio: number;
  orphanTakes: number;
};

export type ApChatSectionRef = {
  id: string;
  label: string;
  type?: string | null;
  startMs: number;
  endMs: number;
};

export type ApChatStage =
  | "no_beat"
  | "beat_no_vocal"
  | "vocal_recorded"
  | "produced"
  | "unknown";

export type ApChatContext = {
  projectId: string;
  title: string;
  genre: string | null;
  mood: string | null;
  tempo: number | null;
  key: string | null;
  status: string | null;
  stage: ApChatStage;
  hasBeat: boolean;
  hasVocal: boolean;
  hasMaster: boolean;
  tracks: ApChatTrackRef[];
  sections: ApChatSectionRef[];
  selectedTrackId: string | null;
  selectedSectionLabel: string | null;
  creditsBalance: number | null;
  produce: { used: number; free: number; nextCost: number } | null;
  beatQuota: { freeRemaining: number | null; nextCost: number | null } | null;
  downloadUnlocked: boolean;
  directionSummary: string | null;
  lyricsPresent: boolean;
  /** Saved lyrics excerpt for fit judgement (never sent to client). */
  lyricsExcerpt: string | null;
  master: ApChatMasterRef;
  vocalInventory: ApChatVocalInventory;
  /** Measured analysis lines from produce/QC metadata (loudness, peak…). */
  analysis: string[];
  listening: ApChatListening | null;
};

export type ApChatTurn = {
  role: "user" | "ap";
  text: string;
  at: string;
  outcome?: ApChatOutcome;
  actionLabels?: string[];
};

export type ApChatRequest = {
  message: string;
  /** Client-known selection so "make THIS louder" is unambiguous. */
  selectedTrackId?: string | null;
  selectedSectionLabel?: string | null;
  playbackMs?: number | null;
  /** Tracks/sections as the Console sees them (server re-validates ids). */
  tracks?: ApChatTrackRef[];
  sections?: ApChatSectionRef[];
  /** Last target from prior turn, for follow-up resolution. */
  lastTarget?: string | null;
};
