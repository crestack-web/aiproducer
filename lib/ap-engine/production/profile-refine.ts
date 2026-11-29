/**
 * Turn profile deviations into small, bounded setting changes (one round).
 * At most 3 settings per round, each at most 1.5 dB, so no round can swing the mix far.
 */
import type { ProductionDecision } from "../types";
import type { ProfileScore } from "../profiles/style-profile";

const STEP = 1.5;
const clampStep = (x: number) => Math.max(-STEP, Math.min(STEP, x));

export function refineFromProfile(
  decision: Pick<ProductionDecision, "mix" | "master">,
  score: ProfileScore
): { mix: ProductionDecision["mix"]; master: ProductionDecision["master"]; applied: string[] } {
  const mix = JSON.parse(JSON.stringify(decision.mix)) as ProductionDecision["mix"];
  const master = JSON.parse(JSON.stringify(decision.master)) as ProductionDecision["master"];
  const applied: string[] = [];
  // Largest problems first
  const devs = [...score.deviations].sort((a, b) => Math.abs(b.offBy) - Math.abs(a.offBy));
  for (const d of devs) {
    if (applied.length >= 3) break;
    const fix = -clampStep(d.offBy); // move back toward the range
    switch (d.key) {
      case "vocalToBeatLu":
        mix.vocalGainDb += fix;
        applied.push(`vocal_gain ${fix > 0 ? "+" : ""}${fix.toFixed(1)}dB`);
        break;
      case "lufs":
        master.targetLufs = Math.max(-14, Math.min(-8.5, master.targetLufs + fix));
        master.makeupDb = Math.max(0, master.makeupDb + fix * 0.5);
        applied.push(`loudness ${fix > 0 ? "+" : ""}${fix.toFixed(1)}`);
        break;
      case "plr":
        // Too squashed (PLR below range) -> push less; too dynamic -> push a little more
        master.makeupDb = Math.max(0, master.makeupDb - fix * 0.5);
        applied.push(`limiter_drive ${(-fix * 0.5).toFixed(1)}dB`);
        break;
      case "tonal.lowmid": {
        // Muddy: cut 300 Hz in the beat (never boost the beat here)
        if (fix < 0) {
          const bands = mix.beatMaskBands ? [...mix.beatMaskBands] : [];
          bands.push({ freq: 300, gainDb: Math.abs(fix), q: 0.9 });
          mix.beatMaskBands = bands;
          applied.push(`beat_cut_300Hz ${Math.abs(fix).toFixed(1)}dB`);
        }
        break;
      }
      case "tonal.presence":
        master.eq = [...(master.eq || []), { type: "peak", freq: 3500, gainDb: fix, q: 0.8 }];
        applied.push(`master_presence ${fix > 0 ? "+" : ""}${fix.toFixed(1)}dB`);
        break;
      case "tonal.air":
        master.eq = [...(master.eq || []), { type: "highshelf", freq: 9000, gainDb: fix, q: 0.7 }];
        applied.push(`master_air ${fix > 0 ? "+" : ""}${fix.toFixed(1)}dB`);
        break;
      case "tonal.low":
      case "tonal.sub":
        master.eq = [...(master.eq || []), { type: "lowshelf", freq: d.key === "tonal.sub" ? 60 : 120, gainDb: fix, q: 0.7 }];
        applied.push(`master_${d.key.slice(6)} ${fix > 0 ? "+" : ""}${fix.toFixed(1)}dB`);
        break;
      default:
        // width, mid, brightness, sibilance: logged only for now (no safe single control yet)
        break;
    }
  }
  return { mix, master, applied };
}
