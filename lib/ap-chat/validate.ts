/**
 * AP Chat action validation — the allowlist wall between anything the
 * model (or a rule) proposes and anything the app will actually do.
 * Unknown kinds/keys are dropped silently; every number is clamped;
 * track ids must exist in the session context.
 */
import type { DawAction } from "@/lib/ap-engine/console-commands";
import type { AutomationParamKey } from "@/lib/ap-engine/fx-automation";
import type { ProductionDirection } from "@/lib/ap-engine/direction/types";
import { validateDirection } from "@/lib/ap-engine/direction/validate";
import { SONG_PATH_CREDITS } from "@/lib/credits/catalog";
import {
  CONFIRM_REQUIRED_KINDS,
  type ApChatAction,
  type ApChatContext,
  type ApChatCostQuote,
  type BeatActionParams,
} from "./types";

export const MAX_CHAT_ACTIONS = 8;
/** Catalog: 10 credits = one beat, used only when quota info is missing. */
const BEAT_CREDITS_FALLBACK = 10;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, max);
  return s ? s : null;
}

function label(v: unknown, fallback: string): string {
  return str(v, 120) || fallback;
}

/** Value ranges per FX/automation param. Default (unlisted) is 0..1. */
const PARAM_RANGE: Record<string, [number, number]> = {
  eqLowDb: [-12, 12],
  eqMidDb: [-12, 12],
  eqHighDb: [-12, 12],
  gainDb: [-12, 12],
  pan: [-1, 1],
  highPassHz: [0, 400],
  lowPassHz: [0, 18000],
};

function clampParam(key: string, value: number): number {
  const [lo, hi] = PARAM_RANGE[key] || [0, 1];
  return clamp(value, lo, hi);
}

const FX_PATCH_KEYS = new Set([
  "reverb", "delay", "compress", "saturation", "eqLowDb", "eqMidDb", "eqHighDb",
  "width", "air", "deEss", "gate", "chorus", "doubler", "plateReverb",
  "slapDelay", "telephone", "limiter", "rotorMix", "springMix", "highPassHz",
  "lowPassHz", "phraseCleanup", "noiseReduce", "pan", "gainDb",
]);

const FX_DELTA_KEYS = new Set([
  "reverb", "delay", "compress", "saturation", "eqLowDb", "eqMidDb", "eqHighDb",
  "width", "air", "deEss", "gate", "chorus", "doubler", "plateReverb",
  "slapDelay", "telephone", "limiter", "rotorMix", "springMix",
]);

const AUTOMATION_PARAMS = new Set<string>([
  "gainDb", "pan", "reverb", "delay", "plateReverb", "highPassHz", "lowPassHz",
  "eqLowDb", "eqMidDb", "eqHighDb", "air", "width", "compress", "saturation",
  "chorus", "doubler", "slapDelay", "deEss", "limiter", "telephone",
]);

/** Automation gain may fade to silence (-24), wider than the ±12 gain clamp. */
function clampAutomationValue(param: string, value: number): number {
  if (param === "gainDb") return clamp(value, -24, 12);
  return clampParam(param, value);
}

const FX_PRESET_IDS = new Set([
  "clean_studio", "warm_rnb", "bright_pop", "rap_vocal", "afrobeats",
  "afro_soul", "gospel", "dreamy_ambient", "soft_harmonies", "wide_stack",
  "gospel_choir_space", "tight_double",
]);

const CHOIR_MODES = new Set(["double", "choir_light", "choir_full", "chorus_lift"]);

const NAMED_COLORS = new Set([
  "red", "crimson", "pink", "magenta", "purple", "violet", "indigo", "blue",
  "cyan", "teal", "green", "lime", "yellow", "gold", "brass", "orange",
  "amber", "gray", "grey", "silver", "white", "black",
]);

function validColor(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s) || /^#[0-9a-fA-F]{3}$/.test(s)) return s.toUpperCase();
  if (NAMED_COLORS.has(s.toLowerCase())) return s.toLowerCase();
  return null;
}

function validateDaw(raw: unknown, ctx: ApChatContext): DawAction | null {
  if (!isObj(raw) || typeof raw.type !== "string") return null;
  const trackIds = new Set(ctx.tracks.map((t) => t.id));
  const trackId = typeof raw.trackId === "string" ? raw.trackId : null;
  const needsTrack = () => (trackId !== null && trackIds.has(trackId) ? trackId : null);
  const lbl = label(raw.label, "Console action");

  switch (raw.type) {
    case "play":
      return { type: "play", label: lbl };
    case "pause":
      return { type: "pause", label: lbl };
    case "seek": {
      const ms = num(raw.ms);
      if (ms === null) return null;
      return { type: "seek", ms: clamp(Math.round(ms), 0, 3_600_000), label: lbl };
    }
    case "solo": {
      if (raw.trackId === null || raw.trackId === undefined)
        return { type: "solo", trackId: null, label: lbl };
      const id = needsTrack();
      return id ? { type: "solo", trackId: id, label: lbl } : null;
    }
    case "mute": {
      const id = needsTrack();
      if (!id || typeof raw.value !== "boolean") return null;
      return { type: "mute", trackId: id, value: raw.value, label: lbl };
    }
    case "pan": {
      const id = needsTrack();
      const v = num(raw.value);
      if (!id || v === null) return null;
      return { type: "pan", trackId: id, value: clamp(v, -1, 1), label: lbl };
    }
    case "gain": {
      const id = needsTrack();
      const v = num(raw.deltaDb);
      if (!id || v === null) return null;
      return { type: "gain", trackId: id, deltaDb: clamp(v, -12, 12), label: lbl };
    }
    case "fx": {
      const id = needsTrack();
      const key = typeof raw.key === "string" ? raw.key : "";
      const delta = num(raw.delta);
      if (!id || !FX_DELTA_KEYS.has(key) || delta === null) return null;
      const isEq = key.startsWith("eq");
      return {
        type: "fx",
        trackId: id,
        key: key as Extract<DawAction, { type: "fx" }>["key"],
        delta: isEq ? clamp(delta, -12, 12) : clamp(delta, -1, 1),
        label: lbl,
      };
    }
    case "fx_set": {
      const id = needsTrack();
      if (!id || !isObj(raw.patch)) return null;
      const patch: Record<string, number> = {};
      for (const [k, v] of Object.entries(raw.patch)) {
        if (!FX_PATCH_KEYS.has(k)) continue;
        const n = num(v);
        if (n === null) continue;
        patch[k] = clampParam(k, n);
      }
      if (!Object.keys(patch).length) return null;
      return { type: "fx_set", trackId: id, patch, label: lbl };
    }
    case "fx_preset": {
      const id = needsTrack();
      const presetId = typeof raw.presetId === "string" ? raw.presetId : "";
      if (!id || !FX_PRESET_IDS.has(presetId)) return null;
      return { type: "fx_preset", trackId: id, presetId, label: lbl };
    }
    case "automation_ramp": {
      const id = needsTrack();
      const param = typeof raw.param === "string" ? raw.param : "";
      const startMs = num(raw.startMs);
      const endMs = num(raw.endMs);
      const startValue = num(raw.startValue);
      const endValue = num(raw.endValue);
      if (!id || !AUTOMATION_PARAMS.has(param)) return null;
      if (startMs === null || endMs === null || startValue === null || endValue === null)
        return null;
      const start = clamp(Math.round(startMs), 0, 3_600_000);
      const end = clamp(Math.round(endMs), start, 3_600_000);
      return {
        type: "automation_ramp",
        trackId: id,
        param: param as AutomationParamKey,
        startMs: start,
        endMs: end,
        startValue: clampAutomationValue(param, startValue),
        endValue: clampAutomationValue(param, endValue),
        label: lbl,
      };
    }
    case "automation_clear": {
      const id = needsTrack();
      const param = typeof raw.param === "string" ? raw.param : "";
      if (!id || !AUTOMATION_PARAMS.has(param)) return null;
      return {
        type: "automation_clear",
        trackId: id,
        param: param as AutomationParamKey,
        label: lbl,
      };
    }
    case "select":
    case "arm":
    case "expand":
    case "open_fx": {
      const id = needsTrack();
      if (!id) return null;
      return { type: raw.type, trackId: id, label: lbl } as DawAction;
    }
    case "choir": {
      const id = needsTrack();
      const mode = typeof raw.mode === "string" ? raw.mode : "";
      if (!id || !CHOIR_MODES.has(mode)) return null;
      return {
        type: "choir",
        trackId: id,
        mode: mode as Extract<DawAction, { type: "choir" }>["mode"],
        label: lbl,
      };
    }
    case "rename": {
      const id = needsTrack();
      const title = str(raw.title, 80);
      if (!id || !title) return null;
      return { type: "rename", trackId: id, title, label: lbl };
    }
    case "color": {
      const color = validColor(raw.color);
      if (!color) return null;
      if (raw.trackId === "all") return { type: "color", trackId: "all", color, label: lbl };
      const id = needsTrack();
      if (!id) return null;
      return { type: "color", trackId: id, color, label: lbl };
    }
    default:
      return null;
  }
}

const DIRECTION_GROUPS: Record<string, string[]> = {
  vocal: ["leadPresence", "intimacy", "brightness", "warmth", "density", "aggression"],
  layers: ["doubles", "harmonies", "adlibs", "backgrounds"],
  space: ["dryness", "width", "ambience", "delay", "reverb"],
  arrangement: ["verseEnergy", "chorusEnergy", "bridgeEnergy", "introAtmosphere", "outroAtmosphere"],
  beatIntegration: ["vocalForwardness", "beatRespect", "masking", "ducking"],
  dynamics: ["vocalDynamics", "punch", "softness"],
  character: ["intimate", "polished", "raw", "atmospheric", "energetic"],
};
const DIRECTION_SECTIONS = new Set([
  "intro", "verse", "pre_chorus", "chorus", "bridge", "outro", "hook", "drop",
]);
const DIRECTION_ROLES = new Set(["lead", "double", "harmony", "adlib", "background", "choir"]);
const DIRECTION_VIBES = new Set([
  "intimate_warm", "punchy_forward", "ethereal_dreamy", "raw_soulful", "polished_pop",
]);

/** Rebuild a direction from allowlisted keys only, then hard-clamp it. */
export function sanitizeDirection(raw: unknown): ProductionDirection | null {
  if (!isObj(raw)) return null;
  const out: Record<string, unknown> = {};
  let meaningful = false;

  for (const [group, keys] of Object.entries(DIRECTION_GROUPS)) {
    if (!isObj(raw[group])) continue;
    const g: Record<string, number> = {};
    for (const k of keys) {
      const n = num((raw[group] as Record<string, unknown>)[k]);
      if (n !== null) g[k] = clamp(n, -1, 1);
    }
    if (Object.keys(g).length) {
      out[group] = g;
      meaningful = true;
    }
  }
  if (isObj(raw.sections)) {
    const sections: Record<string, Record<string, number>> = {};
    for (const [k, v] of Object.entries(raw.sections)) {
      const key = k.toLowerCase().replace(/[-\s]+/g, "_");
      if (!DIRECTION_SECTIONS.has(key) || !isObj(v)) continue;
      const s: Record<string, number> = {};
      for (const f of ["energy", "width", "space", "intimacy"]) {
        const n = num(v[f]);
        if (n !== null) s[f] = clamp(n, -1, 1);
      }
      if (Object.keys(s).length) sections[key] = s;
    }
    if (Object.keys(sections).length) {
      out.sections = sections;
      meaningful = true;
    }
  }
  if (isObj(raw.roles)) {
    const roles: Record<string, Record<string, number>> = {};
    for (const [k, v] of Object.entries(raw.roles)) {
      const key = k.toLowerCase();
      if (!DIRECTION_ROLES.has(key) || !isObj(v)) continue;
      const r: Record<string, number> = {};
      for (const f of ["presence", "width", "space"]) {
        const n = num(v[f]);
        if (n !== null) r[f] = clamp(n, -1, 1);
      }
      if (Object.keys(r).length) roles[key] = r;
    }
    if (Object.keys(roles).length) {
      out.roles = roles;
      meaningful = true;
    }
  }
  if (isObj(raw.references)) {
    const genre = str(raw.references.genre, 60);
    const mood = str(raw.references.mood, 60);
    if (genre || mood) {
      out.references = { ...(genre ? { genre } : {}), ...(mood ? { mood } : {}) };
      meaningful = true;
    }
  }
  if (typeof raw.vibe === "string" && DIRECTION_VIBES.has(raw.vibe)) {
    out.vibe = raw.vibe;
    meaningful = true;
  }
  if (isObj(raw.scope)) {
    const scope: { sections?: string[]; roles?: string[] } = {};
    if (Array.isArray(raw.scope.sections)) {
      const secs = raw.scope.sections
        .filter((s): s is string => typeof s === "string")
        .map((s) => s.toLowerCase().replace(/[-\s]+/g, "_"))
        .filter((s) => DIRECTION_SECTIONS.has(s))
        .slice(0, 6);
      if (secs.length) scope.sections = secs;
    }
    if (Array.isArray(raw.scope.roles)) {
      const roles = raw.scope.roles
        .filter((s): s is string => typeof s === "string")
        .map((s) => s.toLowerCase())
        .filter((s) => DIRECTION_ROLES.has(s))
        .slice(0, 6);
      if (roles.length) scope.roles = roles;
    }
    if (scope.sections || scope.roles) out.scope = scope;
  }
  const confidence = num(raw.confidence);
  if (confidence !== null) out.confidence = clamp(confidence, 0, 1);
  const sourcePrompt = str(raw.sourcePrompt, 500);
  if (sourcePrompt) out.sourcePrompt = sourcePrompt;
  const plainSummary = str(raw.plainSummary, 300);
  if (plainSummary) out.plainSummary = plainSummary;

  if (!meaningful) return null;
  return validateDirection(out as ProductionDirection);
}

const EDIT_SECTIONS = new Set(["intro", "verse", "pre_chorus", "chorus", "bridge", "outro", "full"]);

function sanitizeBeatParams(raw: unknown): BeatActionParams {
  const p: BeatActionParams = {};
  if (!isObj(raw)) return p;
  const genre = str(raw.genre, 60);
  if (genre) p.genre = genre;
  const mood = str(raw.mood, 60);
  if (mood) p.mood = mood;
  const tempo = num(raw.tempo);
  if (tempo !== null) p.tempo = clamp(Math.round(tempo), 40, 200);
  const key = str(raw.key, 24);
  if (key) p.key = key;
  const prompt = str(raw.prompt, 500);
  if (prompt) p.prompt = prompt;
  const groove = str(raw.groove, 60);
  if (groove) p.groove = groove;
  const instrumentation = str(raw.instrumentation, 120);
  if (instrumentation) p.instrumentation = instrumentation;
  const energy = str(raw.energy, 40);
  if (energy) p.energy = energy;
  const avoid = str(raw.avoid, 240);
  if (avoid) p.avoid = avoid;
  if (typeof raw.editSection === "string") {
    const section = raw.editSection.toLowerCase().replace(/[-\s]+/g, "_");
    if (EDIT_SECTIONS.has(section)) p.editSection = section;
  }
  return p;
}

function validateAction(raw: unknown, ctx: ApChatContext): ApChatAction | null {
  if (!isObj(raw) || typeof raw.kind !== "string") return null;
  switch (raw.kind) {
    case "daw": {
      const action = validateDaw(raw.action, ctx);
      if (!action) return null;
      return { kind: "daw", action, label: label(raw.label, action.label) };
    }
    case "direction": {
      const direction = sanitizeDirection(raw.direction);
      if (!direction) return null;
      return { kind: "direction", direction, label: label(raw.label, "Production direction") };
    }
    case "tweak": {
      const prompt = str(raw.prompt, 500);
      if (!prompt) return null;
      const scope = raw.scope === "track" ? "track" : "song";
      const taskId =
        typeof raw.taskId === "string" && ctx.tracks.some((t) => t.id === raw.taskId)
          ? raw.taskId
          : null;
      return { kind: "tweak", prompt, scope, taskId, label: label(raw.label, "Tweak the mix") };
    }
    case "tweak_undo":
      return { kind: "tweak_undo", label: label(raw.label, "Undo last tweak") };
    case "generate_beat":
      return {
        kind: "generate_beat",
        params: sanitizeBeatParams(raw.params),
        label: label(raw.label, "Generate beat"),
      };
    case "produce":
      return { kind: "produce", label: label(raw.label, "Produce the song") };
    case "unlock_download":
      return { kind: "unlock_download", label: label(raw.label, "Unlock download") };
    case "download": {
      if (raw.format !== "wav" && raw.format !== "mp3") return null;
      return {
        kind: "download",
        format: raw.format,
        label: label(raw.label, `Download ${raw.format.toUpperCase()}`),
      };
    }
    case "vocal_guidance": {
      const part = str(raw.part, 40);
      return {
        kind: "vocal_guidance",
        ...(part ? { part } : {}),
        label: label(raw.label, "Vocal guidance"),
      };
    }
    case "rename_project": {
      const title = str(raw.title, 80);
      if (!title) return null;
      return { kind: "rename_project", title, label: label(raw.label, `Rename to ${title}`) };
    }
    case "save_lyrics": {
      if (typeof raw.lyrics !== "string" || !raw.lyrics.trim()) return null;
      return {
        kind: "save_lyrics",
        lyrics: raw.lyrics.slice(0, 8000),
        label: label(raw.label, "Save lyrics"),
      };
    }
    default:
      return null;
  }
}

/**
 * Allowlist-only validation. Accepts an array, a single action object, or
 * an object with an `actions` array. Unknown kinds drop silently.
 */
export function validateChatActions(raw: unknown, ctx: ApChatContext): ApChatAction[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (isObj(raw) && Array.isArray(raw.actions)) list = raw.actions;
  else if (isObj(raw) && typeof raw.kind === "string") list = [raw];

  const out: ApChatAction[] = [];
  for (const item of list) {
    if (out.length >= MAX_CHAT_ACTIONS) break;
    const action = validateAction(item, ctx);
    if (action) out.push(action);
  }
  return out;
}

/** True when the plan spends credits / provider budget and must be confirmed. */
export function needsConfirmation(actions: ApChatAction[]): boolean {
  return actions.some((a) => CONFIRM_REQUIRED_KINDS.has(a.kind));
}

/** Honest cost quote from known quota/balance. Unknown cost is said out loud. */
export function quoteCost(actions: ApChatAction[], ctx: ApChatContext): ApChatCostQuote {
  let credits = 0;
  const parts: string[] = [];
  let unknownCost = false;

  for (const a of actions) {
    if (a.kind === "produce") {
      if (ctx.produce) {
        credits += ctx.produce.nextCost;
        if (ctx.produce.nextCost === 0) {
          const left = Math.max(0, ctx.produce.free - ctx.produce.used);
          parts.push(`Included — ${left} of ${ctx.produce.free} free produces left`);
        } else {
          parts.push(`Produce: ${ctx.produce.nextCost} credits`);
        }
      } else {
        unknownCost = true;
        parts.push("Produce cost confirmed before it runs");
      }
    } else if (a.kind === "generate_beat") {
      if (ctx.beatQuota && ctx.beatQuota.nextCost !== null) {
        credits += ctx.beatQuota.nextCost;
        parts.push(
          ctx.beatQuota.nextCost === 0
            ? `Included — ${ctx.beatQuota.freeRemaining ?? 0} free beats left`
            : `Beat: ${ctx.beatQuota.nextCost} credits`
        );
      } else if (ctx.beatQuota && (ctx.beatQuota.freeRemaining ?? 0) > 0) {
        parts.push(`Included — ${ctx.beatQuota.freeRemaining} free beats left`);
      } else if (ctx.beatQuota && ctx.beatQuota.freeRemaining === 0) {
        credits += BEAT_CREDITS_FALLBACK;
        parts.push(`Beat: ${BEAT_CREDITS_FALLBACK} credits`);
      } else {
        unknownCost = true;
        parts.push("Beat cost confirmed before it runs");
      }
    } else if (a.kind === "unlock_download") {
      if (ctx.downloadUnlocked) {
        parts.push("Download already unlocked");
      } else {
        credits += SONG_PATH_CREDITS;
        parts.push(`Unlock download: ${SONG_PATH_CREDITS} credits`);
      }
    }
  }

  if (!parts.length) parts.push("No credits needed");
  if (credits > 0 && ctx.creditsBalance !== null) {
    parts.push(`balance ${ctx.creditsBalance}`);
  }
  const affordable = ctx.creditsBalance === null || ctx.creditsBalance >= credits;
  if (!affordable) parts.push("not enough credits yet");
  void unknownCost;

  return { credits, note: parts.join(" · "), affordable };
}
