/**
 * Pure tests (no network) for beat-quality fixes:
 *  - ensureStereoWavForRoex keeps real stereo / bit depth
 *  - parseRange HTTP Range helper
 * Run: npm run test:beat-quality
 */
import assert from "node:assert/strict";
import { decodeWavStereo, ensureStereoWavForRoex, parseWavHeader } from "../lib/audio/wav";
import { contentRangeHeader, parseRange, unsatisfiedRangeHeader } from "../lib/http/range";

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    console.error(`FAIL - ${name}`);
    throw e;
  }
}

/** Build an integer PCM WAV with `channels` interleaved channels. */
function makeWav(
  channels: number,
  bits: 16 | 24,
  frames: number,
  sample: (ch: number, i: number) => number,
  sampleRate = 44100
): Buffer {
  const bytes = bits / 8;
  const blockAlign = channels * bytes;
  const dataSize = frames * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bits, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  let o = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const s = Math.max(-1, Math.min(1, sample(c, i)));
      if (bits === 16) buf.writeInt16LE(Math.round(s * 32767), o);
      else buf.writeIntLE(Math.round(s * 8388607), o, 3);
      o += bytes;
    }
  }
  return buf;
}

const FRAMES = 2000;
const sine = (f: number) => (i: number) => 0.5 * Math.sin((2 * Math.PI * f * i) / 44100);

// ---- ensureStereoWavForRoex ----

test("stereo 16-bit with L != R is returned byte-identical", () => {
  const l = sine(440);
  const r = sine(660);
  const wav = makeWav(2, 16, FRAMES, (c, i) => (c === 0 ? l(i) : r(i)));
  const out = ensureStereoWavForRoex(wav);
  assert.ok(out.equals(wav), "bytes changed");
});

test("stereo 24-bit is returned byte-identical", () => {
  const l = sine(220);
  const r = sine(330);
  const wav = makeWav(2, 24, FRAMES, (c, i) => (c === 0 ? l(i) : -r(i)));
  const out = ensureStereoWavForRoex(wav);
  assert.ok(out.equals(wav), "bytes changed");
  assert.equal(parseWavHeader(out)?.bitsPerSample, 24);
});

test("mono becomes stereo with L = R", () => {
  const m = sine(440);
  const wav = makeWav(1, 16, FRAMES, (_c, i) => m(i));
  const out = ensureStereoWavForRoex(wav);
  const info = parseWavHeader(out);
  assert.equal(info?.channels, 2);
  const st = decodeWavStereo(out);
  assert.equal(st.left.length, FRAMES);
  for (let i = 0; i < FRAMES; i++) assert.equal(st.left[i], st.right[i]);
  assert.ok(Math.abs(st.left[100] - m(100)) < 1e-3);
});

test("4-channel becomes stereo with distinct L/R (first two channels)", () => {
  const ch = [sine(200), sine(300), sine(400), sine(500)];
  const wav = makeWav(4, 16, FRAMES, (c, i) => ch[c]!(i));
  const out = ensureStereoWavForRoex(wav);
  const info = parseWavHeader(out);
  assert.equal(info?.channels, 2);
  assert.equal(info?.audioFormat, 1);
  const st = decodeWavStereo(out);
  assert.equal(st.left.length, FRAMES);
  let diff = 0;
  for (let i = 0; i < FRAMES; i++) diff += Math.abs(st.left[i] - st.right[i]);
  assert.ok(diff > 1, "L and R should differ");
  assert.ok(Math.abs(st.left[123] - ch[0]!(123)) < 1e-3);
  assert.ok(Math.abs(st.right[123] - ch[1]!(123)) < 1e-3);
});

test("non-WAV input is returned unchanged", () => {
  const notWav = Buffer.from("ID3 not really an mp3 but not a wav either");
  assert.ok(ensureStereoWavForRoex(notWav).equals(notWav));
});

// ---- parseRange ----

test("bytes=0-99 of 1000", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
});
test("bytes=100- of 1000", () => {
  assert.deepEqual(parseRange("bytes=100-", 1000), { start: 100, end: 999 });
});
test("bytes=-500 of 1000", () => {
  assert.deepEqual(parseRange("bytes=-500", 1000), { start: 500, end: 999 });
});
test("suffix larger than size clamps to 0", () => {
  assert.deepEqual(parseRange("bytes=-5000", 1000), { start: 0, end: 999 });
});
test("end beyond size clamps", () => {
  assert.deepEqual(parseRange("bytes=900-5000", 1000), { start: 900, end: 999 });
});
test("multi-range honours first", () => {
  assert.deepEqual(parseRange("bytes=0-9, 20-29", 1000), { start: 0, end: 9 });
});
test("invalid ranges -> null (416)", () => {
  assert.equal(parseRange("bytes=1000-", 1000), null);
  assert.equal(parseRange("bytes=50-10", 1000), null);
  assert.equal(parseRange("bytes=-0", 1000), null);
  assert.equal(parseRange("bytes=-", 1000), null);
  assert.equal(parseRange("items=0-10", 1000), null);
  assert.equal(parseRange("bytes=abc", 1000), null);
  assert.equal(parseRange(null, 1000), null);
  assert.equal(parseRange("bytes=0-10", 0), null);
});
test("header formatting", () => {
  assert.equal(contentRangeHeader({ start: 0, end: 99 }, 1000), "bytes 0-99/1000");
  assert.equal(unsatisfiedRangeHeader(1000), "bytes */1000");
});

console.log(`\n${passed} beat-quality tests passed`);
