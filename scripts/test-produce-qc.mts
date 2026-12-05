/**
 * Produce QC smoke test — synthetic PCM, no network, no audio committed.
 * Run: npx tsx scripts/test-produce-qc.mts
 *
 * Checks that QC measures vocal-vs-beat on the stems, emits fixable adjust codes,
 * that a retry is triggered by them, and that the retry actually changes settings.
 * Optional: REF_DIR=/path/to/licensed/wavs prints loudness/true-peak for each reference
 * (measurements only — reference audio must never be committed to the repo).
 */
import { readdirSync, readFileSync } from "fs";
import path from "path";
import { runQc, VOCAL_TO_BEAT_LU } from "../lib/ap-engine/qc/checks";
import { shouldRetry, retryCodes } from "../lib/ap-engine/qc/retry";
import { adjustDecisionForRetry } from "../lib/ap-engine/production/decision-engine";
import { measureIntegratedLufs, truePeakDbtp } from "../lib/ap-engine/master/lufs";
import type { PcmStereo, ProductionDecision } from "../lib/ap-engine/types";

const SR = 44100;
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

function tone(amp: number, freq: number, sec = 4): PcmStereo {
  const n = SR * sec;
  const l = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // vibrato + syllable envelope so it behaves a bit like a voice
    const env = 0.6 + 0.4 * Math.sin((2 * Math.PI * 3 * i) / SR);
    l[i] = amp * env * Math.sin((2 * Math.PI * (freq + 4 * Math.sin((2 * Math.PI * 5 * i) / SR)) * i) / SR);
  }
  return { left: l, right: new Float32Array(l), sampleRate: SR };
}
function beat(amp: number, sec = 4): PcmStereo {
  const n = SR * sec;
  const l = new Float32Array(n);
  let seed = 7;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const noise = (seed / 0x7fffffff - 0.5) * 0.4;
    const t = (i % (SR / 2)) / SR; // kick every 0.5s
    const kick = Math.exp(-t * 25) * Math.sin(2 * Math.PI * 55 * t);
    l[i] = amp * (kick + noise * 0.5);
  }
  return { left: l, right: new Float32Array(l), sampleRate: SR };
}
function sum(a: PcmStereo, b: PcmStereo, gain = 1): PcmStereo {
  const l = new Float32Array(a.left.length);
  const r = new Float32Array(a.left.length);
  for (let i = 0; i < l.length; i++) {
    l[i] = (a.left[i] + b.left[i]) * gain;
    r[i] = (a.right[i] + b.right[i]) * gain;
  }
  return { left: l, right: r, sampleRate: SR };
}
const baseDecision = (): ProductionDecision => ({
  genre: "test",
  vocal: {} as ProductionDecision["vocal"],
  mix: { vocalGainDb: 0, beatGainDb: 0, vocalPan: 0, duckDb: 0, beatPresenceCutDb: 0 },
  master: { eq: [], compressor: null, limiterCeilingDb: -1, targetLufs: -10.5, makeupDb: 3 },
  notes: [],
});

// 1. Balanced mix: vocal measured on stems, no vocal codes
// (vocal 0.09 ≈ +0.7 LU over this beat — inside the -3..+3 LU window of AP_MIX_BALANCE_V2;
//  the old 0.13 sat ≈ +3.9 LU, which only fit the old +6 LU ceiling)
{
  const v = tone(0.09, 220), b = beat(0.35);
  const qc = runQc(sum(v, b, 0.8), sum(v, b), { vocal: v, beat: b });
  const vb = qc.metrics.vocalToBeatLu;
  check("balanced: vocal-to-beat measured from stems", typeof vb === "number", `vocalToBeatLu=${vb}`);
  check(
    "balanced: no vocal adjust code",
    !(qc.adjust || []).some((c) => c.startsWith("VOCAL")),
    `window ${VOCAL_TO_BEAT_LU.min}..${VOCAL_TO_BEAT_LU.max} LU, codes=${(qc.adjust || []).join(",") || "none"}`
  );
}

// 2. Buried vocal: VOCAL_TOO_QUIET -> retry -> vocal gain goes up
{
  const v = tone(0.01, 220), b = beat(0.5);
  const qc = runQc(sum(v, b, 0.8), sum(v, b), { vocal: v, beat: b });
  check("buried: VOCAL_TOO_QUIET emitted", (qc.adjust || []).includes("VOCAL_TOO_QUIET"), `vocalToBeatLu=${qc.metrics.vocalToBeatLu}`);
  check("buried: job still passes (not a fatal failure)", qc.passed);
  check("buried: retry triggered", shouldRetry(qc, 0, 1));
  const d = adjustDecisionForRetry(baseDecision(), retryCodes(qc));
  check("buried: retry raises vocal gain", d.mix.vocalGainDb > 0, `vocalGainDb 0 -> ${d.mix.vocalGainDb}`);
}

// 3. Hot master: LOUDNESS_TOO_HOT -> retry lowers target + makeup
{
  const v = tone(0.9, 220), b = beat(1.6);
  const hot = sum(v, b, 1.4);
  for (const ch of [hot.left, hot.right]) for (let i = 0; i < ch.length; i++) ch[i] = Math.tanh(ch[i] * 3) * 0.99;
  const qc = runQc(hot, hot, { vocal: v, beat: b });
  check("hot: LOUDNESS_TOO_HOT emitted", (qc.adjust || []).includes("LOUDNESS_TOO_HOT"), `lufs=${qc.metrics.lufs?.toFixed(1)}`);
  const d = adjustDecisionForRetry(baseDecision(), retryCodes(qc));
  check("hot: retry lowers loudness target", d.master.targetLufs < -10.5 && d.master.makeupDb < 3, `target ${d.master.targetLufs}, makeup ${d.master.makeupDb}`);
  check("hot: radioReady is false (not hidden)", qc.radioReady === false);
}

// 4. No fixable problem: no retry
{
  const v = tone(0.2, 220), b = beat(0.3);
  const mix = sum(v, b, 0.5);
  const qc = runQc(mix, mix, { vocal: v, beat: b });
  const codes = qc.adjust || [];
  check("clean: retry only if there is something to fix", shouldRetry(qc, 0, 1) === codes.length > 0, `codes=${codes.join(",") || "none"}`);
  check("clean: retry limit respected", !shouldRetry({ ...qc, adjust: ["VOCAL_TOO_QUIET"] }, 1, 1));
}

// 5. Silence still fails the job (genuine failure stays visible)
{
  const z: PcmStereo = { left: new Float32Array(SR * 2), right: new Float32Array(SR * 2), sampleRate: SR };
  const qc = runQc(z, z, { vocal: z, beat: z });
  check("silent: job fails", qc.passed === false && qc.issues.includes("SILENT_OUTPUT"));
}

// Optional: measure licensed references (no audio stored)
const refDir = process.env.REF_DIR;
if (refDir) {
  const { decodeWavToPcm } = await import("../lib/ap-engine/ingestion/normalize").catch(() => ({ decodeWavToPcm: null as never }));
  for (const f of readdirSync(refDir).filter((x) => x.toLowerCase().endsWith(".wav"))) {
    try {
      const pcm = decodeWavToPcm ? (decodeWavToPcm as (b: Buffer) => PcmStereo)(readFileSync(path.join(refDir, f))) : null;
      if (pcm) console.log(`REF  ${f}: ${measureIntegratedLufs(pcm).toFixed(1)} LUFS, ${truePeakDbtp(pcm).toFixed(1)} dBTP`);
    } catch (e) {
      console.log(`REF  ${f}: could not read (${e instanceof Error ? e.message : e})`);
    }
  }
} else {
  console.log("SKIP  reference measurements (set REF_DIR to a folder of licensed WAVs)");
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll produce QC checks passed");
process.exit(failures ? 1 : 0);
