/**
 * Produce sound-quality quick wins — synthetic PCM, no network.
 * Run: npm run test:produce-quick-wins   (tsx scripts/test-produce-quick-wins.mts)
 *
 * Checks:
 *  (a) restoration level gain is capped so a sparse take's peak stays <= -1 dBFS
 *  (b) addEarlyReflections keeps >= 90% of the > 8 kHz energy of the dry signal
 *  (c) applySectionAutomation no longer creates an L/R difference on a mono signal
 */
import { runRestorationFrontEnd } from "../lib/ap-engine/restoration/front-end";
import { addEarlyReflections } from "../lib/ap-engine/production/musical-space";
import { applySectionAutomation } from "../lib/ap-engine/arrangement/apply-section-automation";
import type { VocalArrangementMap } from "../lib/ap-engine/arrangement/types";
import { applyBiquadInPlace, peakOf } from "../lib/ap-engine/dsp";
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

function energy(buf: Float32Array): number {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += (buf[i] || 0) * (buf[i] || 0);
  return s;
}

// (a) Sparse take: 10 s mostly silent with two short loud-ish phrases.
{
  const n = SR * 10;
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  const phrase = (start: number, len: number, amp: number) => {
    for (let i = 0; i < len && start + i < n; i++) {
      const t = i / SR;
      const env = Math.sin((Math.PI * i) / len);
      const v = amp * env * (Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 660 * t));
      l[start + i] = v;
      r[start + i] = v;
    }
  };
  phrase(Math.floor(SR * 2), Math.floor(SR * 0.6), 0.45);
  phrase(Math.floor(SR * 6), Math.floor(SR * 0.4), 0.5);
  // tiny noise floor well below -60 dBFS
  for (let i = 0; i < n; i++) {
    const nz = rand() * 0.0002;
    l[i] += nz;
    r[i] += nz;
  }
  const res = runRestorationFrontEnd({ left: l, right: r, sampleRate: SR });
  const pk = Math.max(peakOf(res.pcm.left), peakOf(res.pcm.right));
  const pkDb = 20 * Math.log10(Math.max(pk, 1e-12));
  check("restoration: peak <= -1 dBFS on sparse take", pkDb <= -1 + 0.05, `${pkDb.toFixed(2)} dBFS, gain ${res.report.levelGainDb} dB`);
}

// (b) Early reflections must not dull the dry signal (white noise, > 8 kHz energy).
{
  const n = SR * 2;
  const dry: PcmStereo = { left: new Float32Array(n), right: new Float32Array(n), sampleRate: SR };
  for (let i = 0; i < n; i++) {
    dry.left[i] = rand() * 0.5;
    dry.right[i] = rand() * 0.5;
  }
  const wet: PcmStereo = { left: new Float32Array(dry.left), right: new Float32Array(dry.right), sampleRate: SR };
  addEarlyReflections(wet, 18, 0.12);
  const hfDryL = new Float32Array(dry.left);
  const hfWetL = new Float32Array(wet.left);
  applyBiquadInPlace(hfDryL, "highpass", 8000, SR, 0, 0.7);
  applyBiquadInPlace(hfWetL, "highpass", 8000, SR, 0, 0.7);
  const ratio = energy(hfWetL) / Math.max(1e-12, energy(hfDryL));
  check("early reflections: >= 90% of > 8 kHz energy kept", ratio >= 0.9, `ratio ${ratio.toFixed(3)}`);
}

// (c) Section automation keeps a mono signal mono (no cross-channel width / comb reverb).
{
  const n = SR * 4;
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = 0.3 * Math.sin((2 * Math.PI * 330 * i) / SR) + rand() * 0.05;
  const pcm: PcmStereo = { left: new Float32Array(mono), right: new Float32Array(mono), sampleRate: SR };
  const plan = {
    sections: [
      { type: "verse", startMs: 0, endMs: 2000, energy: 0.4, confidence: 0.8 },
      { type: "chorus", startMs: 2000, endMs: 4000, energy: 0.9, confidence: 0.8 },
    ],
    treatments: [
      { gainDb: -1, width: 0.3, reverb: 0.3, delay: 0.2, compression: 0.4, brightnessDb: 1, double: false, delayThrow: false },
      { gainDb: 1.5, width: 0.6, reverb: 0.4, delay: 0.3, compression: 0.5, brightnessDb: 2, double: true, delayThrow: true },
    ],
    phrases: [],
  } as unknown as VocalArrangementMap;
  applySectionAutomation(pcm, plan, { roleScale: 1, layerStartMs: 0, bpm: 100 });
  let maxDiff = 0;
  for (let i = 0; i < n; i++) maxDiff = Math.max(maxDiff, Math.abs(pcm.left[i]! - pcm.right[i]!));
  check("section automation: mono stays mono (L == R)", maxDiff < 1e-6, `max |L-R| ${maxDiff.toExponential(2)}`);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll produce quick-win checks passed");
process.exit(failures ? 1 : 0);
