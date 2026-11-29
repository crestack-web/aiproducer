import type { VocalRole } from "../roles";
import type { CorrectionProfile } from "./types";

/**
 * Shared Auto-Tune panel -> polishVocalLayer options mapping.
 * Used by Produce (fast-produce) and by Console playback, so what you hear
 * while mixing is the same correction Produce applies.
 */
export type AutoTunePolishOptions = {
  correctionStrengthBias: number;
  forcePreserveVibrato: boolean;
  forceProfile?: CorrectionProfile;
  keyRoot: number | null;
  scale: "major" | "minor" | "chromatic" | null;
};

export function isAutoTuneOn(fx: Record<string, unknown> | null | undefined): boolean {
  return Number((fx || {}).autoTuneEnabled) > 0;
}

/** Roles Produce polishes automatically even when the Auto-Tune panel is off. */
export function roleGetsAutoPolish(role: VocalRole): boolean {
  return role === "lead" || role === "double" || role === "adlib" || role === "intro" || role === "outro";
}

export function autoTunePolishOptions(
  fx: Record<string, unknown> | null | undefined,
  role: VocalRole
): AutoTunePolishOptions {
  const f = fx || {};
  const atOn = isAutoTuneOn(f);
  const atAmt = Number(f.autoTuneAmount);
  const atMode = Number(f.autoTuneMode) || 0;
  let bias = role === "lead" ? 0.72 : role === "adlib" ? 0.45 : 0.32;
  if (atOn && Number.isFinite(atAmt) && atAmt > 0) bias = Math.max(0.05, Math.min(0.95, atAmt));
  const forceProfile: CorrectionProfile | undefined =
    atOn && atMode >= 2 ? "tight" : atOn && atMode === 1 ? "polished" : atOn ? "natural" : undefined;
  const scaleN = Number(f.autoTuneScale);
  return {
    correctionStrengthBias: bias,
    forcePreserveVibrato: !atOn || atMode < 2,
    forceProfile,
    // Key: -1 = detect, 0–11 = C…B. Scale: 0 major, 1 minor, 2 chromatic.
    keyRoot: atOn ? Number(f.autoTuneKey ?? -1) : null,
    scale:
      atOn && Number.isFinite(scaleN)
        ? (["major", "minor", "chromatic"] as const)[Math.max(0, Math.min(2, Math.round(scaleN)))]
        : null,
  };
}

/** Stable cache key for a take + Auto-Tune settings (playback cache). */
export function autoTuneSignature(fx: Record<string, unknown> | null | undefined, role: VocalRole): string {
  const o = autoTunePolishOptions(fx, role);
  return [role, o.correctionStrengthBias.toFixed(3), o.forceProfile || "-", o.forcePreserveVibrato ? 1 : 0, o.keyRoot ?? "d", o.scale || "d"].join("|");
}
