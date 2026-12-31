/**
 * Pure tests (no network, no provider) for the capture gate:
 * synthetic takes for every verdict + raw-mic settings + level-meter zones.
 * Run: npm run test:capture-gate
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  assessRawMicSettings,
  levelZone,
  meterFraction,
  scoreCaptureTake,
} from "../lib/audio/capture-gate";
import { buildMusicMicConstraints } from "../lib/audio/recording-engine";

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

const SR = 44100;
/** Deterministic pseudo-noise so fixtures are stable. */
function noiseGen(seed = 12345) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return (s / 2147483648) * 2 - 1;
  };
}

/**
 * Phrase-structured "singing": harmonic bursts (220 Hz + harmonics with a
 * little 7 kHz air) separated by gaps, over an optional noise bed.
 */
function makeTake(opts: {
  phraseAmp?: number;
  noiseAmp?: number;
  phrases?: number;
  phraseSec?: number;
  gapSec?: number;
  clip?: boolean;
  reverbTailAmp?: number;
  bleedAmp?: number;
  sampleRate?: number;
  airAmp?: number;
} = {}): { samples: Float32Array; sampleRate: number } {
  const sr = opts.sampleRate ?? SR;
  const phrases = opts.phrases ?? 4;
  const phraseSec = opts.phraseSec ?? 0.8;
  const gapSec = opts.gapSec ?? 0.6;
  const amp = opts.phraseAmp ?? 0.32;
  const totalSec = 0.4 + phrases * (phraseSec + gapSec);
  const out = new Float32Array(Math.round(totalSec * sr));
  const rnd = noiseGen();
  const noiseAmp = opts.noiseAmp ?? 0.0015; // ≈ −56 dBFS RMS bed
  for (let i = 0; i < out.length; i++) out[i] = rnd() * noiseAmp;

  for (let p = 0; p < phrases; p++) {
    const start = Math.round((0.4 + p * (phraseSec + gapSec)) * sr);
    const len = Math.round(phraseSec * sr);
    for (let i = 0; i < len && start + i < out.length; i++) {
      const t = i / sr;
      const env = Math.min(1, i / (0.03 * sr), (len - i) / (0.05 * sr));
      const f0 = 220 * (1 + 0.02 * Math.sin(2 * Math.PI * 5 * t));
      let v =
        Math.sin(2 * Math.PI * f0 * t) * 0.62 +
        Math.sin(2 * Math.PI * f0 * 2 * t) * 0.28 +
        Math.sin(2 * Math.PI * f0 * 3 * t) * 0.16 +
        Math.sin(2 * Math.PI * 7000 * t) * (opts.airAmp ?? 0.05);
      v *= amp * Math.max(0, env);
      if (opts.clip) v = Math.max(-1, Math.min(1, v * 4));
      out[start + i] += v;
    }
    if (opts.reverbTailAmp) {
      // Decaying echo of the phrase ringing into the gap.
      const tailLen = Math.round(0.55 * sr);
      for (let i = 0; i < tailLen && start + len + i < out.length; i++) {
        const t = i / sr;
        const decay = Math.exp(-t / 0.22);
        out[start + len + i] +=
          (Math.sin(2 * Math.PI * 220 * t) * 0.6 + Math.sin(2 * Math.PI * 440 * t) * 0.3) *
          amp *
          opts.reverbTailAmp *
          decay;
      }
    }
  }
  if (opts.bleedAmp) {
    // Kick-like low thumps on a 500 ms grid through the whole take.
    const period = Math.round(0.5 * sr);
    for (let base = 0; base < out.length; base += period) {
      const len = Math.round(0.18 * sr);
      for (let i = 0; i < len && base + i < out.length; i++) {
        const t = i / sr;
        out[base + i] += Math.sin(2 * Math.PI * 65 * t) * opts.bleedAmp * Math.exp(-t / 0.07);
      }
    }
  }
  return { samples: out, sampleRate: sr };
}

test("clean take in green zone → Good take", () => {
  const { samples, sampleRate } = makeTake();
  const r = scoreCaptureTake(samples, sampleRate);
  assert.equal(r.verdict, "good", JSON.stringify(r.metrics));
  assert.equal(r.title, "Good take");
  assert.equal(r.severity, "good");
  assert.equal(r.blocksProduce, false);
  assert.ok(r.metrics.peakDbfs != null && r.metrics.peakDbfs > -14 && r.metrics.peakDbfs < -4);
  assert.ok(r.metrics.snrDb != null && r.metrics.snrDb > 20, `snr ${r.metrics.snrDb}`);
});

test("clipped take → Too loud", () => {
  const { samples, sampleRate } = makeTake({ clip: true });
  const r = scoreCaptureTake(samples, sampleRate);
  assert.equal(r.verdict, "too_loud", JSON.stringify(r.metrics));
  assert.ok(r.metrics.clipping);
  assert.ok(r.issues.includes("clipping"));
});

test("quiet take → Too quiet with distance action", () => {
  const { samples, sampleRate } = makeTake({ phraseAmp: 0.035, noiseAmp: 0.0004 });
  const r = scoreCaptureTake(samples, sampleRate);
  assert.equal(r.verdict, "too_quiet", JSON.stringify(r.metrics));
  assert.match(r.action, /15–20 cm/);
});

test("silent take → Too quiet (silence)", () => {
  const r = scoreCaptureTake(new Float32Array(SR * 2), SR);
  assert.equal(r.verdict, "too_quiet");
  assert.ok(r.metrics.mostlySilent);
  assert.ok(r.issues.includes("silence"));
});

test("fan-noise bed → Too noisy (low SNR)", () => {
  const { samples, sampleRate } = makeTake({ noiseAmp: 0.085 });
  const r = scoreCaptureTake(samples, sampleRate);
  assert.equal(r.verdict, "too_noisy", JSON.stringify(r.metrics));
  assert.ok(r.metrics.snrDb != null && r.metrics.snrDb < 14, `snr ${r.metrics.snrDb}`);
});

test("reverb tail ringing into gaps → Too echoey", () => {
  const { samples, sampleRate } = makeTake({ reverbTailAmp: 0.55 });
  const r = scoreCaptureTake(samples, sampleRate);
  assert.equal(r.verdict, "too_echoey", JSON.stringify(r.metrics));
  assert.ok(r.metrics.echoey);
  assert.ok((r.metrics.reverbTailRatio ?? 0) > 0.15);
});

test("dry take is not flagged echoey", () => {
  const { samples, sampleRate } = makeTake();
  const r = scoreCaptureTake(samples, sampleRate);
  assert.equal(r.metrics.echoey, false, JSON.stringify(r.metrics));
});

test("beat bleed thumps in gaps → Too noisy, headphones action", () => {
  const { samples, sampleRate } = makeTake({ bleedAmp: 0.16 });
  const r = scoreCaptureTake(samples, sampleRate, { monitorSpeakers: true });
  assert.equal(r.verdict, "too_noisy", JSON.stringify(r.metrics));
  assert.ok(r.metrics.beatBleedLikely, `bleed ${r.metrics.beatBleedScore}`);
  assert.match(r.action, /[Hh]eadphones/);
});

test("clean take has low bleed score", () => {
  const { samples, sampleRate } = makeTake();
  const r = scoreCaptureTake(samples, sampleRate, { monitorSpeakers: true });
  assert.equal(r.metrics.beatBleedLikely, false, JSON.stringify(r.metrics));
});

test("narrowband 8 kHz capture → flagged bandwidth, muffled verdict", () => {
  const { samples, sampleRate } = makeTake({ sampleRate: 8000, airAmp: 0 });
  const r = scoreCaptureTake(samples, sampleRate);
  assert.ok(r.metrics.narrowBandwidth);
  assert.ok(r.issues.includes("narrow_bandwidth"));
  assert.equal(r.verdict, "too_noisy", JSON.stringify(r.metrics));
});

test("wall-to-wall singing reports snrDb null instead of inventing noise", () => {
  const { samples, sampleRate } = makeTake({ phrases: 6, phraseSec: 0.95, gapSec: 0.02 });
  const r = scoreCaptureTake(samples, sampleRate);
  assert.equal(r.metrics.snrDb, null, JSON.stringify(r.metrics));
  assert.notEqual(r.verdict, "too_noisy");
});

test("every verdict carries one action and never blocks produce", () => {
  const fixtures = [
    makeTake(),
    makeTake({ clip: true }),
    makeTake({ phraseAmp: 0.03, noiseAmp: 0.0004 }),
    makeTake({ noiseAmp: 0.085 }),
    makeTake({ reverbTailAmp: 0.55 }),
  ];
  for (const f of fixtures) {
    const r = scoreCaptureTake(f.samples, f.sampleRate);
    assert.ok(r.title.length > 0 && r.action.length > 10 && r.detail.length > 0);
    assert.equal(r.blocksProduce, false);
  }
});

test("raw-mic assessment: all off → raw, no warning", () => {
  const a = assessRawMicSettings({
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: 1,
    sampleRate: 48000,
  });
  assert.equal(a.raw, true);
  assert.equal(a.warning, null);
  assert.deepEqual(a.processingOn, []);
});

test("raw-mic assessment: processing kept on → warning naming it", () => {
  const a = assessRawMicSettings({
    echoCancellation: true,
    noiseSuppression: false,
    autoGainControl: true,
  });
  assert.equal(a.raw, false);
  assert.deepEqual(a.processingOn, ["echo cancellation", "auto gain"]);
  assert.match(a.warning || "", /call-style/);
});

test("raw-mic assessment: unreported (Safari) → unverified, no false warning", () => {
  const a = assessRawMicSettings({});
  assert.equal(a.unverified, true);
  assert.equal(a.warning, null);
  const b = assessRawMicSettings(null);
  assert.equal(b.unverified, true);
});

test("music constraints request raw mono in both monitor modes", () => {
  for (const headphones of [true, false]) {
    const c = buildMusicMicConstraints("", headphones) as Record<string, unknown>;
    assert.equal(c.echoCancellation, false);
    assert.equal(c.noiseSuppression, false);
    assert.equal(c.autoGainControl, false);
    assert.deepEqual(c.channelCount, { ideal: 1 });
  }
  const withDevice = buildMusicMicConstraints("mic-1", true) as Record<string, unknown>;
  assert.deepEqual(withDevice.deviceId, { exact: "mic-1" });
});

test("level meter zones: green is −12…−6 dBFS", () => {
  assert.equal(levelZone(-20), "quiet");
  assert.equal(levelZone(-12), "green");
  assert.equal(levelZone(-9), "green");
  assert.equal(levelZone(-6), "green");
  assert.equal(levelZone(-3), "hot");
  assert.equal(levelZone(-0.2), "clip");
  assert.equal(levelZone(-Infinity), "quiet");
  assert.ok(meterFraction(-48) === 0 && meterFraction(0) === 1);
  assert.ok(meterFraction(-12) > meterFraction(-24));
});

test("audio setup is an accessible, reopenable modal (not an inline section)", () => {
  const modal = fs.readFileSync("components/booth/audio-setup-modal.tsx", "utf8");
  const stage = fs.readFileSync("components/booth/booth-record-stage.tsx", "utf8");
  const session = fs.readFileSync("components/project-session-ui.tsx", "utf8");
  assert.match(modal, /role="dialog"/);
  assert.match(modal, /aria-modal="true"/);
  assert.match(modal, /Escape/);
  assert.match(modal, /Tab/); // focus trap
  assert.match(modal, /opener\?\.focus/); // focus restored
  assert.match(modal, /CaptureLevelMeter/);
  assert.match(modal, /assessRawMicSettings/);
  assert.match(modal, /buildMusicMicConstraints/);
  // Stage: reopen button only, no inline headphones/setup card.
  assert.match(stage, /onOpenAudioSetup/);
  assert.doesNotMatch(stage, /bx-headphones/);
  // Session: modal rendered, auto-open once, menu + stage reopen paths.
  assert.match(session, /<AudioSetupModal/);
  assert.match(session, /setupPromptPending/);
  assert.match(session, /label: "Audio setup"/);
  // Console: same modal, never an inline in-flow section splitting the page.
  const console_ = fs.readFileSync("components/producer-view.tsx", "utf8");
  assert.match(console_, /<AudioSetupModal/);
  assert.match(console_, /headphonesPromptForOutput\(selectedSpeakerId\)/);
  assert.match(console_, /writePreferredMicId\(id\)/);
  assert.match(console_, /writePreferredSpeakerId\(id\)/);
  assert.doesNotMatch(console_, /console-audio-setup-title/);
  assert.doesNotMatch(console_, /<MicInputPicker|<SpeakerOutputPicker/);
  // Modal carries its own styles so it renders as a sheet/card in the
  // Console, which does not load Booth's stylesheet.
  assert.match(modal, /import "\.\/booth\.css"/);
  const boothCss = fs.readFileSync("components/booth/booth.css", "utf8");
  assert.match(boothCss, /\.bx-modal-backdrop\{position:fixed/);
  assert.match(boothCss, /@keyframes bx-modal-sheet-up/);
});

console.log(`\n${passed} capture-gate tests passed`);
