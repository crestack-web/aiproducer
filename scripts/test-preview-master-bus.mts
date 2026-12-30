/**
 * Unit checks for the Console preview master bus (Move 5):
 * params mirror the Produce master, loudness makeup converges to the genre
 * target (matched A/B), peak cap / bounds / silence gate hold, and the
 * WebAudio graph wires Master/Raw correctly and cleans up on dispose.
 * Run via tsx with a mock AudioContext (no browser needed).
 */
import assert from "node:assert/strict";
import {
  approxLufsFromMeanSquares,
  createPreviewMasterBus,
  nextMakeupDb,
  previewMasterParams,
} from "../lib/audio/preview-master-bus";

// —— Params mirror Produce ——
assert.equal(previewMasterParams({ genre: "Afrobeats" }).targetLufs, -9);
assert.equal(previewMasterParams({ genre: "R&B" }).targetLufs, -10);
assert.equal(previewMasterParams({ genre: "acoustic ballad" }).targetLufs, -11);
assert.equal(previewMasterParams({ genre: null }).targetLufs, -9.5);
assert.equal(previewMasterParams({}).ceilingDb, -1);
assert.equal(previewMasterParams({}).limiter.thresholdDb, -1);
assert.equal(previewMasterParams({}).monoLowEndHz, 130);
assert.equal(previewMasterParams({}).highPassHz, 28);

const p = previewMasterParams({ genre: "Afrobeats", bpm: 112 });
assert.ok(p.glue.ratio > 1 && p.glue.ratio <= 1.4, "glue ratio capped like AP_GLUE_V2");
assert.ok(p.glue.attackMs >= 25 && p.glue.attackMs <= 40);
assert.ok(p.glue.releaseMs >= 160 && p.glue.releaseMs <= 280);
const presence = p.eq.find((b) => b.frequencyHz === 3000);
const air = p.eq.find((b) => b.type === "highshelf");
assert.ok(presence && presence.gainDb > 0.4 && presence.gainDb <= 0.8, "gentle presence (AP_TONE_V2)");
assert.ok(air && air.gainDb > 0.5 && air.gainDb <= 1.0, "bounded total air ~+0.9 dB");
assert.ok(p.eq.every((b) => Math.abs(b.gainDb) <= 1), "no blind large EQ moves");

// —— Loudness estimate ——
// Stereo sine amp 0.5: ms per channel 0.125, sum 0.25 → −0.691 − 6.02 ≈ −6.71
assert.ok(Math.abs(approxLufsFromMeanSquares(0.125, 0.125) - -6.71) < 0.02);
assert.equal(approxLufsFromMeanSquares(0, 0), -120);

// —— Makeup: step limit, convergence to matched loudness, bounds, peak cap ——
let makeup = p.initialMakeupDb;
const measured = -13.5; // raw preview mix (beat padded under vocals)
const first = nextMakeupDb({ currentDb: makeup, measuredInputLufs: measured, peakDb: -6, params: p });
assert.ok(first - makeup <= 0.5 + 1e-9, "makeup slews, never jumps");
for (let i = 0; i < 40; i++) {
  makeup = nextMakeupDb({ currentDb: makeup, measuredInputLufs: measured, peakDb: -6, params: p });
}
assert.ok(
  Math.abs(measured + makeup - p.targetLufs) <= 0.3,
  `matched loudness: ${measured}+${makeup.toFixed(2)} ≈ target ${p.targetLufs}`
);
// Silence holds; hot mix turns down but not below the floor.
assert.equal(nextMakeupDb({ currentDb: 3, measuredInputLufs: -70, peakDb: -60, params: p }), 3);
let hot = 2;
for (let i = 0; i < 40; i++) {
  hot = nextMakeupDb({ currentDb: hot, measuredInputLufs: -4, peakDb: -0.5, params: p });
}
assert.ok(hot >= p.minMakeupDb && hot < 0, "hot mix is turned down within bounds");
// Peak cap: quiet-but-peaky mix cannot demand unlimited makeup (GR cap 6 dB).
let peaky = 2;
for (let i = 0; i < 60; i++) {
  peaky = nextMakeupDb({ currentDb: peaky, measuredInputLufs: -22, peakDb: 0, params: p });
}
assert.ok(
  peaky <= p.ceilingDb + p.maxLimiterGrDb - 0 + 0.3,
  `peak-capped makeup ${peaky.toFixed(2)} respects limiter GR cap`
);
assert.ok(peaky <= p.maxMakeupDb);

// —— Graph wiring with a mock AudioContext ——
class MockParam {
  value: number;
  targets: number[] = [];
  constructor(v = 0) {
    this.value = v;
  }
  setTargetAtTime(v: number) {
    this.targets.push(v);
    this.value = v;
  }
  cancelScheduledValues() {}
  setValueAtTime(v: number) {
    this.value = v;
  }
}
class MockNode {
  kind: string;
  connections: Array<{ to: MockNode; out?: number; in?: number }> = [];
  disconnected = false;
  gain = new MockParam(1);
  frequency = new MockParam(440);
  Q = new MockParam(0.7);
  threshold = new MockParam(0);
  ratio = new MockParam(1);
  attack = new MockParam(0);
  release = new MockParam(0);
  knee = new MockParam(0);
  type = "";
  fftSize = 2048;
  smoothingTimeConstant = 0;
  amplitude = 0.1;
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(to: MockNode, out?: number, inp?: number) {
    this.connections.push({ to, out, in: inp });
    return to;
  }
  disconnect() {
    this.disconnected = true;
    this.connections = [];
  }
  getFloatTimeDomainData(buf: Float32Array) {
    for (let i = 0; i < buf.length; i++) {
      buf[i] = this.amplitude * Math.sin((2 * Math.PI * i) / 64);
    }
  }
}
class MockCtx {
  currentTime = 0;
  state = "running";
  sampleRate = 48000;
  destination = new MockNode("destination");
  nodes: MockNode[] = [];
  private make(kind: string) {
    const n = new MockNode(kind);
    this.nodes.push(n);
    return n;
  }
  createGain() {
    return this.make("gain");
  }
  createBiquadFilter() {
    return this.make("filter");
  }
  createDynamicsCompressor() {
    return this.make("compressor");
  }
  createChannelSplitter() {
    return this.make("splitter");
  }
  createChannelMerger() {
    return this.make("merger");
  }
  createAnalyser() {
    return this.make("analyser");
  }
}

const ctx = new MockCtx();
const bus = createPreviewMasterBus(ctx as unknown as AudioContext, {
  genre: "Afrobeats",
  bpm: 112,
});
const input = bus.input as unknown as MockNode;
// Input sums to: loudness tap, mono-low-end splitter, raw chain.
assert.ok(input.connections.length >= 3, "input feeds tap + master + raw");
assert.ok(
  ctx.nodes.filter((n) => n.connections.some((c) => c.to === ctx.destination)).length === 2,
  "exactly master-out and raw-out reach destination"
);
// Compressors: glue + master limiter + raw safety limiter.
const comps = ctx.nodes.filter((n) => n.kind === "compressor");
assert.equal(comps.length, 3);
assert.ok(comps.some((c) => Math.abs(c.threshold.value - -13) < 0.01), "glue threshold");
assert.equal(comps.filter((c) => c.threshold.value === -1 && c.ratio.value === 20).length, 2);
// Matched A/B: both makeup gains start identical.
const makeupLin = Math.pow(10, p.initialMakeupDb / 20);
const makeupGains = ctx.nodes.filter(
  (n) => n.kind === "gain" && Math.abs(n.gain.value - makeupLin) < 1e-6
);
assert.equal(makeupGains.length, 2, "raw and master share the same makeup gain");
// Default mode master: one out gain at 1, the other at 0.
assert.equal(bus.getMode(), "master");
bus.setMode("raw");
assert.equal(bus.getMode(), "raw");
bus.setMode("master");
assert.equal(bus.getMode(), "master");

// Loudness tracking moves makeup toward target for a quiet input, then stops.
const before = bus.getMakeupDb();
bus.startLoudnessTracking();
await new Promise((r) => setTimeout(r, 320));
bus.stopLoudnessTracking();
assert.ok(bus.getMakeupDb() > before, "quiet input raises makeup");
assert.ok(bus.getMakeupDb() - before <= 0.5 + 1e-9, "one tick = one bounded step");

// Dispose disconnects everything and is idempotent.
bus.dispose();
bus.dispose();
assert.ok(ctx.nodes.every((n) => n.disconnected), "all nodes disconnected on dispose");

console.log("preview-master-bus: all checks passed");
