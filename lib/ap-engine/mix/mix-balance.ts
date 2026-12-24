/**
 * Pure mix-balance helpers for the fast Produce path (no I/O, unit tested in
 * scripts/test-produce-mix-master.mts).
 *
 *  - AP_MIX_BALANCE_V2=0 restores: vocal-over-beat target 1..3 LU, beat gain 0.55-0.95,
 *    lead push 1.32, lead level-match ratio 1.65.
 *  - AP_STACK_SPREAD=0 restores: per-role level-match ratios, old role faders, old pans
 *    and the narrow 0.08 stack width.
 */
import type { VocalRole } from "../roles";

export function mixBalanceV2Enabled(): boolean {
  return process.env.AP_MIX_BALANCE_V2 !== "0";
}

export function stackSpreadEnabled(): boolean {
  return process.env.AP_STACK_SPREAD !== "0";
}

/**
 * Beat gain from the measured vocal-vs-beat difference at the base gain.
 * diff0 = vocal LUFS - (beat active LUFS at `base`).
 * V2: desired vocal-over-beat +1.5..+3 LU, gain clamp 0.70-0.90. (Was 0..+1.5:
 * equal integrated LUFS is not equal audibility for a narrowband phone vocal
 * against a dense broadband beat — the lead read buried, and a loud vocal made
 * the balancer RAISE the beat toward it.)
 * Old: desired 1..3 LU, gain clamp 0.55-0.95.
 */
export function beatGainForBalance(
  diff0: number,
  base = 0.78,
  v2 = mixBalanceV2Enabled(),
  /** Optional V2 beat-gain floor override (AP_LEAD_ARRANGEMENT uses 0.55; default 0.70). */
  v2Floor?: number
): { gain: number; desiredLu: number } {
  const desiredLu = v2 ? Math.max(1.5, Math.min(3, diff0)) : Math.max(1, Math.min(3, diff0));
  const g = base * Math.pow(10, (diff0 - desiredLu) / 20);
  const floor =
    typeof v2Floor === "number" && Number.isFinite(v2Floor) ? Math.max(0.3, Math.min(0.7, v2Floor)) : 0.7;
  const gain = v2 ? Math.max(floor, Math.min(0.9, g)) : Math.max(0.55, Math.min(0.95, g));
  return { gain, desiredLu };
}

/**
 * AP_LEAD_ARRANGEMENT (default on; "0" restores the previous behaviour):
 *  - every lead placement (from any Console track) plays at full lead level — no per-layer
 *    sample-peak pre-cuts on leads (levelMatchToBeat peak cap / headroomForFader); the float
 *    vocal bus is protected by the soft clipper + mix-bus trim instead;
 *  - the section map is built from ALL lead placements on the song timeline (not only the
 *    first lead layer, which was un-positioned);
 *  - the balance stage may lower the beat to 0.55 (was 0.70) and then lift the vocal bus
 *    so vocal-over-beat lands inside 0..+1.5 LU.
 */
export function leadArrangementEnabled(): boolean {
  return process.env.AP_LEAD_ARRANGEMENT !== "0";
}

/** Beat-gain floor for the balance stage under AP_LEAD_ARRANGEMENT. */
export const LEAD_ARRANGEMENT_BEAT_FLOOR = 0.55;
/** Max vocal-bus lift (dB) the balance stage may add when the beat floor is reached. */
export const LEAD_ARRANGEMENT_MAX_VOCAL_LIFT_DB = 6;

/**
 * Residual vocal-bus lift (dB, >= 0) needed after the beat gain so that the
 * vocal-over-beat balance reaches `desiredLu`. diff0 is measured at `base`.
 */
export function vocalLiftForBalance(diff0: number, beatGain: number, desiredLu: number, base = 0.78): number {
  if (!(beatGain > 0) || !(base > 0)) return 0;
  const achieved = diff0 - 20 * Math.log10(beatGain / base);
  const lift = desiredLu - achieved;
  if (!Number.isFinite(lift) || lift <= 0.05) return 0;
  return Math.min(LEAD_ARRANGEMENT_MAX_VOCAL_LIFT_DB, lift);
}

/** Lead fader push on top of the 0 dB role gain. */
export function leadPushLinear(v2 = mixBalanceV2Enabled()): number {
  return v2 ? 1.1 : 1.32;
}

/** Lead level-match ratio vs beat RMS. */
export function leadTargetRatio(v2 = mixBalanceV2Enabled()): number {
  return v2 ? 1.3 : 1.65;
}

/**
 * Stack-spread role faders (dB vs lead). Only the roles listed here change; everything
 * else keeps DEFAULT_ROLE_GAIN_DB.
 */
export const STACK_SPREAD_GAIN_DB: Partial<Record<VocalRole, number>> = {
  double: -4,
  adlib: -5,
  harmony_high: -8,
  harmony_mid: -8,
  harmony_low: -8,
  background: -12,
};

export type StackPanGroup = "double" | "harmony" | "adlib";

export function stackPanGroup(role: VocalRole): StackPanGroup | null {
  if (role === "double") return "double";
  if (role === "adlib") return "adlib";
  if (role === "harmony_high" || role === "harmony_mid" || role === "harmony_low") return "harmony";
  return null;
}

/**
 * Alternating L/R pan for the nth layer (0-based) of a role group.
 * Doubles ±0.3 (a single double stays centred at 0), harmonies ±0.5, adlibs ±0.35.
 * First layer goes left, second right, … Returns null for roles that keep the default pan.
 */
export function alternatePan(role: VocalRole, indexInGroup: number, countInGroup: number): number | null {
  const g = stackPanGroup(role);
  if (!g) return null;
  if (g === "double" && countInGroup <= 1) return 0;
  const amt = g === "double" ? 0.3 : g === "harmony" ? 0.5 : 0.35;
  return indexInGroup % 2 === 0 ? -amt : amt;
}

/**
 * Pans for a list of layers (input order). Layers are grouped by pan group + section
 * (so each section's doubles alternate independently). null = keep the role default.
 */
export function assignStackPans(items: { role: VocalRole; section?: string | null }[]): (number | null)[] {
  const counts = new Map<string, number>();
  const keys: (string | null)[] = items.map((it) => {
    const g = stackPanGroup(it.role);
    if (!g) return null;
    const k = `${g}|${String(it.section ?? "").trim().toLowerCase()}`;
    counts.set(k, (counts.get(k) || 0) + 1);
    return k;
  });
  const seen = new Map<string, number>();
  return items.map((it, i) => {
    const k = keys[i];
    if (!k) return null;
    const idx = seen.get(k) || 0;
    seen.set(k, idx + 1);
    return alternatePan(it.role, idx, counts.get(k) || 1);
  });
}
