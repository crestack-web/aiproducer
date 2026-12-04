/**
 * Mastering loudness test — synthetic PCM, no network, no audio committed.
 * Run: npm run test:mastering   (tsx scripts/test-mastering-loudness.mts)
 *
 * Checks:
 *  - genre loudness targets (afro/pop ≈ -9, R&B ≈ -10, acoustic ≈ -11, default -9.5)
 *  - a quiet (~-22 LUFS) stereo mix is mastered to within ±1 LU of target
 *  - true peak after mastering is ≤ -0.9 dBTP (ceiling -1.0 dBTP)
 *  - a -9 LUFS target is louder than the old default (-10.5)
 *  - a very peaky mix is capped by the limiter GR limit (diagnostic set) and still safe
 *  - the full rule-based master agent hits the afrobeats target safely
 */
import {
  DEFAULT_MASTER_TARGET_LUFS,
  LEGACY_MASTER_TARGET_LUFS,
  genreTargetLufs,
  masterLoudnessDiagnostics,
  masterToLoudnessTarget,
  resolveMasterTargetLufs,
} from "../lib/ap-engine/master/master-loudness";
import { measureIntegratedLufs, truePeakDbtp } from "../lib/ap-engine/master/lufs";
import { runMasteringAgent } from "../lib/ap-engine/master/agent";
import type { PcmStereo } from "../lib/ap-engine/types";

delete process.env.AP_MASTER_TARGET_LUFS;
delete process.env.AP_MASTER_MAX_LIMIT_GR_DB;

const SR = 44100;
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

function clonePcm(p: PcmStereo): PcmStereo {
  return { left: new Float32Array(p.left), right: new Float32Array(p.right), sampleRate: p.sampleRate };
}

function scaleTo(p: PcmStereo, lufs: number): PcmStereo {
  const cur = measureIntegratedLufs(p);
  const g = Math.pow(10, (lufs - cur) / 20);
  for (let i = 0; i < p.left.length; i++) {
    p.left[i] = p.left[i] * g;
    p.right[i] = p.right[i] * g;
  }
  return p;
}

/** ~20 s stereo "song": chord tones + kick-like pulses + noise, modest crest factor. */
function testMix(sec = 20): PcmStereo {
  const n = SR * sec;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let seed = 12345;
  const beat = SR / 2; // 120 bpm
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const noise = (seed / 0x7fffffff - 0.5) * 0.1;
    const t = (i % beat) / SR;
    const kick = 0.3 * Math.exp(-t * 18) * Math.sin(2 * Math.PI * (50 + 60 * Math.exp(-t * 30)) * t);
    const ts = i / SR;
    const swell = 0.85 + 0.15 * Math.sin(2 * Math.PI * 0.25 * ts);
    const a = 0.2 * Math.sin(2 * Math.PI * 220 * ts);
    const b = 0.2 * Math.sin(2 * Math.PI * 277.18 * ts + 0.4);
    const c = 0.2 * Math.sin(2 * Math.PI * 329.63 * ts + 1.1);
    const hat = (i % (beat / 2)) < SR * 0.01 ? noise * 2.5 : 0;
    l[i] = swell * (a + 0.8 * b + c) + kick + noise + hat;
    r[i] = swell * (0.8 * a + b + c) + kick + noise * 0.9 + hat;
  }
  return { left: l, right: r, sampleRate: SR };
}

// 1. Genre targets
check("target: afrobeats = -9", genreTargetLufs("Afrobeats") === -9, `${genreTargetLufs("Afrobeats")}`);
check("target: amapiano = -9", genreTargetLufs("amapiano") === -9);
check("target: hip-hop = -9", genreTargetLufs("hip-hop") === -9);
check("target: R&B = -10", genreTargetLufs("R&B") === -10, `${genreTargetLufs("R&B")}`);
check("target: gospel = -10", genreTargetLufs("gospel") === -10);
check("target: acoustic ballad = -11", genreTargetLufs("acoustic ballad") === -11);
check("target: unknown/default = -9.5", genreTargetLufs(null) === DEFAULT_MASTER_TARGET_LUFS);
check(
  "target: vibe nudge bounded to -1.5 LU",
  resolveMasterTargetLufs({ genre: "afrobeats", nudgeDb: -2.5 }) === -10.5,
  `${resolveMasterTargetLufs({ genre: "afrobeats", nudgeDb: -2.5 })}`
);

// 2. Quiet mix → -9 LUFS, ≤ -1 dBTP
const quiet = scaleTo(testMix(), -22);
const quietLufs = measureIntegratedLufs(quiet);
check("input mix is quiet (~-22 LUFS)", Math.abs(quietLufs + 22) < 0.5, `${quietLufs.toFixed(2)} LUFS`);

const m9 = clonePcm(quiet);
const r9 = masterToLoudnessTarget(m9, -9, -1.0);
const lufs9 = measureIntegratedLufs(m9);
const tp9 = truePeakDbtp(m9);
check("master -9: integrated within ±1 LU", Math.abs(lufs9 + 9) <= 1, `${lufs9.toFixed(2)} LUFS, passes=${r9.passes}`);
check("master -9: true peak ≤ -0.9 dBTP", tp9 <= -0.9, `${tp9.toFixed(2)} dBTP`);
check("master -9: report matches measurement", Math.abs(r9.afterLufs - lufs9) < 0.05);
console.log("      diagnostics:", JSON.stringify(masterLoudnessDiagnostics(r9)));

// 3. Louder than the old default
const mOld = clonePcm(quiet);
masterToLoudnessTarget(mOld, LEGACY_MASTER_TARGET_LUFS, -1.0);
const lufsOld = measureIntegratedLufs(mOld);
check(
  "-9 target is louder than old default",
  lufs9 > lufsOld + 0.8,
  `new ${lufs9.toFixed(2)} vs old ${lufsOld.toFixed(2)} LUFS`
);

// 4. R&B and acoustic targets
for (const [genre, tgt] of [["rnb", -10], ["acoustic", -11]] as const) {
  const m = clonePcm(quiet);
  masterToLoudnessTarget(m, genreTargetLufs(genre), -1.0);
  const lu = measureIntegratedLufs(m);
  const tp = truePeakDbtp(m);
  check(`master ${genre}: within ±1 LU of ${tgt}`, Math.abs(lu - tgt) <= 1, `${lu.toFixed(2)} LUFS`);
  check(`master ${genre}: true peak ≤ -0.9 dBTP`, tp <= -0.9, `${tp.toFixed(2)} dBTP`);
}

// 5. Very peaky mix: limiter GR cap engages, output stays under the ceiling
{
  const spiky = clonePcm(quiet);
  for (let i = 0; i < spiky.left.length; i += SR / 4) {
    for (let k = 0; k < 40 && i + k < spiky.left.length; k++) {
      const v = (k % 2 === 0 ? 1 : -1) * 0.9 * Math.exp(-k / 10);
      spiky.left[i + k] = v;
      spiky.right[i + k] = v;
    }
  }
  scaleTo(spiky, -24);
  const rep = masterToLoudnessTarget(spiky, -9, -1.0, { maxLimiterGrDb: 6 });
  const tp = truePeakDbtp(spiky);
  check("peaky: true peak ≤ -0.9 dBTP", tp <= -0.9, `${tp.toFixed(2)} dBTP`);
  check(
    "peaky: capped flag or on-target",
    rep.cappedByLimiter || Math.abs(rep.afterLufs + 9) <= 1,
    `after ${rep.afterLufs.toFixed(2)} LUFS, capped=${rep.cappedByLimiter}, typicalGR=${rep.limiterTypicalGrDb.toFixed(1)}`
  );
}

// 6. Full rule-based mastering agent (EQ + glue + saturation + loudness + TP limit)
{
  const agent = runMasteringAgent(
    clonePcm(quiet),
    { eq: [], compressor: null, limiterCeilingDb: -1, targetLufs: -9, makeupDb: 0, truePeakMarginDb: 0.35 },
    { genre: "afrobeats", vocalSit: "forward", platform: "both", bpm: 120 }
  );
  const lu = measureIntegratedLufs(agent.pcm);
  const tp = truePeakDbtp(agent.pcm);
  check("agent afrobeats: target resolved to -9", agent.context.targetLufs === -9, `${agent.context.targetLufs}`);
  check("agent afrobeats: within ±1 LU of -9", Math.abs(lu + 9) <= 1, `${lu.toFixed(2)} LUFS`);
  check("agent afrobeats: true peak ≤ -0.9 dBTP", tp <= -0.9, `${tp.toFixed(2)} dBTP`);
  check("agent: loudness report attached", !!agent.loudness, agent.steps.find((s) => s.startsWith("limit")) || "");
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll mastering loudness checks passed");
process.exit(failures ? 1 : 0);
