/**
 * Console effects replace the matching Produce stages (AP_CONSOLE_REPLACES=0 restores
 * the old behaviour, where Produce ran its own chain and then the Console FX on top).
 *
 * Pure: no I/O. Decides, from a layer's Console Track FX (recording_tasks.track_fx as
 * built by buildTrackFx in collect-vocals.ts), which Produce stages to skip:
 *
 *  - Console EQ (low/mid/high/air non-neutral, HPF/LPF on, telephone) -> skip the Produce
 *    role EQ (its high-pass is kept) and the vibe EQ.
 *  - Console compressor on (compress > 0.02 and resolved ratio > 1.05) -> skip BOTH the
 *    lead dynamics chain and the role compressor.
 *  - Console reverb / plate / delay / slap (resolved wet > 0.01) -> Produce bus sends = 0.
 *  - Console saturation on -> skip the lead parallel crush (saturated copy).
 *  - Console pan / width / Haas set -> skip Produce role pan + width.
 *  - Console noiseReduce / gate / phraseCleanup set -> skip the restoration front end.
 *  - "Keep my sound" (track_fx.keepMySound or projects.metadata.keep_my_sound) -> skip
 *    restoration (a 30 Hz high-pass stays), pitch (unless Console Auto-Tune), role EQ,
 *    vibe EQ, dynamics, de-ess, width/pan, space/bus sends and section rides. Only the
 *    Console FX, level balance and the normal bus/beat/master run.
 */
import { resolveFx } from "../../audio/fx-resolve";

/** AP_CONSOLE_REPLACES=0 restores the old (Produce chain + Console FX on top) behaviour. */
export function consoleReplacesEnabled(): boolean {
  return process.env.AP_CONSOLE_REPLACES !== "0";
}

/** "Set" thresholds (resolved Console values). */
export const CONSOLE_EQ_MIN_DB = 0.25;
export const CONSOLE_WET_MIN = 0.01;
export const CONSOLE_PAN_MIN = 0.02;
export const CONSOLE_WIDTH_MIN = 0.02;
export const CONSOLE_HAAS_MIN_MS = 0.5;
export const CONSOLE_CLEANUP_MIN = 0.02;
export const CONSOLE_COMP_RATIO_MIN = 1.05;
/** High-pass kept on "Keep my sound" layers (rumble only). */
export const KEEP_MY_SOUND_HPF_HZ = 30;

export type ConsolePolicy = {
  keepMySound: boolean;
  /** Skip Produce role EQ (keep its high-pass unless keepMySound). */
  skipRoleEq: boolean;
  skipVibeEq: boolean;
  /** Skip both processLeadDynamics and applyRoleDynamics. */
  skipDynamics: boolean;
  /** Skip the lead parallel crush (saturated copy) only. */
  skipParallel: boolean;
  /** Set Produce plate/hall/delay bus sends to 0. */
  zeroSends: boolean;
  /** Skip Produce space entirely (keepMySound). */
  skipSpace: boolean;
  skipPanWidth: boolean;
  skipRestoration: boolean;
  skipPitch: boolean;
  skipDeess: boolean;
  /** Skip vibe section ride + arrangement section automation (keepMySound). */
  skipSectionRide: boolean;
  /** Human-readable list of skipped stages (diagnostics.console_policy). */
  skipped: string[];
};

function num(raw: Record<string, unknown>, k: string): number {
  const v = raw[k];
  if (typeof v === "boolean") return v ? 1 : 0;
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

/** True when track_fx carries keepMySound (true or a positive number). */
export function trackFxKeepMySound(trackFx: Record<string, unknown> | null | undefined): boolean {
  if (!trackFx || typeof trackFx !== "object") return false;
  const v = (trackFx as Record<string, unknown>).keepMySound;
  if (v === true) return true;
  const x = Number(v);
  return Number.isFinite(x) && x > 0;
}

function emptyPolicy(): ConsolePolicy {
  return {
    keepMySound: false,
    skipRoleEq: false,
    skipVibeEq: false,
    skipDynamics: false,
    skipParallel: false,
    zeroSends: false,
    skipSpace: false,
    skipPanWidth: false,
    skipRestoration: false,
    skipPitch: false,
    skipDeess: false,
    skipSectionRide: false,
    skipped: [],
  };
}

/**
 * Decide which Produce stages a layer's Console FX replace.
 * opts.enabled defaults to consoleReplacesEnabled(); when false nothing is skipped.
 * opts.keepMySound = project-level "Keep my sound" (projects.metadata.keep_my_sound).
 */
export function decideConsolePolicy(
  trackFx: Record<string, unknown> | null | undefined,
  opts?: { keepMySound?: boolean; enabled?: boolean }
): ConsolePolicy {
  const p = emptyPolicy();
  const enabled = opts?.enabled ?? consoleReplacesEnabled();
  if (!enabled) return p;
  const raw: Record<string, unknown> =
    trackFx && typeof trackFx === "object" ? (trackFx as Record<string, unknown>) : {};
  const r = resolveFx(raw);

  const eqSet =
    r.hpOn ||
    r.lpOn ||
    r.telephone ||
    Math.abs(r.lowDb) > CONSOLE_EQ_MIN_DB ||
    Math.abs(r.midDb) > CONSOLE_EQ_MIN_DB ||
    Math.abs(r.highDb) > CONSOLE_EQ_MIN_DB ||
    r.airDb > CONSOLE_EQ_MIN_DB;
  const compSet = r.compOn && r.compRatio > CONSOLE_COMP_RATIO_MIN;
  const spaceSet =
    r.revWet > CONSOLE_WET_MIN ||
    r.plateWet > CONSOLE_WET_MIN ||
    r.delayWet > CONSOLE_WET_MIN ||
    r.slapWet > CONSOLE_WET_MIN;
  const satSet = r.satOn;
  const panWidthSet =
    Math.abs(r.pan) > CONSOLE_PAN_MIN ||
    num(raw, "width") > CONSOLE_WIDTH_MIN ||
    r.haasMs > CONSOLE_HAAS_MIN_MS;
  const cleanupSet =
    num(raw, "noiseReduce") > CONSOLE_CLEANUP_MIN ||
    num(raw, "gate") > CONSOLE_CLEANUP_MIN ||
    num(raw, "phraseCleanup") > CONSOLE_CLEANUP_MIN;
  const autoTune = num(raw, "autoTuneEnabled") > 0;
  const keep = opts?.keepMySound === true || trackFxKeepMySound(raw);

  if (keep) {
    p.keepMySound = true;
    p.skipRestoration = true;
    p.skipPitch = !autoTune;
    p.skipRoleEq = true;
    p.skipVibeEq = true;
    p.skipDynamics = true;
    p.skipParallel = true;
    p.skipDeess = true;
    p.skipPanWidth = true;
    p.zeroSends = true;
    p.skipSpace = true;
    p.skipSectionRide = true;
    p.skipped = [
      "keep_my_sound",
      "restoration",
      ...(p.skipPitch ? ["pitch"] : []),
      "role_eq",
      "vibe_eq",
      "dynamics",
      "deess",
      "pan_width",
      "space",
      "section_ride",
    ];
    return p;
  }

  if (eqSet) {
    p.skipRoleEq = true;
    p.skipVibeEq = true;
    p.skipped.push("role_eq(hpf_kept)", "vibe_eq");
  }
  if (compSet) {
    p.skipDynamics = true;
    p.skipParallel = true;
    p.skipped.push("dynamics");
  }
  if (spaceSet) {
    p.zeroSends = true;
    p.skipped.push("bus_sends");
  }
  if (satSet && !p.skipParallel) {
    p.skipParallel = true;
    p.skipped.push("parallel_crush");
  }
  if (panWidthSet) {
    p.skipPanWidth = true;
    p.skipped.push("pan_width");
  }
  if (cleanupSet) {
    p.skipRestoration = true;
    p.skipped.push("restoration");
  }
  return p;
}
