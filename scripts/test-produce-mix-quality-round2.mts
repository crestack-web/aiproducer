/**
 * Produce mix-quality round-2 regression checks (2026-12-24 audit batch 2).
 * Run: npm run test:produce-mix-quality-round2
 */
import { applyDynamicVocalCarve } from "../lib/ap-engine/mix/dynamic-carve";
import {
  addSpaceBusReturns,
  applySectionSpaceEnvelope,
} from "../lib/ap-engine/space/bus";
import { estimateKeyFromBeat } from "../lib/ap-engine/fullness/key-detect";
import { resolveKeyWithBeatHint } from "../lib/ap-engine/pitch/scale";
import { polishTiming } from "../lib/ap-engine/pitch/timing";
import { resolveGenreProfile } from "../lib/ap-engine/profiles/genre-profiles";
import { monoLowEnd } from "../lib/ap-engine/master/agent-core";
import { isQcImprovement, qcStateScore } from "../lib/ap-engine/qc/act";
import { encodeWavStereo } from "../lib/client/session-bounce";
import { rmsOf } from "../lib/ap-engine/dsp";
import type { PcmStereo } from "../lib/ap-engine/types";

let fails = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) fails++;
}
const SR = 44100;
function stereo(sec: number, fn: (t: number) => [number, number]): PcmStereo {
  const n = Math.floor(SR * sec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [l, r] = fn(i / SR);
    left[i] = l;
    right[i] = r;
  }
  return { left, right, sampleRate: SR };
}
let seed = 11;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff * 2 - 1;
};

// 1. Carve: mid band (~1050 Hz) now dips under a loud vocal key; silent key untouched.
{
  const beat = stereo(3, (t) => {
    const v = Math.sin(2 * Math.PI * 1050 * t) * 0.4;
    return [v, v];
  });
  const before = rmsOf(beat.left.subarray(SR, 2 * SR));
  const key = new Float32Array(beat.left.length).fill(0.5);
  const rep = applyDynamicVocalCarve(beat, key, { presenceMaxDb: 2, chorusPresenceMaxDb: 2.5 });
  const dipDb = 20 * Math.log10(rmsOf(beat.left.subarray(SR, 2 * SR)) / before);
  check("carve mid band dips at 1050 Hz", dipDb < -1.2, `${dipDb.toFixed(2)} dB, report ${rep.maxMidDipDb}`);
  const quiet = stereo(1, (t) => {
    const v = Math.sin(2 * Math.PI * 1050 * t) * 0.4;
    return [v, v];
  });
  const qBefore = rmsOf(quiet.left);
  applyDynamicVocalCarve(quiet, new Float32Array(quiet.left.length), {});
  check("carve silent key leaves beat untouched", Math.abs(rmsOf(quiet.left) - qBefore) < 1e-6);
}

// 2. Section space envelope: chorus sends scaled up vs verse.
{
  const n = SR * 16;
  const plate = new Float32Array(n).fill(0.1);
  const delay = new Float32Array(n).fill(0.1);
  const diag = applySectionSpaceEnvelope(
    { plate, hall: null, delay },
    [
      { startMs: 0, endMs: 8000 },
      { startMs: 8000, endMs: 16000 },
    ],
    [
      { reverb: 0.14, delay: 0.03 },
      { reverb: 0.34, delay: 0.11 },
    ],
    SR
  );
  const verse = plate[Math.floor(SR * 4)];
  const chorus = plate[Math.floor(SR * 12)];
  check(
    "section space: chorus reverb send > verse",
    chorus > verse * 1.3,
    `verse ${verse.toFixed(3)} chorus ${chorus.toFixed(3)} diag ${JSON.stringify(diag)}`
  );
}

// 3. Space returns duck under the dry vocal, bloom in gaps.
{
  const dry = stereo(6, (t) => {
    const on = t % 2 < 1.2;
    const v = on ? Math.sin(2 * Math.PI * 300 * t) * 0.35 : 0;
    return [v, v];
  });
  const mkSend = () => {
    const s = new Float32Array(dry.left.length);
    for (let i = 0; i < s.length; i++) s[i] = dry.left[i] * 0.25;
    return s;
  };
  const wetRms = (bus: PcmStereo, a: number, b: number) => {
    let s = 0;
    const i0 = Math.floor(a * SR);
    const i1 = Math.floor(b * SR);
    for (let i = i0; i < i1; i++) {
      const d = bus.left[i] - dry.left[i];
      s += d * d;
    }
    return Math.sqrt(s / (i1 - i0));
  };
  process.env.AP_SPACE_DUCK = "0";
  const unducked: PcmStereo = { left: new Float32Array(dry.left), right: new Float32Array(dry.right), sampleRate: SR };
  addSpaceBusReturns(unducked, { plate: mkSend(), hall: null, delay: null }, { bpm: 100, delayMs: 300 });
  delete process.env.AP_SPACE_DUCK;
  const ducked: PcmStereo = { left: new Float32Array(dry.left), right: new Float32Array(dry.right), sampleRate: SR };
  const rep = addSpaceBusReturns(ducked, { plate: mkSend(), hall: null, delay: null }, { bpm: 100, delayMs: 300 });
  const phraseRatio = wetRms(ducked, 2.3, 3.1) / Math.max(wetRms(unducked, 2.3, 3.1), 1e-9);
  check("space return ducks under phrase", phraseRatio < 0.8, `ratio ${phraseRatio.toFixed(2)}, maxDuck ${rep.maxDuckDb} dB`);
}

// 4. Beat key: chord progressions resolve to the right root/mode.
{
  const N = { C: 130.81, D: 146.83, E: 164.81, F: 174.61, G: 196, A: 220, B: 246.94, Cs: 138.59, Ds: 155.56, Fs: 185, Gs: 207.65, As: 233.08 };
  const beat = (chords: number[][]) =>
    stereo(8, (t) => {
      const ch = chords[Math.floor(t / 2) % chords.length];
      let v = 0;
      for (const f of ch) v += Math.sin(2 * Math.PI * f * t) * 0.11 + Math.sin(4 * Math.PI * f * t) * 0.03;
      return [v, v];
    });
  const cMaj = estimateKeyFromBeat(beat([[N.C / 2, N.C, N.E, N.G], [N.A / 2, N.A, N.C, N.E], [N.F / 2, N.F, N.A, N.C * 2], [N.G / 2, N.G, N.B, N.D * 2]]));
  check("beat key C-Am-F-G = C major", cMaj.root === 0 && cMaj.mode === "major", JSON.stringify(cMaj));
  const aMin = estimateKeyFromBeat(beat([[N.A / 2, N.A, N.C, N.E], [N.D / 2, N.D, N.F, N.A], [N.E / 2, N.E, N.Gs, N.B], [N.A / 2, N.A, N.C, N.E]]));
  check("beat key Am-Dm-E-Am = A minor", aMin.root === 9 && aMin.mode === "minor", JSON.stringify(aMin));
  const fsMaj = estimateKeyFromBeat(beat([[N.Fs / 2, N.Fs, N.As, N.Cs * 2], [N.B / 2, N.B, N.Ds * 2, N.Fs * 2], [N.Cs / 2, N.Cs, N.F, N.Gs], [N.Fs / 2, N.Fs, N.As, N.Cs * 2]]));
  check("beat key F#-B-C#-F# = F# major", fsMaj.root === 6 && fsMaj.mode === "major", JSON.stringify(fsMaj));
  check("beat key confidence usable", cMaj.confidence === "high" || cMaj.confidence === "medium", cMaj.confidence);
}

// 5. Beat hint only rescues weak/chromatic vocal keys.
{
  const hint = { root: 0, scale: "major" as const, confidence: "high" as const };
  const weak = resolveKeyWithBeatHint({ vocalRoot: null, vocalScale: "chromatic", vocalConfidence: 0.1, beatKey: hint });
  check("beat hint rescues chromatic vocal", weak.source === "beat" && weak.root === 0);
  const strong = resolveKeyWithBeatHint({ vocalRoot: 9, vocalScale: "minor", vocalConfidence: 0.9, beatKey: hint });
  check("confident vocal key not overridden", strong.source === "vocal" && strong.root === 9);
  const lowBeat = resolveKeyWithBeatHint({
    vocalRoot: null,
    vocalScale: "chromatic",
    vocalConfidence: 0.1,
    beatKey: { root: 0, scale: "major", confidence: "none" },
  });
  check("low-confidence beat hint ignored", lowBeat.source === "vocal");
}

// 6. Double timing alignment: +25 ms double pulled back; harmony/noise untouched.
{
  const phrase = (t: number) => {
    const ph = t % 1;
    return ph < 0.5 ? Math.sin(2 * Math.PI * 220 * t) * 0.4 * Math.sin((Math.PI * ph) / 0.5) : 0;
  };
  const lead = stereo(4, (t) => [phrase(t), phrase(t)]);
  const dbl = stereo(4, (t) => [phrase(t - 0.025), phrase(t - 0.025)]);
  const r = polishTiming({ layer: dbl, leadReference: lead, role: "double", tightness: 0.65 });
  check("double +25 ms aligned back", r.shiftMs < -18 && r.shiftMs > -30, `shift ${r.shiftMs.toFixed(1)} ms`);
  const harm = polishTiming({ layer: dbl, leadReference: lead, role: "harmony_mid", tightness: 0.65 });
  check("harmony timing untouched (organic stack)", harm.shiftMs === 0);
  const noise = stereo(4, () => [rnd() * 0.3, rnd() * 0.3]);
  const rn = polishTiming({ layer: noise, leadReference: lead, role: "double", tightness: 0.65 });
  check("unrelated double not shifted", rn.shiftMs === 0, `shift ${rn.shiftMs.toFixed(1)} ms`);
  const aligned = polishTiming({ layer: lead, leadReference: lead, role: "double", tightness: 0.65 });
  check("already-aligned double not shifted", Math.abs(aligned.shiftMs) < 4, `shift ${aligned.shiftMs.toFixed(1)} ms`);
}

// 7. Genre resolver: no substring traps, AP-adjacent genres mapped.
{
  check("genre worship -> ballad (not hip-hop)", resolveGenreProfile("worship").id === "ballad");
  check("genre afro -> afrobeats", resolveGenreProfile("afro").id === "afrobeats");
  check("genre dancehall -> afrobeats", resolveGenreProfile("dancehall").id === "afrobeats");
  check("genre drill -> trap", resolveGenreProfile("drill").id === "trap");
  check("genre gospel -> ballad", resolveGenreProfile("gospel").id === "ballad");
  check("genre hip hop -> hiphop", resolveGenreProfile("hip hop").id === "hiphop");
}

// 8. Low-end mono: anti-phase sub becomes mono, stereo top preserved.
{
  const sub = stereo(2, (t) => [Math.sin(2 * Math.PI * 50 * t) * 0.5, -Math.sin(2 * Math.PI * 50 * t) * 0.5]);
  monoLowEnd(sub);
  let maxDiff = 0;
  for (let i = SR / 2; i < SR * 1.5; i++) maxDiff = Math.max(maxDiff, Math.abs(sub.left[i] - sub.right[i]));
  check("mono low end: 50 Hz anti-phase -> L=R", maxDiff < 0.04, `max |L-R| ${maxDiff.toFixed(4)}`);
  const top = stereo(2, (t) => [Math.sin(2 * Math.PI * 1000 * t) * 0.5, -Math.sin(2 * Math.PI * 1000 * t) * 0.5]);
  monoLowEnd(top);
  const sideRms = rmsOf(Float32Array.from(top.left.subarray(SR), (v, i) => v - top.right[SR + i]));
  check("mono low end: 1 kHz stereo preserved", sideRms > 0.3, `side rms ${sideRms.toFixed(3)}`);
}

// 9. QC re-master acceptance requires measurable improvement.
{
  const before = { balanceLu: -4, mixClipRatio: 0, loudnessLufs: -9.2, truePeakDb: -1.1 };
  const better = { balanceLu: 0.5, mixClipRatio: 0, loudnessLufs: -9.1, truePeakDb: -1.1 };
  const worse = { balanceLu: 0.5, mixClipRatio: 0.01, loudnessLufs: -12, truePeakDb: -0.2 };
  check("QC improvement accepted", isQcImprovement(before, better, -9));
  check("QC worse re-master rejected", !isQcImprovement(before, worse, -9),
    `score ${qcStateScore(before, -9)} -> ${qcStateScore(worse, -9)}`);
}

// 10. Console bounce 16-bit encode is TPDF-dithered (silence -> ±1 LSB noise, not zeros).
{
  const blob = encodeWavStereo(new Float32Array(SR), new Float32Array(SR), SR);
  const buf = Buffer.from(await blob.arrayBuffer());
  let nonzero = 0;
  let maxAbs = 0;
  for (let o = 44; o + 1 < buf.length; o += 2) {
    const v = buf.readInt16LE(o);
    if (v !== 0) nonzero++;
    maxAbs = Math.max(maxAbs, Math.abs(v));
  }
  check("bounce dither: silence carries ±1 LSB TPDF", nonzero > SR * 0.2 && maxAbs <= 1,
    `nonzero ${nonzero}, maxAbs ${maxAbs}`);
}

console.log(fails ? `\n${fails} check(s) failed` : "\nAll produce mix-quality round-2 checks passed");
process.exit(fails ? 1 : 0);
