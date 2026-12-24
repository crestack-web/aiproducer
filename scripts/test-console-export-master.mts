/**
 * Functional checks for the Console export mastering:
 * masterSessionPcm (client) must produce a standard-volume, true-peak-safe
 * master of the bounced mix PCM, and the exported WAV (encodeWavStereo)
 * must round-trip back to that PCM.
 * Run via tsx (no browser needed).
 */
import assert from "node:assert/strict";
import { masterSessionPcm } from "../lib/client/session-master";
import { encodeWavStereo } from "../lib/client/session-bounce";
import { measureIntegratedLufs, truePeakDbtp } from "../lib/ap-engine/master/lufs";
import { decodeWavStereo } from "../lib/audio/wav";
import type { PcmStereo } from "../lib/ap-engine/types";

const SR = 44100;

function testMix(sec = 2): PcmStereo {
  const n = SR * sec;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const beat = Math.sin(2 * Math.PI * (50 + 40 * Math.exp(-t * 20)) * t) * Math.exp(-t * 18);
    const swell = 0.85 + 0.15 * Math.sin(2 * Math.PI * 0.25 * t);
    const a = 0.2 * Math.sin(2 * Math.PI * 220 * t);
    const b = 0.2 * Math.sin(2 * Math.PI * 277.18 * t + 0.4);
    l[i] = swell * (a + 0.8 * b) + beat;
    r[i] = swell * (0.8 * a + b) + beat * 0.9;
  }
  return { left: l, right: r, sampleRate: SR };
}

async function main() {
  const input = testMix();
  const res = masterSessionPcm(input, { bpm: 120 });

  // 1. Length preserved (mastering processes in place, no truncation)
  assert.equal(res.pcm.left.length, input.left.length, "master length must match input");
  assert.equal(res.pcm.right.length, input.right.length, "master length must match input");
  assert.equal(res.pcm.sampleRate, input.sampleRate, "sample rate preserved");

  // 2. Standard volume: integrated LUFS lands on the resolved target (±1 LU)
  const target = res.targetLufs;
  const lufs = measureIntegratedLufs(res.pcm);
  assert.ok(
    Math.abs(lufs - target) <= 1,
    `integrated LUFS ${lufs.toFixed(2)} should be within ±1 LU of target ${target}`
  );

  // 3. True-peak safety: ceiling is -1.0 dBTP (assert ≤ -0.9)
  const tp = truePeakDbtp(res.pcm);
  assert.ok(tp <= -0.9, `true peak ${tp.toFixed(2)} dBTP must be ≤ -0.9`);

  // 4. Exported WAV (the file the Console export downloads) round-trips
  const blob = encodeWavStereo(res.pcm.left, res.pcm.right, res.pcm.sampleRate);
  const ab = new Uint8Array(await blob.arrayBuffer());
  const decoded = decodeWavStereo(ab);
  assert.equal(decoded.sampleRate, res.pcm.sampleRate, "decoded sample rate");
  assert.equal(decoded.left.length, res.pcm.left.length, "decoded frame count");
  let maxDiff = 0;
  for (let i = 0; i < decoded.left.length; i++) {
    maxDiff = Math.max(
      maxDiff,
      Math.abs(decoded.left[i] - res.pcm.left[i]),
      Math.abs(decoded.right[i] - res.pcm.right[i])
    );
  }
  // 16-bit quantization (0.5 LSB) + TPDF dither (±1 LSB, round 2) + decode scale.
  assert.ok(maxDiff <= 2.5 / 32768, `WAV round-trip drift ${maxDiff.toExponential(2)}`);

  console.log("test-console-export-master: ok");
  console.log(
    `target=${target.toFixed(1)} lufs=${lufs.toFixed(2)} tp=${tp.toFixed(2)} dBTP roundTripMaxDiff=${maxDiff.toExponential(2)}`
  );
}

void main();
