/**
 * Style profile smoke test — synthetic audio. Run: node --import tsx scripts/test-style-profile.mts
 */
import { buildStyleProfile, measureStyleFeatures, scoreAgainstProfile } from "../lib/ap-engine/profiles/style-profile";
import { refineFromProfile } from "../lib/ap-engine/production/profile-refine";
import { profileIdForGenre } from "../lib/ap-engine/profiles/style-loader";
import type { PcmStereo } from "../lib/ap-engine/types";

const SR = 44100;
let fails = 0;
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? `  (${d})` : ""}`); if (!ok) fails++; };
function song(vAmp: number, bAmp: number, mud = 0, seed = 3): { master: PcmStereo; vocal: PcmStereo; beat: PcmStereo } {
  const n = SR * 6, v = new Float32Array(n), b = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const noise = s / 0x7fffffff - 0.5;
    v[i] = vAmp * (0.6 + 0.4 * Math.sin((2 * Math.PI * 3 * i) / SR)) * Math.sin((2 * Math.PI * 330 * i) / SR);
    const t = (i % (SR / 2)) / SR;
    b[i] = bAmp * (Math.exp(-t * 20) * Math.sin(2 * Math.PI * 55 * t) + noise * 0.3 + mud * Math.sin((2 * Math.PI * 300 * i) / SR));
  }
  const m = new Float32Array(n);
  for (let i = 0; i < n; i++) m[i] = (v[i] + b[i]) * 0.8;
  const st = (x: Float32Array): PcmStereo => ({ left: x, right: new Float32Array(x), sampleRate: SR });
  return { master: st(m), vocal: st(v), beat: st(b) };
}

const refs = [song(0.2, 0.4, 0, 1), song(0.22, 0.38, 0, 2), song(0.18, 0.42, 0, 4)];
const profile = buildStyleProfile({ id: "test", genre: "test", provenance: "synthetic", features: refs.map((r) => measureStyleFeatures(r.master, r)) });
check("profile built from 3 refs", profile.sources === 3 && !!profile.vocalToBeatLu, `vocal-beat ${profile.vocalToBeatLu?.min}..${profile.vocalToBeatLu?.max} LU`);

const ref = song(0.2, 0.4, 0, 9);
const sRef = scoreAgainstProfile(measureStyleFeatures(ref.master, ref), profile);
check("a similar song scores close to the profile", sRef.distance < 3, `distance ${sRef.distance}`);

const off = song(0.03, 0.4, 0.6, 9);
const sOff = scoreAgainstProfile(measureStyleFeatures(off.master, off), profile);
check("buried, muddy mix is far from the profile", sOff.distance > sRef.distance, `distance ${sOff.distance}: ${sOff.deviations.map((d) => d.key).join(", ")}`);

const dec = { mix: { vocalGainDb: 0, beatGainDb: 0, vocalPan: 0, duckDb: 0, beatPresenceCutDb: 0 }, master: { eq: [], compressor: null, limiterCeilingDb: -1, targetLufs: -10.5, makeupDb: 3 } };
const r = refineFromProfile(dec, sOff);
check("refine applies at most 3 bounded changes", r.applied.length > 0 && r.applied.length <= 3, r.applied.join("; "));
check("refine steps never exceed 1.5 dB", Math.abs(r.mix.vocalGainDb) <= 1.5 && (r.master.eq as { gainDb?: number }[]).every((b) => Math.abs(b.gainDb ?? 0) <= 1.5));
check("buried vocal -> vocal gain goes up", r.mix.vocalGainDb > 0, `vocalGainDb ${r.mix.vocalGainDb}`);
check("genre mapping", profileIdForGenre("Afrobeats") === "afrobeats" && profileIdForGenre("R&B") === "rnb" && profileIdForGenre("Drill") === "trap" && profileIdForGenre("Jazz") === null);

console.log(fails ? `\n${fails} failed` : "\nAll style profile checks passed");
process.exit(fails ? 1 : 0);
