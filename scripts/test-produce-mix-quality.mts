/**
 * Produce mix-quality regression checks (2026-12-24 audit batch).
 * Run: npm run test:produce-mix-quality
 */
import { saturateInPlace, compressStereo, cloneStereo, peakOf, rmsOf } from "../lib/ap-engine/dsp";
import { genreTargetLufs, resolveMasterTargetLufs } from "../lib/ap-engine/master/master-loudness";
import { runMasteringAgent } from "../lib/ap-engine/master/agent-core";
import { runRestorationFrontEnd } from "../lib/ap-engine/restoration/front-end";
import { processLeadDynamics } from "../lib/ap-engine/production/lead-dynamics";
import { beatGainForBalance } from "../lib/ap-engine/mix/mix-balance";
import { applyWidth } from "../lib/ap-engine/mix/width";
import { smartDeess } from "../lib/ap-engine/restoration/smart-deess";
import { runQc } from "../lib/ap-engine/qc/checks";
import type { PcmStereo } from "../lib/ap-engine/types";

let fails = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) fails++;
}
const SR = 44100;
function stereo(sec: number, fn: (t: number, i: number) => [number, number]): PcmStereo {
  const n = Math.floor(SR * sec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [l, r] = fn(i / SR, i);
    left[i] = l;
    right[i] = r;
  }
  return { left, right, sampleRate: SR };
}
let seed = 7;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff * 2 - 1;
};

// 1. Genre loudness targets are genre-aware again (was flat -8 for everything)
check("genre target afro=-9", genreTargetLufs("afrobeats") === -9);
check("genre target r&b=-10", genreTargetLufs("r&b") === -10);
check("genre target acoustic=-11", genreTargetLufs("acoustic ballad") === -11);
check("genre target default=-9.5", genreTargetLufs(null) === -9.5);
check(
  "resolve keeps genre spread",
  resolveMasterTargetLufs({ genre: "afrobeats" }) > resolveMasterTargetLufs({ genre: "acoustic" })
);

// 2. Saturation is unity-gain for quiet signal (was +2.8..+5.9 dB)
for (const amt of [0.04, 0.2, 0.35]) {
  const buf = new Float32Array([0.01]);
  saturateInPlace(buf, amt);
  const db = 20 * Math.log10(buf[0] / 0.01);
  check(`saturation unity small-signal amt=${amt}`, Math.abs(db) < 0.15, `${db.toFixed(2)} dB`);
}

// 3. Restoration: quiet noisy take — NR threshold in post-gain domain actually
//    reduces gap noise relative to the sung level.
{
  // Quiet vocal phrases (RMS ~0.02) + room noise; restoration boosts ~+15 dB.
  const take = stereo(4, (t) => {
    const on = t % 1 < 0.6;
    const v = on ? Math.sin(2 * Math.PI * 220 * t) * 0.03 : 0;
    const noise = rnd() * 0.004;
    return [v + noise, v + noise];
  });
  const out = runRestorationFrontEnd(take).pcm;
  const gapRms = (p: PcmStereo) => {
    // gap region 0.75..0.95 s of first second
    const s = Math.floor(0.75 * SR);
    const e = Math.floor(0.95 * SR);
    return rmsOf(p.left.subarray(s, e));
  };
  const sungRms = (p: PcmStereo) => rmsOf(p.left.subarray(Math.floor(0.1 * SR), Math.floor(0.5 * SR)));
  const snrIn = sungRms(take) / Math.max(gapRms(take), 1e-9);
  const snrOut = sungRms(out) / Math.max(gapRms(out), 1e-9);
  check("restoration improves gap SNR on quiet take", snrOut > snrIn * 1.3, `SNR x${snrIn.toFixed(1)} -> x${snrOut.toFixed(1)}`);
}

// 4. Lead dynamics: crest factor not flattened (peak-detector calibration)
{
  const take = stereo(6, (t) => {
    const on = t % 1.2 < 0.8;
    const env = on ? Math.sin((Math.PI * (t % 1.2)) / 0.8) : 0;
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 220 * h * t) / h;
    const x = v * 0.25 * env;
    return [x, x];
  });
  const crest = (p: PcmStereo) => 20 * Math.log10(peakOf(p.left) / Math.max(rmsOf(p.left), 1e-9));
  const before = crest(take);
  const after = crest(processLeadDynamics(cloneStereo(take)).pcm);
  check("lead dynamics keeps crest >= 8 dB", after >= 8, `crest ${before.toFixed(1)} -> ${after.toFixed(1)} dB`);
}

// 5. Balance: vocal-forward window, beat never raised to chase a loud vocal
{
  const quiet = beatGainForBalance(-6, 0.78, true, 0.55);
  const loud = beatGainForBalance(8, 0.78, true, 0.55);
  check("balance desired +1.5..+3 LU", quiet.desiredLu === 1.5 && loud.desiredLu === 3);
  check("balance beat gain capped 0.90", loud.gain <= 0.9 + 1e-9, `gain ${loud.gain.toFixed(2)}`);
}

// 6. Width: negative width narrows toward mono (was clamped no-op)
{
  const p = stereo(0.1, (t) => [Math.sin(2 * Math.PI * 440 * t) * 0.5, -Math.sin(2 * Math.PI * 440 * t) * 0.5]);
  const sideBefore = rmsOf(p.left);
  applyWidth(p, -0.7, 0);
  check("negative width narrows", rmsOf(p.left) < sideBefore * 0.2, `${sideBefore.toFixed(3)} -> ${rmsOf(p.left).toFixed(3)}`);
}

// 7. De-ess is band-split: low body survives a sibilant burst
{
  const p = stereo(2, (t) => {
    const body = Math.sin(2 * Math.PI * 200 * t) * 0.4;
    const sib = t > 1 && t < 1.4 ? rnd() * 0.35 : rnd() * 0.02;
    return [body + sib, body + sib];
  });
  const out = smartDeess({ pcm: p, role: "lead", amount: 0.38 }).pcm;
  const seg = (buf: Float32Array) => rmsOf(buf.subarray(Math.floor(1.05 * SR), Math.floor(1.35 * SR)));
  // Broadband duck would cut total RMS hard; band-split keeps most of the body.
  check("de-ess keeps vocal body during sibilance", seg(out.left) > seg(p.left) * 0.55,
    `rms ${seg(p.left).toFixed(3)} -> ${seg(out.left).toFixed(3)}`);
}

// 8. QC catches one-channel clipping (mono average hid it)
{
  const p = stereo(1, (t) => [Math.sin(2 * Math.PI * 440 * t), Math.sin(2 * Math.PI * 440 * t) * 0.2]);
  const qc = runQc(p);
  check("QC flags one-channel clipping", qc.warnings.some((w) => w.includes("clip")), qc.warnings.join(","));
}

// 9. Glue detector HPF: kick/sub alone triggers far less GR than vocal-band
{
  const kick = stereo(2, (t) => {
    const x = Math.exp(-(t % 0.5) * 14) * Math.sin(2 * Math.PI * 55 * t) * 0.9;
    return [x, x];
  });
  const a = cloneStereo(kick);
  const b = cloneStereo(kick);
  const params = { thresholdDb: -10, ratio: 1.5, attackMs: 30, releaseMs: 220, makeupDb: 0 };
  compressStereo(a, params);
  compressStereo(b, { ...params, detectorHighPassHz: 130 });
  check("detector HPF reduces kick-triggered glue GR", rmsOf(b.left) > rmsOf(a.left),
    `rms plain ${rmsOf(a.left).toFixed(4)} vs hpf ${rmsOf(b.left).toFixed(4)}`);
}

// 10. Master endpoints fade to ~0 (no end click), genre masters differ
{
  const mix = stereo(8, (t) => {
    const kick = Math.exp(-(t % 0.625) * 16) * Math.sin(2 * Math.PI * 58 * t) * 0.7;
    const on = t % 1.2 < 0.8;
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 220 * h * t) / h;
    const x = kick + (on ? v * 0.14 : 0);
    return [x, x];
  });
  const dec = { eq: [], compressor: null, limiterCeilingDb: -1, targetLufs: -9, makeupDb: 0, truePeakMarginDb: 0.35 } as never;
  const afro = runMasteringAgent(cloneStereo(mix), dec, { genre: "afrobeats", vocalSit: "forward", targetLufs: -9 });
  const last = Math.abs(afro.pcm.left[afro.pcm.left.length - 1]);
  const first = Math.abs(afro.pcm.left[0]);
  check("master head/tail fade to zero", first < 0.01 && last < 0.01, `first ${first.toFixed(4)} last ${last.toFixed(4)}`);
}

console.log(fails ? `\n${fails} check(s) failed` : "\nAll produce mix-quality checks passed");
process.exit(fails ? 1 : 0);
