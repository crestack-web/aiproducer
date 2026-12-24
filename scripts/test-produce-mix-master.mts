/**
 * Produce mix/master/Console-FX batch — pure, synthetic, no network.
 * Run: npm run test:produce-mix-master   (tsx scripts/test-produce-mix-master.mts)
 *
 * Checks:
 *  (a) decideConsolePolicy: EQ only / comp only / reverb only / none / keepMySound / flag off
 *  (b) alternating L/R stack pans + constant-power pan keeps a centred source unchanged
 *  (c) soft clipper: 0 dBFS sine peak drops 1-1.5 dB, -12 dBFS sine changes < 0.1 dB
 *  (d) beat-level helper: V2 target +1.5..+3 LU, gain clamp 0.70-0.90 (legacy 1..3 / 0.55-0.95)
 */
import { decideConsolePolicy } from "../lib/ap-engine/mix/console-policy";
import { assignStackPans, alternatePan, beatGainForBalance } from "../lib/ap-engine/mix/mix-balance";
import { applyWidth } from "../lib/ap-engine/mix/width";
import { softClipStereo } from "../lib/ap-engine/master/master-loudness";
import type { PcmStereo } from "../lib/ap-engine/types";

const SR = 44100;
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

// (a) Console policy
{
  const on = { enabled: true };
  const eq = decideConsolePolicy({ eqMidDb: 3, eqLowDb: 0 }, on);
  check(
    "policy EQ only: skip role EQ + vibe EQ, keep dynamics/sends/pan",
    eq.skipRoleEq && eq.skipVibeEq && !eq.skipDynamics && !eq.zeroSends && !eq.skipPanWidth && !eq.keepMySound,
    eq.skipped.join(",")
  );
  const hp = decideConsolePolicy({ highPassHz: 120 }, on);
  check("policy HPF counts as Console EQ", hp.skipRoleEq, hp.skipped.join(","));

  const comp = decideConsolePolicy({ compress: 0.4 }, on);
  check(
    "policy comp only: skip both dynamics stages, keep EQ",
    comp.skipDynamics && comp.skipParallel && !comp.skipRoleEq && !comp.zeroSends,
    comp.skipped.join(",")
  );

  const rev = decideConsolePolicy({ reverb: 0.3 }, on);
  check(
    "policy reverb only: zero bus sends only",
    rev.zeroSends && !rev.skipRoleEq && !rev.skipDynamics && !rev.skipPanWidth,
    rev.skipped.join(",")
  );
  const slap = decideConsolePolicy({ slapDelay: 0.5 }, on);
  check("policy slap delay zeroes sends", slap.zeroSends);

  const sat = decideConsolePolicy({ saturation: 0.3 }, on);
  check("policy saturation: skip parallel crush only", sat.skipParallel && !sat.skipDynamics, sat.skipped.join(","));

  const pan = decideConsolePolicy({ pan: -0.4 }, on);
  check("policy pan: skip Produce pan/width", pan.skipPanWidth);

  const clean = decideConsolePolicy({ noiseReduce: 0.5 }, on);
  check("policy noiseReduce: skip restoration", clean.skipRestoration);

  const none = decideConsolePolicy({ gainDb: 0, pan: 0, eqLowDb: 0, compress: 0, reverb: 0 }, on);
  check("policy none: nothing skipped", none.skipped.length === 0 && !none.skipRoleEq && !none.skipDynamics, none.skipped.join(",") || "none");
  const nul = decideConsolePolicy(null, on);
  check("policy null trackFx: nothing skipped", nul.skipped.length === 0);

  const keep = decideConsolePolicy({ keepMySound: 1 }, on);
  check(
    "policy keepMySound (track_fx): skips everything Produce-side",
    keep.keepMySound && keep.skipRestoration && keep.skipPitch && keep.skipRoleEq && keep.skipVibeEq &&
      keep.skipDynamics && keep.skipDeess && keep.skipPanWidth && keep.zeroSends && keep.skipSpace && keep.skipSectionRide,
    keep.skipped.join(",")
  );
  const keepAt = decideConsolePolicy({ keepMySound: 1, autoTuneEnabled: 1 }, on);
  check("policy keepMySound + Console Auto-Tune: pitch still runs", keepAt.keepMySound && !keepAt.skipPitch);
  const keepProj = decideConsolePolicy({}, { enabled: true, keepMySound: true });
  check("policy keepMySound (project flag)", keepProj.keepMySound);

  const off = decideConsolePolicy({ eqMidDb: 3, compress: 0.5, reverb: 0.5, keepMySound: 1 }, { enabled: false });
  check("policy flag off (AP_CONSOLE_REPLACES=0): nothing skipped", off.skipped.length === 0 && !off.keepMySound);
}

// (b) Alternating pans
{
  const pans = assignStackPans([
    { role: "lead", section: "chorus" },
    { role: "double", section: "chorus" },
    { role: "double", section: "chorus" },
    { role: "harmony_mid", section: "chorus" },
    { role: "harmony_high", section: "chorus" },
    { role: "adlib", section: "chorus" },
    { role: "adlib", section: "chorus" },
    { role: "double", section: "verse" },
  ]);
  const want = [null, -0.3, 0.3, -0.5, 0.5, -0.35, 0.35, 0];
  check(
    "pans alternate L/R per role group (single double centred)",
    JSON.stringify(pans) === JSON.stringify(want),
    JSON.stringify(pans)
  );
  check("alternatePan background keeps default", alternatePan("background", 0, 3) === null);

  const n = 1000;
  const mk = (): PcmStereo => {
    const l = new Float32Array(n);
    for (let i = 0; i < n; i++) l[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR);
    return { left: l, right: new Float32Array(l), sampleRate: SR };
  };
  const c = mk();
  const ref = mk();
  applyWidth(c, 0, 0, true);
  let maxDiff = 0;
  for (let i = 0; i < n; i++) maxDiff = Math.max(maxDiff, Math.abs(c.left[i]! - ref.left[i]!));
  check("constant-power pan: centre level unchanged", maxDiff < 1e-6, `max diff ${maxDiff}`);
  const p = mk();
  applyWidth(p, 0, -0.3, true);
  let eL = 0;
  let eR = 0;
  let e0 = 0;
  for (let i = 0; i < n; i++) {
    eL += p.left[i]! * p.left[i]!;
    eR += p.right[i]! * p.right[i]!;
    e0 += ref.left[i]! * ref.left[i]!;
  }
  check("constant-power pan: -0.3 leans left", eL > eR);
  check("constant-power pan: total power preserved", Math.abs((eL + eR) / (2 * e0) - 1) < 1e-3, `${((eL + eR) / (2 * e0)).toFixed(4)}`);
}

// (c) Soft clipper
{
  const sine = (amp: number): PcmStereo => {
    const n = SR;
    const l = new Float32Array(n);
    for (let i = 0; i < n; i++) l[i] = amp * Math.sin((2 * Math.PI * 441 * i) / SR + 0.3);
    return { left: l, right: new Float32Array(l), sampleRate: SR };
  };
  const peakDb = (p: PcmStereo) => {
    let pk = 0;
    for (let i = 0; i < p.left.length; i++) pk = Math.max(pk, Math.abs(p.left[i]!), Math.abs(p.right[i]!));
    return 20 * Math.log10(pk);
  };
  const hot = sine(1.0);
  const before = peakDb(hot);
  softClipStereo(hot);
  const red = before - peakDb(hot);
  check("soft clip: 0 dBFS peak reduced 1-1.5 dB", red >= 1 && red <= 1.5, `${red.toFixed(3)} dB`);
  const quiet = sine(Math.pow(10, -12 / 20));
  const qb = peakDb(quiet);
  softClipStereo(quiet);
  const qd = Math.abs(qb - peakDb(quiet));
  check("soft clip: -12 dBFS sine changes < 0.1 dB", qd < 0.1, `${qd.toFixed(4)} dB`);
  let finite = true;
  for (let i = 0; i < hot.left.length; i++) if (!Number.isFinite(hot.left[i]!)) finite = false;
  check("soft clip: output finite", finite);
}

// (d) Beat level helper
{
  let ok = true;
  const details: string[] = [];
  for (const d of [-12, -6, -2, 0, 0.7, 1.5, 3, 6, 12]) {
    const r = beatGainForBalance(d, 0.78, true);
    if (!(r.desiredLu >= 1.5 && r.desiredLu <= 3 && r.gain >= 0.7 - 1e-9 && r.gain <= 0.9 + 1e-9)) ok = false;
    details.push(`${d}->${r.gain.toFixed(3)}`);
  }
  check("beat level V2: target +1.5..+3 LU, gain 0.70-0.90", ok, details.join(" "));
  const mid = beatGainForBalance(2.25, 0.78, true);
  check("beat level V2: in-window diff keeps base gain", Math.abs(mid.gain - 0.78) < 1e-9, mid.gain.toFixed(4));
  let okOld = true;
  for (const d of [-12, 0, 2, 5, 12]) {
    const r = beatGainForBalance(d, 0.78, false);
    if (!(r.desiredLu >= 1 && r.desiredLu <= 3 && r.gain >= 0.55 - 1e-9 && r.gain <= 0.95 + 1e-9)) okOld = false;
  }
  check("beat level legacy: 1..3 LU, 0.55-0.95", okOld);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll produce mix/master checks passed");
process.exit(failures ? 1 : 0);
