/**
 * Export parity: every audio-out path that presents a finished song must
 * master like Produce (shared master bus), not a parallel approximation.
 *
 * Covers:
 * - Console export (masterSessionPcm) at genre LUFS targets: afro -9,
 *   R&B/gospel -10, acoustic/worship -11 — before, genre never arrived and
 *   every export mastered to the R&B -10 default.
 * - True-peak ceiling -1.0 dBTP, no clipping, head/tail fades ~0.
 * - Trailing dead-air trim (export bounce pads seconds of silence).
 * - 24-bit Console export WAV round-trip (Produce master is 24-bit).
 * - Tweak re-render loudness-matches the original master + TP ceiling.
 * - exportWav defaults to 24-bit (tweak/full-engine master downgrade fix).
 * Run via tsx (no browser needed).
 */
import assert from "node:assert/strict";
import { masterSessionPcm } from "../lib/client/session-master";
import { encodeWavStereo } from "../lib/client/session-bounce";
import { applyMasterBus } from "../lib/ap-engine/master/master-bus";
import { measureIntegratedLufs, truePeakDbtp } from "../lib/ap-engine/master/lufs";
import { applyAdjustmentsToMaster } from "../lib/ap-engine/tweak/partial-render";
import { exportWav } from "../lib/ap-engine/render/export-wav-mp3";
import { decodeWavStereo, parseWavHeader } from "../lib/audio/wav";
import type { PcmStereo } from "../lib/ap-engine/types";

const SR = 44100;
let seed = 1234567;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

/** Beat + vocal-like phrases, stereo, a few seconds. */
function testMix(sec = 6): PcmStereo {
  const n = SR * sec;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const beatPhase = t % 0.5;
    const kick = Math.sin(2 * Math.PI * (55 + 35 * Math.exp(-beatPhase * 30)) * t) *
      Math.exp(-beatPhase * 14) * 0.55;
    const hat = (rnd() * 2 - 1) * 0.05 * Math.exp(-((t % 0.25)) * 60);
    const phrase = t > 0.4 && t < sec - 0.6 ? 1 : 0;
    const vocal =
      phrase *
      (0.22 * Math.sin(2 * Math.PI * 262 * t) +
        0.1 * Math.sin(2 * Math.PI * 524 * t) +
        0.05 * Math.sin(2 * Math.PI * 1048 * t)) *
      (0.8 + 0.2 * Math.sin(2 * Math.PI * 2 * t));
    const pad = 0.08 * Math.sin(2 * Math.PI * 196 * t) + 0.06 * Math.sin(2 * Math.PI * 294 * t + 0.3);
    l[i] = kick + hat + vocal + pad;
    r[i] = kick * 0.95 + hat * 0.8 + vocal * 0.92 + pad * 1.05;
  }
  return { left: l, right: r, sampleRate: SR };
}

function peak(p: PcmStereo) {
  let m = 0;
  for (let i = 0; i < p.left.length; i++) {
    m = Math.max(m, Math.abs(p.left[i]), Math.abs(p.right[i]));
  }
  return m;
}

async function main() {
  const input = testMix();

  // 1. Genre targets reach Console export (explicit expected values, not
  //    the returned target — that self-reference hid the -10 default).
  const cases: [string, number][] = [
    ["afrobeats", -9],
    ["gospel", -10],
    ["worship", -11],
    ["acoustic", -11],
  ];
  for (const [genre, expected] of cases) {
    const res = masterSessionPcm(input, { bpm: 112, genre });
    assert.equal(res.targetLufs, expected, `${genre} export target`);
    const lufs = measureIntegratedLufs(res.pcm);
    assert.ok(
      Math.abs(lufs - expected) <= 1,
      `${genre} export LUFS ${lufs.toFixed(2)} within ±1 of ${expected}`
    );
    const tp = truePeakDbtp(res.pcm);
    assert.ok(tp <= -0.9, `${genre} export TP ${tp.toFixed(2)} ≤ -0.9 dBTP`);
    assert.ok(peak(res.pcm) <= 1, `${genre} export no clipping`);
    // Head/tail fades: first/last samples ~0 (no end click).
    assert.ok(Math.abs(res.pcm.left[0]) < 0.001, `${genre} head fade`);
    const last = res.pcm.left.length - 1;
    assert.ok(Math.abs(res.pcm.left[last]) < 0.001, `${genre} tail fade`);
    console.log(
      `export ${genre}: target=${expected} lufs=${lufs.toFixed(2)} tp=${tp.toFixed(2)}`
    );
  }

  // 2. Same PCM + genre through the shared bus directly == Console export
  //    (single source of truth, Produce and export cannot drift).
  const viaExport = masterSessionPcm(input, { bpm: 112, genre: "afrobeats" });
  const viaBus = applyMasterBus(input, { bpm: 112, genre: "afrobeats" });
  assert.equal(viaExport.pcm.left.length, viaBus.pcm.left.length);
  let maxDiff = 0;
  for (let i = 0; i < viaBus.pcm.left.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(viaExport.pcm.left[i] - viaBus.pcm.left[i]));
  }
  assert.equal(maxDiff, 0, "Console export must be the shared master bus, bit-identical");

  // 3. Trailing dead air trimmed (bounce tail pad + scroll pad).
  const padded: PcmStereo = {
    left: new Float32Array(input.left.length + SR * 5),
    right: new Float32Array(input.right.length + SR * 5),
    sampleRate: SR,
  };
  padded.left.set(input.left);
  padded.right.set(input.right);
  const trimmed = masterSessionPcm(padded, { bpm: 112, genre: "afrobeats" });
  assert.ok(trimmed.trailingTrimMs > 1000, `trailing trim ${trimmed.trailingTrimMs}ms`);
  assert.ok(
    trimmed.pcm.left.length < padded.left.length - SR,
    "export must not end with seconds of dead air"
  );
  console.log(`trailing trim: ${trimmed.trailingTrimMs}ms removed`);

  // 4. 24-bit Console export WAV round-trips at 24-bit precision.
  const blob24 = encodeWavStereo(viaExport.pcm.left, viaExport.pcm.right, SR, 24);
  const bytes24 = new Uint8Array(await blob24.arrayBuffer());
  const header = parseWavHeader(bytes24);
  assert.equal(header?.bitsPerSample, 24, "export WAV must be 24-bit");
  const decoded = decodeWavStereo(bytes24);
  let drift = 0;
  for (let i = 0; i < decoded.left.length; i++) {
    drift = Math.max(drift, Math.abs(decoded.left[i] - viaExport.pcm.left[i]));
  }
  assert.ok(drift <= 2 / 8388608, `24-bit round-trip drift ${drift.toExponential(2)}`);
  console.log(`24-bit export round-trip drift=${drift.toExponential(2)}`);

  // 5. Tweak re-render: section gain must loudness-match the original
  //    master and respect the TP ceiling (it replaces the paid master).
  const master = viaExport.pcm;
  const beforeLufs = measureIntegratedLufs(master);
  const tweaked = applyAdjustmentsToMaster(master, [
    {
      sectionKey: "chorus",
      startMs: 1000,
      endMs: 4000,
      gainDb: 3,
      presenceDb: 1.5,
      reverbScale: 1,
    },
  ]);
  const afterLufs = measureIntegratedLufs(tweaked);
  assert.ok(
    Math.abs(afterLufs - beforeLufs) <= 0.6,
    `tweak LUFS ${afterLufs.toFixed(2)} should match original ${beforeLufs.toFixed(2)}`
  );
  assert.ok(truePeakDbtp(tweaked) <= -0.9, "tweak TP ceiling");
  assert.ok(Math.abs(tweaked.left[tweaked.left.length - 1]) < 0.001, "tweak tail fade");
  console.log(`tweak: lufs ${beforeLufs.toFixed(2)} -> ${afterLufs.toFixed(2)}`);

  // 6. exportWav default is 24-bit (tweak/full-engine paths).
  const wav = exportWav(master);
  assert.equal(parseWavHeader(wav)?.bitsPerSample, 24, "exportWav default 24-bit");
  const wav16 = exportWav(master, 16);
  assert.equal(parseWavHeader(wav16)?.bitsPerSample, 16, "exportWav explicit 16-bit");

  console.log("test-export-parity: ok");
}

void main();
