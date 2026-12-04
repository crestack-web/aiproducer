/**
 * Produce vocal bus upgrades — synthetic PCM, no network.
 * Run: npm run test:produce-vocal-bus   (tsx scripts/test-produce-vocal-bus.mts)
 *
 * Checks:
 *  (1) send/return space: the dry vocal keeps >= 95% of its > 8 kHz energy
 *      (bus returns are added, the dry is not filtered)
 *  (2) dynamic carve: 2.8 kHz beat energy drops >= 1.5 dB while a synthetic vocal is
 *      active and < 0.3 dB while it is silent
 *  (3) vocal ride narrows the level spread of a loud/quiet phrase pair by >= 3 dB
 */
import { applyVocalSpaceDry, applyVocalSpace } from "../lib/ap-engine/space/apply";
import { addSpaceBusReturns } from "../lib/ap-engine/space/bus";
import type { VocalSpaceDecision } from "../lib/ap-engine/space/decide";
import { planMusicalSpace } from "../lib/ap-engine/production/musical-space";
import { applyDynamicVocalCarve, bandpassInPlace } from "../lib/ap-engine/mix/dynamic-carve";
import { rideVocalShortTerm } from "../lib/ap-engine/production/lead-dynamics";
import { applyBiquadInPlace } from "../lib/ap-engine/dsp";
import type { PcmStereo } from "../lib/ap-engine/types";

const SR = 44100;
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

let seed = 123456789;
function rand(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff - 0.5;
}

function energy(buf: Float32Array, from = 0, to = buf.length): number {
  let s = 0;
  for (let i = Math.max(0, from); i < Math.min(buf.length, to); i++) s += (buf[i] || 0) * (buf[i] || 0);
  return s;
}

function hfEnergy(pcm: PcmStereo, n: number): number {
  const l = new Float32Array(pcm.left.subarray(0, n));
  const r = new Float32Array(pcm.right.subarray(0, n));
  for (const b of [l, r]) {
    applyBiquadInPlace(b, "highpass", 8000, SR, 0, 0.7);
    applyBiquadInPlace(b, "highpass", 8000, SR, 0, 0.7);
  }
  return energy(l) + energy(r);
}

// (1) Dry vocal through the send/return space path keeps its top end.
{
  const n = SR * 3;
  const dry: PcmStereo = { left: new Float32Array(n), right: new Float32Array(n), sampleRate: SR };
  for (let i = 0; i < n; i++) {
    const v = rand() * 0.4;
    dry.left[i] = v;
    dry.right[i] = v;
  }
  const decision: VocalSpaceDecision = {
    character: "intimate",
    plan: planMusicalSpace("lead", "verse", 100, null),
    automationGainDb: 0,
    duckDb: 1.5,
    duckMidFocus: 0.7,
    width: 0,
    reverbHpHz: 280,
    reverbLpHz: 5500,
    delayFeedback: 0.22,
    confidence: 0.8,
    notes: [],
  };
  const res = applyVocalSpaceDry(dry, decision);
  const ratio = hfEnergy(res.pcm, n) / Math.max(1e-12, hfEnergy(dry, n));
  check("space bus: dry keeps >= 95% of > 8 kHz energy", ratio >= 0.95, `ratio ${ratio.toFixed(3)}`);

  // Returns are added on top of the dry; the dry component itself is unchanged.
  const bus: PcmStereo = {
    left: new Float32Array(res.pcm.left),
    right: new Float32Array(res.pcm.right),
    sampleRate: SR,
  };
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.5 * (res.pcm.left[i]! + res.pcm.right[i]!);
  const plate = new Float32Array(n);
  const hall = new Float32Array(n);
  const delay = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    plate[i] = mono[i]! * Math.max(0.05, res.sends.plate);
    hall[i] = mono[i]! * Math.max(0.02, res.sends.hall);
    delay[i] = mono[i]! * Math.max(0.02, res.sends.delay);
  }
  const rep = addSpaceBusReturns(bus, { plate, hall, delay }, { bpm: 100, delayMs: 300 });
  let retE = 0;
  let finite = true;
  for (let i = 0; i < n; i++) {
    const dl = bus.left[i]! - res.pcm.left[i]!;
    const dr = bus.right[i]! - res.pcm.right[i]!;
    if (!Number.isFinite(dl) || !Number.isFinite(dr)) finite = false;
    retE += dl * dl + dr * dr;
  }
  check(
    "space bus: plate/hall/delay returns render (wet only, finite)",
    finite && retE > 0 && rep.plate && rep.hall && rep.delay && rep.errors.length === 0,
    `return energy ${retE.toExponential(2)}, errors ${rep.errors.length}`
  );

  // Informational: the legacy path's whole-signal filtering loses top end.
  const legacy = applyVocalSpace(dry, decision);
  const legacyRatio = hfEnergy(legacy.pcm, n) / Math.max(1e-12, hfEnergy(dry, n));
  console.log(`INFO  legacy space path > 8 kHz ratio ${legacyRatio.toFixed(3)}`);
}

// (2) Dynamic carve: 2.8 kHz dip only while the vocal is active.
{
  const n = SR * 6;
  const beat: PcmStereo = { left: new Float32Array(n), right: new Float32Array(n), sampleRate: SR };
  for (let i = 0; i < n; i++) {
    beat.left[i] = rand() * 0.4;
    beat.right[i] = rand() * 0.4;
  }
  const orig: PcmStereo = {
    left: new Float32Array(beat.left),
    right: new Float32Array(beat.right),
    sampleRate: SR,
  };
  const key = new Float32Array(n);
  for (let i = Math.floor(SR * 1); i < Math.floor(SR * 3); i++) {
    key[i] = Math.abs(0.3 * Math.sin((2 * Math.PI * 300 * i) / SR));
  }
  const rep = applyDynamicVocalCarve(beat, key, {});
  const band = (pcm: PcmStereo, a: number, b: number) => {
    const l = new Float32Array(pcm.left);
    const r = new Float32Array(pcm.right);
    bandpassInPlace(l, 2800, SR, 2);
    bandpassInPlace(r, 2800, SR, 2);
    return energy(l, a, b) + energy(r, a, b);
  };
  const aA = Math.floor(SR * 1.3);
  const aB = Math.floor(SR * 2.9);
  const sA = Math.floor(SR * 4.0);
  const sB = Math.floor(SR * 5.9);
  const activeDb = 10 * Math.log10(band(orig, aA, aB) / Math.max(1e-12, band(beat, aA, aB)));
  const silentDb = 10 * Math.log10(band(orig, sA, sB) / Math.max(1e-12, band(beat, sA, sB)));
  check("dynamic carve: >= 1.5 dB at 2.8 kHz while vocal active", activeDb >= 1.5, `${activeDb.toFixed(2)} dB, max ${rep.maxPresenceDipDb} dB`);
  check("dynamic carve: < 0.3 dB at 2.8 kHz while vocal silent", Math.abs(silentDb) < 0.3, `${silentDb.toFixed(3)} dB`);
}

// (3) Vocal ride narrows a loud/quiet phrase spread.
{
  const n = SR * 4;
  const pcm: PcmStereo = { left: new Float32Array(n), right: new Float32Array(n), sampleRate: SR };
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const amp = t < 2 ? 0.4 : 0.1;
    const v = amp * (Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 660 * t));
    pcm.left[i] = v;
    pcm.right[i] = v;
  }
  const levelDb = (p: PcmStereo, a: number, b: number) =>
    10 * Math.log10(energy(p.left, a, b) / Math.max(1, b - a) + 1e-20);
  const lA = Math.floor(SR * 0.5);
  const lB = Math.floor(SR * 1.5);
  const qA = Math.floor(SR * 2.5);
  const qB = Math.floor(SR * 3.5);
  const before = levelDb(pcm, lA, lB) - levelDb(pcm, qA, qB);
  const ride = rideVocalShortTerm(pcm, { windowMs: 300, maxDb: 6, rampMs: 80, strength: 0.8 });
  const after = levelDb(ride.pcm, lA, lB) - levelDb(ride.pcm, qA, qB);
  check(
    "vocal ride: loud/quiet spread narrowed by >= 3 dB",
    before - after >= 3,
    `spread ${before.toFixed(2)} -> ${after.toFixed(2)} dB, ride ${ride.minDb.toFixed(1)}..${ride.maxDb.toFixed(1)} dB`
  );
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll produce vocal-bus checks passed");
process.exit(failures ? 1 : 0);
