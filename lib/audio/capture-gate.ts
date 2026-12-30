/**
 * Capture gate — score a vocal take BEFORE produce (Move 1, production-quality
 * roadmap 2026-12-30). Pure DSP over mono PCM: no provider calls, no credits,
 * no network. The verdict is guidance only — it never blocks Keep or Produce.
 *
 * Checks: clipping, peak level, estimated SNR / noise floor, silence,
 * bandwidth, reverb tail, and a beat-bleed heuristic (low-band energy +
 * periodicity in the gaps between phrases). One plain result with one
 * corrective action: Good take / Too noisy / Too echoey / Too loud / Too quiet.
 *
 * Heuristic limits (honest): there is no isolated beat reference in the mic
 * capture, so bleed is inferred, not proven; reverb tail is an envelope-decay
 * proxy, not an RT60 measurement; SNR needs quiet gaps — a take sung wall to
 * wall reports snrDb null instead of inventing a number.
 */

export type CaptureVerdict = "good" | "too_noisy" | "too_echoey" | "too_loud" | "too_quiet";

export type CaptureIssueCode =
  | "silence"
  | "clipping"
  | "hot_peak"
  | "quiet_peak"
  | "low_snr"
  | "high_noise_floor"
  | "beat_bleed"
  | "reverb_tail"
  | "narrow_bandwidth"
  | "call_processing";

export type CaptureGateMetrics = {
  durationSec: number;
  sampleRate: number;
  /** Highest sample, dBFS (null for an empty take). Green zone is −12…−6. */
  peakDbfs: number | null;
  clippedSampleRatio: number;
  clipping: boolean;
  /** Median RMS of active (sung) frames, dBFS. */
  vocalRmsDbfs: number | null;
  /** 10th-percentile frame RMS — the room between phrases, dBFS. */
  noiseFloorDbfs: number | null;
  /** vocal − noise floor. Null when there are no quiet gaps to measure. */
  snrDb: number | null;
  /** Share of frames with no singing (0..1). */
  silenceRatio: number;
  activeRatio: number;
  mostlySilent: boolean;
  /** Spectral centroid of sung frames (Hz) and energy share above 6 kHz. */
  spectralCentroidHz: number | null;
  highBandRatio: number | null;
  narrowBandwidth: boolean;
  /** Median post-phrase tail level relative to the phrase (0..1+). */
  reverbTailRatio: number | null;
  /** Median ms for the envelope to fall 20 dB after a phrase ends. */
  reverbDecayMs: number | null;
  echoey: boolean;
  /** 0..1 heuristic; null when there are no gaps to listen in. */
  beatBleedScore: number | null;
  beatBleedLikely: boolean;
};

export type CaptureGateResult = {
  verdict: CaptureVerdict;
  /** Plain headline: "Good take" / "Too noisy" / … */
  title: string;
  /** One corrective action, plain language. */
  action: string;
  /** One supporting sentence (what we heard). */
  detail: string;
  severity: "good" | "warn";
  issues: CaptureIssueCode[];
  metrics: CaptureGateMetrics;
  /** Always false: the gate warns, it never blocks produce or spends credits. */
  blocksProduce: false;
  method: "capture_gate_v1";
};

export type CaptureGateOptions = {
  /** Beat was playing out of a speaker while recording (raises bleed suspicion). */
  monitorSpeakers?: boolean;
  /** Browser kept call-style processing on (from track.getSettings()). */
  callProcessingOn?: boolean;
};

/** Live-meter green zone for peaks, dBFS. */
export const LEVEL_GREEN_ZONE_DBFS = { min: -12, max: -6 } as const;
export const LEVEL_METER_FLOOR_DBFS = -48;

export type LevelZone = "quiet" | "green" | "hot" | "clip";

/** Zone for a live peak reading. Green = loudest notes landing −12…−6 dBFS. */
export function levelZone(peakDbfs: number): LevelZone {
  if (!Number.isFinite(peakDbfs) || peakDbfs < LEVEL_GREEN_ZONE_DBFS.min) return "quiet";
  if (peakDbfs <= LEVEL_GREEN_ZONE_DBFS.max) return "green";
  if (peakDbfs < -1) return "hot";
  return "clip";
}

/** Map a dBFS reading onto a 0..1 meter width (floor −48 dBFS). */
export function meterFraction(dbfs: number): number {
  if (!Number.isFinite(dbfs)) return 0;
  const f = (dbfs - LEVEL_METER_FLOOR_DBFS) / -LEVEL_METER_FLOOR_DBFS;
  return Math.max(0, Math.min(1, f));
}

export function levelZoneLabel(zone: LevelZone): string {
  switch (zone) {
    case "green":
      return "Good level";
    case "hot":
      return "A bit loud — back off slightly";
    case "clip":
      return "Too loud — move back";
    default:
      return "Too quiet — move closer";
  }
}

/* ------------------------------------------------------------------ */
/* Raw-mic verification (requested constraints vs track.getSettings()) */
/* ------------------------------------------------------------------ */

export type RawMicSettings = {
  echoCancellation?: boolean | null;
  noiseSuppression?: boolean | null;
  autoGainControl?: boolean | null;
  channelCount?: number | null;
  sampleRate?: number | null;
};

export type RawMicAssessment = {
  /** True only when the browser confirms all three processors are off. */
  raw: boolean;
  /** True when the browser reported none of the three (cannot verify). */
  unverified: boolean;
  /** Names of processors the browser kept ON despite the raw request. */
  processingOn: string[];
  /** Plain-language warning for the artist, or null when raw/unverified. */
  warning: string | null;
  effective: Required<RawMicSettings>;
};

/**
 * Judge what the browser actually granted. We always request
 * echoCancellation/noiseSuppression/autoGainControl: false (mono); some
 * browsers/OS routes ignore that and keep call-style processing, which ducks
 * sustained singing and pumps gain. Missing fields (Safari) are "unverified",
 * never treated as a failure.
 */
export function assessRawMicSettings(settings: RawMicSettings | null | undefined): RawMicAssessment {
  const s = settings || {};
  const effective: Required<RawMicSettings> = {
    echoCancellation: typeof s.echoCancellation === "boolean" ? s.echoCancellation : null,
    noiseSuppression: typeof s.noiseSuppression === "boolean" ? s.noiseSuppression : null,
    autoGainControl: typeof s.autoGainControl === "boolean" ? s.autoGainControl : null,
    channelCount: typeof s.channelCount === "number" ? s.channelCount : null,
    sampleRate: typeof s.sampleRate === "number" ? s.sampleRate : null,
  };
  const named: [string, boolean | null][] = [
    ["echo cancellation", effective.echoCancellation],
    ["noise suppression", effective.noiseSuppression],
    ["auto gain", effective.autoGainControl],
  ];
  const processingOn = named.filter(([, v]) => v === true).map(([n]) => n);
  const reported = named.filter(([, v]) => v !== null).length;
  const unverified = reported === 0;
  const raw = reported > 0 && processingOn.length === 0;
  const warning = processingOn.length
    ? `Your browser kept call-style mic processing on (${processingOn.join(", ")}). ` +
      "It can duck long notes and pump the volume. Headphones and a fresh recording usually help; " +
      "you can still keep this take."
    : null;
  return { raw, unverified, processingOn, warning, effective };
}

/* ------------------------------------------------------------------ */
/* Scoring                                                             */
/* ------------------------------------------------------------------ */

const FRAME_SEC = 0.025;
const CLIP_SAMPLE = 0.988;
const FFT_SIZE = 2048;

function dbfs(linear: number): number {
  return 20 * Math.log10(Math.max(linear, 1e-9));
}

function percentile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
  return sorted[i];
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Iterative radix-2 FFT magnitude spectrum (power) of a Hann-windowed frame. */
function framePowerSpectrum(samples: Float32Array, start: number): Float64Array {
  const n = FFT_SIZE;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = start + i < samples.length ? samples[start + i] : 0;
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    re[i] = v * w;
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cwr - im[i + k + len / 2] * cwi;
        const vi = re[i + k + len / 2] * cwi + im[i + k + len / 2] * cwr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  const power = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
  return power;
}

type SpectralStats = {
  centroidHz: number | null;
  highBandRatio: number | null;
  /** Energy share below 180 Hz (kick/bass proxy) for the given frames. */
  lowBandRatio: number | null;
};

/** Average spectrum over up to `maxFrames` evenly-spaced frame starts. */
function spectralStats(
  samples: Float32Array,
  sampleRate: number,
  frameStarts: number[],
  maxFrames: number
): SpectralStats {
  if (!frameStarts.length) return { centroidHz: null, highBandRatio: null, lowBandRatio: null };
  const step = Math.max(1, Math.floor(frameStarts.length / maxFrames));
  const acc = new Float64Array(FFT_SIZE / 2);
  let used = 0;
  for (let i = 0; i < frameStarts.length && used < maxFrames; i += step) {
    const p = framePowerSpectrum(samples, frameStarts[i]);
    for (let b = 0; b < acc.length; b++) acc[b] += p[b];
    used++;
  }
  let total = 0;
  let weighted = 0;
  let high = 0;
  let low = 0;
  const binHz = sampleRate / FFT_SIZE;
  for (let b = 1; b < acc.length; b++) {
    const f = b * binHz;
    total += acc[b];
    weighted += f * acc[b];
    if (f >= 6000) high += acc[b];
    if (f < 180) low += acc[b];
  }
  if (total <= 0) return { centroidHz: null, highBandRatio: null, lowBandRatio: null };
  return {
    centroidHz: Math.round(weighted / total),
    highBandRatio: high / total,
    lowBandRatio: low / total,
  };
}

/** Normalized autocorrelation peak of the gap envelope at beat-like lags. */
function gapPeriodicity(gapRms: number[]): number {
  if (gapRms.length < 24) return 0;
  const mean = gapRms.reduce((a, b) => a + b, 0) / gapRms.length;
  const centered = gapRms.map((v) => v - mean);
  let energy = 0;
  for (const v of centered) energy += v * v;
  if (energy <= 1e-12) return 0;
  let best = 0;
  // 25 ms frames → lags 12..40 = 300 ms..1 s (60–200 BPM quarter notes)
  for (let lag = 12; lag <= 40 && lag < centered.length; lag++) {
    let corr = 0;
    for (let i = 0; i + lag < centered.length; i++) corr += centered[i] * centered[i + lag];
    best = Math.max(best, corr / energy);
  }
  return Math.max(0, Math.min(1, best));
}

export function scoreCaptureTake(
  samples: Float32Array,
  sampleRate: number,
  opts: CaptureGateOptions = {}
): CaptureGateResult {
  const sr = sampleRate > 0 ? sampleRate : 44100;
  const durationSec = samples.length / sr;

  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    if (a >= CLIP_SAMPLE) clipped++;
  }
  const peakDbfs = samples.length ? Math.round(dbfs(peak) * 10) / 10 : null;
  const clippedSampleRatio = samples.length ? clipped / samples.length : 0;
  const clipping = clippedSampleRatio > 0.0005 || (peak >= 0.999 && clipped > 24);

  const frameSamples = Math.max(64, Math.round(sr * FRAME_SEC));
  const frameCount = Math.floor(samples.length / frameSamples);
  const frameRms: number[] = new Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    let sum = 0;
    const start = f * frameSamples;
    for (let i = 0; i < frameSamples; i++) {
      const v = samples[start + i];
      sum += v * v;
    }
    frameRms[f] = Math.sqrt(sum / frameSamples);
  }
  const sortedRms = [...frameRms].sort((a, b) => a - b);
  const noiseFloor = frameCount ? percentile(sortedRms, 0.1) : 0;
  const noiseFloorDbfs = frameCount ? Math.round(dbfs(noiseFloor) * 10) / 10 : null;

  // Sung frames sit clearly above the room; floor guards a silent take where
  // noise+12 dB would still be silence. The loud-frame cap keeps singing
  // detectable when the room is so loud that noise+12 dB sits above the voice
  // (that take is "too noisy", not silent).
  const loudFrame = frameCount ? percentile(sortedRms, 0.9) : 0;
  const activeThresh = Math.max(
    Math.pow(10, -48 / 20),
    Math.min(noiseFloor * 4, loudFrame / 2.5)
  );
  const active: boolean[] = frameRms.map((r) => r >= activeThresh);
  const activeCount = active.filter(Boolean).length;
  const activeRatio = frameCount ? activeCount / frameCount : 0;
  const silenceRatio = 1 - activeRatio;
  const activeRms = frameRms.filter((_, i) => active[i]);
  const vocalRms = median(activeRms);
  const vocalRmsDbfs = vocalRms != null ? Math.round(dbfs(vocalRms) * 10) / 10 : null;
  const mostlySilent = activeCount < Math.max(4, frameCount * 0.02) || peakDbfs == null || peakDbfs < -42;

  // SNR is only honest when quiet gaps exist to hear the room in.
  const gapFrames = frameCount - activeCount;
  const snrMeasurable = !mostlySilent && gapFrames >= Math.max(8, frameCount * 0.15);
  const snrDb =
    snrMeasurable && vocalRms != null
      ? Math.round((dbfs(vocalRms) - dbfs(noiseFloor)) * 10) / 10
      : null;

  const activeStarts: number[] = [];
  for (let f = 0; f < frameCount; f++) {
    if (active[f]) activeStarts.push(f * frameSamples);
  }
  const vocalSpectrum = spectralStats(samples, sr, activeStarts, 64);
  const narrowBandwidth =
    sr <= 16000 ||
    (vocalSpectrum.centroidHz != null &&
      vocalSpectrum.centroidHz < 900 &&
      (vocalSpectrum.highBandRatio ?? 1) < 0.0015 &&
      activeCount >= 8);

  /* Reverb tail: after each phrase (≥0.3 s sung) that ends into a gap, how
     loud is the room 80–380 ms later vs the phrase, and how long to −20 dB? */
  const tailRatios: number[] = [];
  const decayMsList: number[] = [];
  let runStart = -1;
  for (let f = 0; f <= frameCount; f++) {
    const isActive = f < frameCount && active[f];
    if (isActive && runStart < 0) runStart = f;
    if (!isActive && runStart >= 0) {
      const runLen = f - runStart;
      const phraseRms = median(frameRms.slice(runStart, f));
      // Need a real gap after the phrase to hear the tail in.
      const gapAfter = frameRms.slice(f, f + 16);
      const gapIsQuiet = gapAfter.length >= 8 && gapAfter.slice(0, 4).every((r) => r < activeThresh * 1.6);
      if (runLen >= 12 && phraseRms != null && phraseRms > 0 && gapIsQuiet) {
        const tail = frameRms.slice(f + 3, f + 15); // ~75–375 ms after offset
        if (tail.length >= 6) {
          const tailRms = Math.sqrt(tail.reduce((a, r) => a + r * r, 0) / tail.length);
          // Only count tails clearly above the measured room floor, so steady
          // fan noise reads as noise, not echo.
          if (tailRms > noiseFloor * 1.8) tailRatios.push(tailRms / phraseRms);
          else tailRatios.push(Math.min(tailRms / phraseRms, noiseFloor / phraseRms));
          const target = phraseRms / 10; // −20 dB
          let decay = 600;
          for (let k = 0; k < Math.min(24, frameCount - f); k++) {
            if (frameRms[f + k] <= target) {
              decay = Math.round(k * FRAME_SEC * 1000);
              break;
            }
          }
          decayMsList.push(decay);
        }
      }
      runStart = -1;
    }
  }
  const reverbTailRatio = median(tailRatios);
  const reverbDecayMs = median(decayMsList);
  // Tail sustained above ≈−16 dB of the phrase for 75–375 ms after it ends.
  // (Decay is measured from the detected phrase end, which the tail itself
  // pushes later, so it reads shorter than a true RT60.)
  const echoey =
    reverbTailRatio != null && reverbTailRatio > 0.15 && (reverbDecayMs ?? 0) >= 100;

  /* Beat bleed heuristic: gaps that are (a) not quiet vs the voice, (b) low-
     band heavy like a kick through a speaker, (c) periodic at a beat lag.
     Speaker monitoring raises suspicion but never decides alone. */
  let beatBleedScore: number | null = null;
  if (!mostlySilent && silenceRatio >= 0.15 && vocalRms != null && vocalRms > 0) {
    // "Gaps" for bleed = frames well under the sung level. Loud kick thumps
    // can pass the active threshold, so don't reuse the active/gap split, and
    // use p75 (brief thumps hide from the median and the p10 noise floor).
    const bleedIdx: number[] = [];
    for (let f = 0; f < frameCount; f++) {
      if (frameRms[f] < vocalRms * 0.45) bleedIdx.push(f);
    }
    if (bleedIdx.length >= 8) {
      const bleedRms = bleedIdx.map((f) => frameRms[f]).sort((a, b) => a - b);
      const gapLevel = percentile(bleedRms, 0.75);
      const gapRelDb = dbfs(gapLevel) - dbfs(vocalRms); // negative
      const levelScore = Math.max(0, Math.min(1, (gapRelDb + 34) / 22)); // −34 dB→0, −12 dB→1
      const bleedSpectrum = spectralStats(
        samples,
        sr,
        bleedIdx.map((f) => f * frameSamples),
        64
      );
      const lowScore = Math.max(0, Math.min(1, ((bleedSpectrum.lowBandRatio ?? 0) - 0.25) / 0.55));
      // Periodicity on the full timeline with sung frames flattened to the
      // gap median, so beat timing isn't broken by removing phrases.
      const gapMedian = median(bleedRms) ?? 0;
      const envelope = frameRms.map((r, f) => (active[f] ? gapMedian : r));
      const periodScore = gapPeriodicity(envelope);
      beatBleedScore =
        Math.round(
          Math.min(
            1,
            0.45 * levelScore + 0.35 * lowScore + 0.35 * periodScore + (opts.monitorSpeakers ? 0.12 : 0)
          ) * 100
        ) / 100;
    }
  }
  const beatBleedLikely = (beatBleedScore ?? 0) >= 0.55;

  const metrics: CaptureGateMetrics = {
    durationSec: Math.round(durationSec * 100) / 100,
    sampleRate: sr,
    peakDbfs,
    clippedSampleRatio,
    clipping,
    vocalRmsDbfs,
    noiseFloorDbfs,
    snrDb,
    silenceRatio: Math.round(silenceRatio * 1000) / 1000,
    activeRatio: Math.round(activeRatio * 1000) / 1000,
    mostlySilent,
    spectralCentroidHz: vocalSpectrum.centroidHz,
    highBandRatio: vocalSpectrum.highBandRatio,
    narrowBandwidth,
    reverbTailRatio: reverbTailRatio != null ? Math.round(reverbTailRatio * 1000) / 1000 : null,
    reverbDecayMs,
    echoey,
    beatBleedScore,
    beatBleedLikely,
  };

  const issues: CaptureIssueCode[] = [];
  if (mostlySilent) issues.push("silence");
  if (clipping) issues.push("clipping");
  else if (peakDbfs != null && peakDbfs > -3) issues.push("hot_peak");
  if (!mostlySilent && peakDbfs != null && peakDbfs < -21) issues.push("quiet_peak");
  if (beatBleedLikely) issues.push("beat_bleed");
  if (snrDb != null && snrDb < 14) issues.push("low_snr");
  if (snrMeasurable && noiseFloorDbfs != null && noiseFloorDbfs > -40) issues.push("high_noise_floor");
  if (echoey) issues.push("reverb_tail");
  if (narrowBandwidth) issues.push("narrow_bandwidth");
  if (opts.callProcessingOn) issues.push("call_processing");

  const base = { issues, metrics, blocksProduce: false as const, method: "capture_gate_v1" as const };

  if (mostlySilent) {
    return {
      ...base,
      verdict: "too_quiet",
      title: "Too quiet",
      action: "We could barely hear you — check the mic, hold the phone 15–20 cm from your mouth, and try again.",
      detail: "Almost no voice came through on this take.",
      severity: "warn",
    };
  }
  if (clipping || (peakDbfs != null && peakDbfs > -1.5)) {
    return {
      ...base,
      verdict: "too_loud",
      title: "Too loud",
      action: "Move back a little or turn slightly off-axis on the big notes, then retake.",
      detail: clipping
        ? "The loudest moments clipped — that distortion can't be cleaned up later."
        : "Your peaks are right at the ceiling, so the loud notes may distort.",
      severity: "warn",
    };
  }
  if (peakDbfs != null && peakDbfs < -21) {
    return {
      ...base,
      verdict: "too_quiet",
      title: "Too quiet",
      action: "Bring the phone closer — about 15–20 cm, slightly off-axis — and sing the loudest line into the green zone.",
      detail: `Your loudest peak was ${peakDbfs} dBFS; aim for −12 to −6. Turning a quiet take up also turns the room up.`,
      severity: "warn",
    };
  }
  if (beatBleedLikely) {
    return {
      ...base,
      verdict: "too_noisy",
      title: "Too noisy",
      action: "Put headphones on so the beat stays out of the mic, then retake.",
      detail: "We can hear the beat leaking into the gaps between your lines.",
      severity: "warn",
    };
  }
  if ((snrDb != null && snrDb < 14) || (snrMeasurable && noiseFloorDbfs != null && noiseFloorDbfs > -38)) {
    return {
      ...base,
      verdict: "too_noisy",
      title: "Too noisy",
      action: "Turn off fans/AC, close the window, and retake somewhere quieter — closer to the mic helps too.",
      detail:
        snrDb != null
          ? `Your voice sits only about ${Math.round(snrDb)} dB above the room noise.`
          : "There's a lot of room sound around your voice.",
      severity: "warn",
    };
  }
  if (echoey) {
    return {
      ...base,
      verdict: "too_echoey",
      title: "Too echoey",
      action: "Record in a smaller, softer space — a closet of clothes or near curtains/bedding — and get closer to the mic.",
      detail: "Your voice is bouncing around the room and trailing after each line.",
      severity: "warn",
    };
  }
  if (sr <= 16000) {
    return {
      ...base,
      verdict: "too_noisy",
      title: "Too noisy",
      action: "That mic sounds like a Bluetooth headset mic — use the phone mic with wired headphones instead.",
      detail: "The capture is narrowband, so your voice will sound muffled and phone-call-like.",
      severity: "warn",
    };
  }
  return {
    ...base,
    verdict: "good",
    title: "Good take",
    action: "Keep it — this level and room will mix well.",
    detail:
      peakDbfs != null
        ? `Peaks at ${peakDbfs} dBFS${snrDb != null ? `, voice about ${Math.round(snrDb)} dB above the room` : ""}.`
        : "Clean level, quiet room.",
    severity: "good",
  };
}

/**
 * Decode a recorded blob and score it. Browser-only, best-effort: returns
 * null on any decode failure so the gate can never break saving a take.
 * Scores the loudest channel (an interface mic on In 1 must not be halved).
 */
export async function scoreCaptureBlob(
  blob: Blob,
  opts: CaptureGateOptions = {}
): Promise<CaptureGateResult | null> {
  if (typeof window === "undefined" || !blob || blob.size < 64) return null;
  let ctx: AudioContext | null = null;
  try {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC();
    const decoded = await ctx.decodeAudioData((await blob.arrayBuffer()).slice(0));
    let best: Float32Array | null = null;
    let bestRms = -1;
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const ch = decoded.getChannelData(c);
      let sum = 0;
      const step = Math.max(1, Math.floor(ch.length / 100_000));
      let n = 0;
      for (let i = 0; i < ch.length; i += step) {
        sum += ch[i] * ch[i];
        n++;
      }
      const rms = n ? sum / n : 0;
      if (rms > bestRms) {
        bestRms = rms;
        best = ch;
      }
    }
    if (!best) return null;
    return scoreCaptureTake(best, decoded.sampleRate, opts);
  } catch {
    return null;
  } finally {
    try {
      await ctx?.close();
    } catch {
      /* ignore */
    }
  }
}
