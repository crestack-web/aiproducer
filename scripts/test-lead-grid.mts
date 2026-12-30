/**
 * Lead-to-grid timing (Move 2) — synthetic PCM, no network.
 * Run: npm run test:lead-grid   (tsx scripts/test-lead-grid.mts)
 *
 * Fixtures: 100 BPM beat (kick on quarters, hat on offbeat eighths, grid
 * phase 240 ms — measured, never assumed) + voiced-tone lead phrases
 * starting on eighth-note grid points with a known offset.
 *
 * Checks:
 *  (1) consistent 60 ms late  -> corrected toward a laid-back residual
 *  (2) on-grid                -> exact no-op
 *  (3) consistent +28 ms      -> laid-back feel preserved, exact no-op
 *  (4) pad beat / random offsets -> low confidence, exact no-op
 *  (5) one outlier phrase     -> capped phrase nudge, others untouched
 *  (6) 16th-note syncopation  -> never quantized, no-op
 *  (7) no BPM prior / BPM prior 1% off -> grid still measured from audio
 *  (8) doubles alignment unchanged: polishTiming still glues a double to
 *      the (now corrected) lead reference
 *  (9) CPU bound on a 3-minute song
 */
import {
  alignLeadToGrid,
  estimateBeatGrid,
} from "../lib/ap-engine/timing/lead-grid";
import { polishTiming } from "../lib/ap-engine/pitch/timing";
import type { PcmStereo } from "../lib/ap-engine/types";

const SR = 44100;
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

let seed = 987654321;
function rand(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff - 0.5;
}

function makePcm(sec: number): PcmStereo {
  const n = Math.floor(sec * SR);
  const pcm: PcmStereo = {
    left: new Float32Array(n),
    right: new Float32Array(n),
    sampleRate: SR,
  };
  for (let i = 0; i < n; i++) {
    const v = rand() * 0.002; // room floor
    pcm.left[i] = v;
    pcm.right[i] = v;
  }
  return pcm;
}

const BPM = 100;
const EIGHTH_MS = 30000 / BPM; // 300
const PHASE_MS = 240;

function makeBeat(sec: number): PcmStereo {
  const pcm = makePcm(sec);
  const add = (tMs: number, fn: (t: number) => number, durMs: number) => {
    const start = Math.floor((tMs / 1000) * SR);
    const len = Math.floor((durMs / 1000) * SR);
    for (let i = 0; i < len && start + i < pcm.left.length; i++) {
      const v = fn(i / SR);
      pcm.left[start + i] += v;
      pcm.right[start + i] += v;
    }
  };
  for (let t = PHASE_MS; t < sec * 1000 - 400; t += EIGHTH_MS) {
    const isQuarter = Math.round((t - PHASE_MS) / EIGHTH_MS) % 2 === 0;
    if (isQuarter) {
      // Kick: pitch-drop sine + click.
      add(t, (x) => Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-x * 60)) * x) * 0.85 * Math.exp(-x * 22), 220);
      add(t, (x) => rand() * 0.5 * Math.exp(-x * 220), 30);
    } else {
      // Offbeat hat.
      add(t, (x) => rand() * 0.32 * Math.exp(-x * 160), 60);
    }
  }
  return pcm;
}

function makePadBeat(sec: number): PcmStereo {
  const pcm = makePcm(sec);
  for (let i = 0; i < pcm.left.length; i++) {
    const t = i / SR;
    const v = 0.22 * Math.sin(2 * Math.PI * 220 * t) + 0.14 * Math.sin(2 * Math.PI * 330 * t);
    pcm.left[i] += v;
    pcm.right[i] += v;
  }
  return pcm;
}

/** Lead phrases on grid points (song ms) + per-phrase offset; layer-local PCM. */
function makeLead(
  sec: number,
  offsetsMs: number[],
  opts: { startMs?: number; firstGridMs?: number; spacingMs?: number; durMs?: number } = {}
): PcmStereo {
  const pcm = makePcm(sec);
  const startMs = opts.startMs ?? 0;
  const first = opts.firstGridMs ?? PHASE_MS + 6 * EIGHTH_MS; // 2040
  const spacing = opts.spacingMs ?? 2400;
  offsetsMs.forEach((off, k) => {
    const songMs = first + k * spacing + off;
    const localMs = songMs - startMs;
    const start = Math.floor((localMs / 1000) * SR);
    const durSec = (opts.durMs ?? 780) / 1000;
    const dur = Math.floor(durSec * SR);
    const f0 = 196 * Math.pow(2, (k % 4) / 12);
    for (let i = 0; i < dur && start + i < pcm.left.length; i++) {
      if (start + i < 0) continue;
      const t = i / SR;
      const env =
        Math.min(1, t / 0.008) * Math.min(1, Math.max(0, (durSec - t) / 0.09));
      const v =
        env *
        0.5 *
        (Math.sin(2 * Math.PI * f0 * t) +
          0.45 * Math.sin(2 * Math.PI * f0 * 2 * t) +
          0.2 * Math.sin(2 * Math.PI * f0 * 3 * t));
      pcm.left[start + i] += v;
      pcm.right[start + i] += v;
    }
  });
  return pcm;
}

function identical(a: PcmStereo, b: PcmStereo): boolean {
  if (a.left.length !== b.left.length) return false;
  for (let i = 0; i < a.left.length; i++) {
    if (a.left[i] !== b.left[i] || a.right[i] !== b.right[i]) return false;
  }
  return true;
}

/** First time |x| crosses 0.08, ms — crude onset for verifying PCM moved. */
function firstOnsetMs(pcm: PcmStereo): number {
  for (let i = 0; i < pcm.left.length; i++) {
    if (Math.abs(pcm.left[i] || 0) > 0.08) return (i / SR) * 1000;
  }
  return -1;
}

const beat = makeBeat(24);
const grid = estimateBeatGrid(beat, BPM);
check(
  "grid measured from transients",
  grid.confidence >= 0.55 && Math.abs(grid.phaseMs - PHASE_MS) <= 10 && Math.abs(grid.bpm - BPM) < 1,
  `bpm=${grid.bpm.toFixed(2)} phase=${grid.phaseMs} conf=${grid.confidence.toFixed(2)}`
);

// (1) Consistent 60 ms late -> corrected toward laid-back residual.
{
  const lead = makeLead(22, Array(8).fill(60));
  const { pcm, report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: "afrobeats" });
  const movedMs = firstOnsetMs(lead) - firstOnsetMs(pcm);
  check(
    "late 60ms corrected",
    report.applied &&
      report.globalShiftMs <= -35 &&
      report.globalShiftMs >= -75 &&
      report.residualMedianMs !== null &&
      report.residualMedianMs >= 0 &&
      report.residualMedianMs <= 24 &&
      movedMs >= 35 &&
      pcm.left.length === lead.left.length,
    `shift=${report.globalShiftMs} residual=${report.residualMedianMs} pcmMoved=${movedMs.toFixed(0)}ms conf=${report.confidence}`
  );
}

// (1b) Same, but layer placed at startMs=10000 (song-timeline math).
{
  const lead = makeLead(14, Array(5).fill(60), { startMs: 10000, firstGridMs: 12240 });
  const { report } = alignLeadToGrid({ lead, grid, startMs: 10000, genre: null });
  check(
    "late 60ms corrected with layer startMs",
    report.applied && report.globalShiftMs <= -35,
    `shift=${report.globalShiftMs} median=${report.medianOffsetMs}`
  );
}

// (2) On-grid -> exact no-op.
{
  const lead = makeLead(22, Array(8).fill(0));
  const { pcm, report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  check(
    "on-grid unchanged",
    !report.applied && report.globalShiftMs === 0 && identical(pcm, lead),
    `reason=${report.reason} median=${report.medianOffsetMs}`
  );
}

// (3) Consistent +28 ms laid-back -> preserved exactly.
{
  const lead = makeLead(22, Array(8).fill(28));
  const { pcm, report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: "rnb" });
  check(
    "laid-back +28ms preserved",
    !report.applied && identical(pcm, lead),
    `reason=${report.reason} median=${report.medianOffsetMs}`
  );
}

// (4a) Pad beat (no transients) + BPM prior -> low grid confidence, no-op.
{
  const padGrid = estimateBeatGrid(makePadBeat(24), BPM);
  const lead = makeLead(22, Array(8).fill(60));
  const { pcm, report } = alignLeadToGrid({ lead, grid: padGrid, startMs: 0, genre: null });
  check(
    "low-confidence grid no-op",
    !report.applied && identical(pcm, lead),
    `gridConf=${padGrid.confidence.toFixed(2)} reason=${report.reason}`
  );
}

// (4b) Random phrase offsets over a good beat -> inconsistent, no-op.
{
  const lead = makeLead(22, [60, -70, 95, -35, 100, -90, 15, -55]);
  const { pcm, report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  check(
    "inconsistent offsets no-op",
    !report.applied && identical(pcm, lead),
    `reason=${report.reason} inliers=${report.inlierCount}/${report.sampleCount}`
  );
}

// (5) One outlier phrase (+108) among consistent +55 -> capped nudge only there.
{
  const lead = makeLead(22, [55, 55, 55, 108, 55, 55, 55, 55]);
  const { report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  const nudge = report.phraseNudges[0];
  check(
    "outlier phrase nudged, capped",
    report.applied &&
      report.phraseNudges.length === 1 &&
      nudge?.phraseIndex === 3 &&
      nudge.shiftMs <= -20 &&
      nudge.shiftMs >= -35,
    `global=${report.globalShiftMs} nudges=${JSON.stringify(report.phraseNudges)}`
  );
}

// (6) 16th-note syncopation (+150 vs eighth grid) -> never quantized.
{
  const lead = makeLead(22, Array(8).fill(150));
  const { pcm, report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  check(
    "syncopation preserved",
    !report.applied && identical(pcm, lead),
    `reason=${report.reason} samples=${report.sampleCount}`
  );
}

// (7a) No BPM prior: tempo estimated from the beat, late lead corrected.
{
  const estGrid = estimateBeatGrid(beat, null);
  const lead = makeLead(22, Array(8).fill(60));
  const { report } = alignLeadToGrid({ lead, grid: estGrid, startMs: 0, genre: null });
  check(
    "no BPM prior still corrected",
    report.applied && report.globalShiftMs <= -30,
    `bpm=${estGrid.bpm.toFixed(1)} gridConf=${estGrid.confidence.toFixed(2)} shift=${report.globalShiftMs} reason=${report.reason}`
  );
}

// (7b) BPM prior 1% off (101 vs true 100): refined, late lead corrected.
{
  const offGrid = estimateBeatGrid(beat, 101);
  const lead = makeLead(22, Array(8).fill(60));
  const { report } = alignLeadToGrid({ lead, grid: offGrid, startMs: 0, genre: null });
  check(
    "BPM prior 1% off refined + corrected",
    report.applied && report.globalShiftMs <= -30 && Math.abs(offGrid.bpm - BPM) < 0.6,
    `bpm=${offGrid.bpm.toFixed(2)} shift=${report.globalShiftMs}`
  );
}

// (8) Doubles alignment unchanged: a double recorded with the same 60 ms
// lateness still glues to the corrected lead via the existing polishTiming.
{
  const lead = makeLead(22, Array(8).fill(60));
  const { pcm: corrected } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  const dbl = makeLead(22, Array(8).fill(60));
  const aligned = polishTiming({
    layer: dbl,
    leadReference: corrected,
    role: "double",
    tightness: 1,
  });
  check(
    "double glues to corrected lead",
    aligned.shiftMs <= -20,
    `doubleShift=${aligned.shiftMs.toFixed(1)}ms`
  );
}

// (9) CPU bound: 3-minute beat + lead.
{
  const bigBeat = makeBeat(180);
  const bigLead = makeLead(178, Array(58).fill(60), { spacingMs: 3000 });
  const t0 = Date.now();
  const bigGrid = estimateBeatGrid(bigBeat, BPM);
  const { report } = alignLeadToGrid({ lead: bigLead, grid: bigGrid, startMs: 0, genre: null });
  const elapsed = Date.now() - t0;
  check(
    "3-minute song CPU bound",
    report.applied && elapsed < 5000,
    `${elapsed}ms shift=${report.globalShiftMs}`
  );
}

// (10) Continuous take (phrases merged, 60 ms gaps) late 60 -> corrected
// via augmented phrase-like onset samples.
{
  const lead = makeLead(16, Array(14).fill(60), { spacingMs: 900, durMs: 860 });
  const { report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  check(
    "continuous take late 60ms corrected",
    report.applied && report.globalShiftMs <= -30,
    `phrases=${report.phraseCount} samples=${report.sampleCount} shift=${report.globalShiftMs} reason=${report.reason}`
  );
}

// (11) Consistent early (-55) -> moved later, capped.
{
  const lead = makeLead(22, Array(8).fill(-55));
  const { report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  check(
    "consistent early corrected",
    report.applied && report.globalShiftMs >= 30 && report.globalShiftMs <= 50,
    `shift=${report.globalShiftMs} median=${report.medianOffsetMs}`
  );
}

// (12) Head guard: first phrase starts 60 ms into the layer; the earlier
// shift must not truncate its attack.
{
  const lead = makeLead(20, Array(8).fill(60), { firstGridMs: PHASE_MS });
  const { pcm, report } = alignLeadToGrid({ lead, grid, startMs: 0, genre: null });
  check(
    "head guard keeps first attack",
    report.applied && firstOnsetMs(pcm) >= 0 && firstOnsetMs(pcm) < firstOnsetMs(lead),
    `shift=${report.globalShiftMs} firstOnset ${firstOnsetMs(lead).toFixed(0)}->${firstOnsetMs(pcm).toFixed(0)}ms notes=${report.notes.join(",")}`
  );
}

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
process.exit(failures ? 1 : 0);
