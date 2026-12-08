/** Run: node scripts/test-choir-quality.mjs (requires installed TypeScript). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-choir-test-'));
try {
  for (const file of ['lib/ap-engine/dsp.ts', 'lib/ap-engine/mix/width.ts', 'lib/ap-engine/fullness/generate.ts', 'lib/choir/voice-presets.ts']) {
    const out = path.join(tmp, file.replace(/\.ts$/, '.js'));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText);
  }
  const { generateStack } = require(path.join(tmp, 'lib/ap-engine/fullness/generate.js'));
  const { resolveSectionSpecs } = require(path.join(tmp, 'lib/choir/voice-presets.js'));
  const sr = 44100;
  const left = Float32Array.from({length: sr * 2}, (_, i) => {
    const t = i / sr;
    return t < 0.1 || t > 1.8 ? 0 : 0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.08 * Math.sin(2 * Math.PI * 440 * t);
  });
  const original = new Float32Array(left);
  for (const mode of ['double', 'choir_light', 'choir_full', 'chorus_lift']) {
    const voices = generateStack({ lead: {left, right: new Float32Array(left), sampleRate: sr}, mode });
    assert.equal(voices.length, mode === 'double' ? 2 : mode === 'choir_full' ? 5 : 3);
    for (const voice of voices) {
      assert.equal(voice.pcm.left.length, left.length, 'duration must stay aligned');
      assert.deepEqual(voice.pcm.left, voice.pcm.right, 'each singer must survive mono fold-down unchanged');
      assert.ok(voice.pcm.left.every(Number.isFinite));
      assert.ok(Math.max(...voice.pcm.left.subarray(5000, 10000)) < 0.2, 'stack must stay below lead');
      assert.ok(voice.pcm.left.subarray(0, 4410).every(x => x === 0), 'no pre-echo');
      assert.equal(voice.pcm.left.at(-1), 0, 'tail must be click-free');
      // Zero crossings on a steady vowel: drift stays near unison, not a new note.
      let crossings = 0;
      for (let i = sr / 2; i < sr * 1.5; i++) if (voice.pcm.left[i - 1] <= 0 && voice.pcm.left[i] > 0) crossings++;
      assert.ok(Math.abs(crossings - 220) <= 2, 'no semitone shifts or cumulative timing drift');
    }
    const difference = voices[0].pcm.left.reduce((sum, x, i) => sum + Math.abs(x - voices[1].pcm.left[i]), 0);
    assert.ok(difference > 1, 'ensemble voices must not be identical copies');
    assert.deepEqual(left, original, 'original lead must stay untouched');
  }
  const antiPhase = generateStack({lead: {left, right: Float32Array.from(left, x => -x), sampleRate: sr}, mode: 'choir_light'});
  assert.ok(antiPhase[0].pcm.left.some(x => Math.abs(x) > 0.01), 'opposing stereo must not cancel the choir');
  for (const arrangement of ['light', 'medium', 'full', 'powerful']) for (const balance of ['male', 'female', 'mixed']) for (const harmonyIntensity of ['subtle', 'moderate', 'rich']) {
    const specs = resolveSectionSpecs({arrangement, balance, harmonyIntensity, style: 'pop'});
    assert.ok(specs.length >= 2);
    assert.ok(specs.every(s => s.pitchShift === 0), 'no chord-blind chromatic intervals');
  }
  console.log('PASS: all choir modes, mono compatibility, bounded pitch drift, lead preservation, silent onset, and 36 preset combinations.');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
