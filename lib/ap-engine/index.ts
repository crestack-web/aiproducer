/**
 * AP Audio Production Engine — multi-role arrangement (Phase 1+)
 */

import { analyzeBeat } from "./analysis/beat";
import { combineAnalysis } from "./analysis/combine";
import { analyzeVocal } from "./analysis/vocal";
import { normalizeToInternalPcm, placeOnTimeline } from "./ingestion/normalize";
import { applyGainStereo, dbToGain, cloneStereo } from "./dsp";
import { validateAudioBuffer } from "./ingestion/validate";
import {
  adjustArrangementForRetry,
  adjustDecisionForRetry,
  decideArrangementMix,
  decideLayer,
  decideProduction,
} from "./production/decision-engine";
import { applyDirectionToMixGains } from "./direction/apply";
import { mixVocalAndBeat } from "./mix/engine";
import { processAndPlaceLayerDetailed, sumVocalBus } from "./mix/stack";
import { matchVocalLevelsAcrossSong } from "./mix/level-match";
import { processVocalBus } from "./mix/vocal-bus";
import { masterMix, masterMixWithReference } from "./master/engine";
import { runQc } from "./qc/checks";
import { runTranslationQc, applyTranslationFix } from "./qc/translation";
import { shouldRetry, retryCodes } from "./qc/retry";
import { measureStyleFeatures, scoreAgainstProfile, type ProfileScore } from "./profiles/style-profile";
import { loadStyleProfile, profileRefineEnabled } from "./profiles/style-loader";
import { refineFromProfile } from "./production/profile-refine";
import { exportMp3, exportWav } from "./render/export-wav-mp3";
import { resolveVocalRole, resolveSectionKind, type VocalRole } from "./roles";
import {
  AP_ENGINE_VERSION,
  type ApProduceFailure,
  type ApProduceInput,
  type ApProduceResult,
  type ApStage,
  type PcmStereo,
  type ProductionDecision,
  type StageReporter,
} from "./types";
import type { PitchQC } from "./pitch";
import type { QcResult } from "./types";
import { buildDecisionMap, applyPhraseFaderRides, phraseInfluenceForLayer } from "./producer-mind";
import { transcribeVocalLayer, toLayerLyrics } from "./transcription";
import { runRestorationFrontEnd, restorationToLog, type RestorationReport } from "./restoration/front-end";
import {
  estimateKeyFromBeat,
  decideFullnessForPhrase,
  generateFromDecision,
  type GeneratedLayer,
} from "./fullness";
import { decidePitchTimingForPhrase, aggregatePitchTiming } from "./producer-mind/pitch-timing";
import { applyCreativeFxToPlacedVocal } from "./creative-fx/apply";
import type { DecisionMap } from "./producer-mind";
import { isFullQualityProduce } from "@/lib/produce/execution-mode";
import { cpus } from "os";

export * from "./types";
export { resolveGenreProfile, listGenreProfiles } from "./profiles/genre-profiles";
export { runApTime } from "./timing";
export { extractSongFingerprint, applyFeedbackTag, resolveStyleAxis, styleLabel } from "./master/engine";
export { resolveVocalRole, resolveSectionKind, type VocalRole } from "./roles";
export { buildDecisionMap, applyPhraseFaderRides, phraseInfluenceForLayer } from "./producer-mind";
export type { DecisionMap, PhraseDecision, SectionDecision } from "./producer-mind";

/** Console Track FX — applied in preview and in the produced master. */
export type TrackFxInput = {
  gainDb?: number;
  pan?: number;
  eqLowDb?: number;
  eqMidDb?: number;
  eqHighDb?: number;
  compress?: number;
  reverb?: number;
  delay?: number;
  saturation?: number;
  width?: number;
  air?: number;
  rotorMix?: number;
  rotorSpeed?: number;
  rotorDepth?: number;
  rotorWarmth?: number;
  rotorFast?: number;
  springMix?: number;
  springDelay?: number;
  springTension?: number;
  springDamp?: number;
  springMod?: number;
  deEss?: number;
  gate?: number;
  noiseReduce?: number;
  phraseCleanup?: number;
  voiceChanger?: number;
  voicePitchSemis?: number;
  voiceCharacter?: number;
  highPassHz?: number;
  lowPassHz?: number;
  limiter?: number;
  chorus?: number;
  telephone?: number;
  doubler?: number;
  slapDelay?: number;
  plateReverb?: number;
  autoTuneEnabled?: number;
  autoTuneAmount?: number;
  autoTuneMode?: number;
};

export type ApVocalLayerInput = {
  buffer: Buffer;
  pathHint?: string;
  taskType?: string | null;
  sectionLabel?: string | null;
  startMs?: number | null;
  trackFx?: TrackFxInput | null;
  taskId?: string;
  /** recording_tasks.metadata.vocal_scope === "full_song" (whole song in one take). */
  fullSong?: boolean;
  /** recording_tasks.metadata.role_user_set — user chose the type; never re-guess it. */
  roleLocked?: boolean;
};

export type ApArrangementInput = {
  jobId: string;
  projectId: string;
  userId: string;
  beatBuffer: Buffer;
  beatPathHint?: string;
  vocals: ApVocalLayerInput[];
  genre?: string | null;
  skipRestoration?: boolean;
  deadlineAt?: number;
  /** Structured user production direction (from Console prompts) */
  productionDirection?: import("./direction/types").ProductionDirection | null;
};

function logAp(event: string, data: Record<string, unknown>) {
  console.info("[ap-engine]", JSON.stringify({ event, engine: AP_ENGINE_VERSION, ...data }));
}

/**
 * Multi-vocal arrangement produce.
 * Lead establishes reference; supporting roles add size/depth/expression.
 */

/** Let the event loop run (heartbeats, timers) between heavy sync DSP layers. */
function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Run async work with a concurrency limit (same results, lower wall-clock). */
async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  const n = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return results;
}

export async function runApArrangement(
  input: ApArrangementInput,
  report?: StageReporter
): Promise<ApProduceResult | ApProduceFailure> {
  const t0 = Date.now();
  const stage = async (s: ApStage, meta?: Record<string, unknown>) => {
    logAp("stage", { jobId: input.jobId, stage: s, ...meta });
    await report?.(s, meta);
  };

  try {
    await stage("analyzing");
    const bVal = validateAudioBuffer(input.beatBuffer, input.beatPathHint);
    if (!bVal.ok) {
      return {
        ok: false,
        stage: "analyzing",
        error: "Beat validation failed",
        detail: bVal.errors.join(","),
        engineVersion: AP_ENGINE_VERSION,
      };
    }
    if (!input.vocals.length) {
      return {
        ok: false,
        stage: "analyzing",
        error: "No vocal takes provided",
        engineVersion: AP_ENGINE_VERSION,
      };
    }

    const normalizedLayers: {
      pcm: PcmStereo;
      role: VocalRole;
      section: ReturnType<typeof resolveSectionKind>;
      startMs: number;
      analysis: ReturnType<typeof analyzeVocal>;
      restoration: RestorationReport;
    }[] = [];
    const restoreNotes: string[] = [];

    await stage("restoring", { sub: "front_end" });

    // Overlap beat decode/analysis with vocal restore — independent work, same quality
    const beatWork = (async () => {
      const beatNorm = await normalizeToInternalPcm(input.beatBuffer, input.beatPathHint);
      const beatA = analyzeBeat(beatNorm.pcm);
      return { beatNorm, beatA };
    })();

    // Parallel normalize+restore (I/O + independent CPU per take) — same DSP, less wall time.
    // Concurrency scales with cores but stays bounded (quality-identical work).
    const restoreConcurrency = Math.max(
      2,
      Math.min(6, typeof cpus === "function" ? cpus().length : 3)
    );
    const restoreJobs = input.vocals.map((v, idx) => ({ v, idx }));
    const restoredParts = await mapPool(restoreJobs, restoreConcurrency, async ({ v }) => {
      const val = validateAudioBuffer(v.buffer, v.pathHint);
      if (!val.ok) return null;
      const norm = await normalizeToInternalPcm(v.buffer, v.pathHint);
      const role = resolveVocalRole(v.taskType, v.sectionLabel);
      const section = resolveSectionKind(v.sectionLabel, v.taskType);

      let restoredPcm = norm.pcm;
      let restReport: RestorationReport;
      if (input.skipRestoration) {
        restReport = {
          noiseFloorBeforeDb: -60,
          noiseFloorAfterDb: -60,
          reverbReductionApplied: 0,
          levelGainDb: 0,
          artifactRiskScore: 0,
          confidence: "high",
          flags: ["checkpoint_skip_restore"],
          plainLanguage: ["restored in prior tick"],
        };
      } else {
        const restored = runRestorationFrontEnd(norm.pcm);
        restoredPcm = restored.pcm;
        restReport = restored.report;
        logAp("restoration", {
          jobId: input.jobId,
          role,
          section,
          confidence: restored.report.confidence,
          risk: restored.report.artifactRiskScore,
          flags: restored.report.flags,
          noiseDb: [restored.report.noiseFloorBeforeDb, restored.report.noiseFloorAfterDb],
        });
      }
      const analysis = analyzeVocal(restoredPcm);
      await yieldEventLoop();
      return {
        pcm: restoredPcm,
        role,
        section,
        startMs: v.startMs ?? 0,
        analysis,
        restoration: restReport,
        restoreLog: input.skipRestoration
          ? ["restore: skipped (checkpoint)"]
          : restorationToLog(restReport),
      };
    });
    for (const part of restoredParts) {
      if (!part) continue;
      restoreNotes.push(...part.restoreLog);
      normalizedLayers.push({
        pcm: part.pcm,
        role: part.role,
        section: part.section,
        startMs: part.startMs,
        analysis: part.analysis,
        restoration: part.restoration,
      });
    }

    const { beatNorm, beatA } = await beatWork;

    if (!normalizedLayers.length) {
      return {
        ok: false,
        stage: "analyzing",
        error: "Vocal validation failed",
        engineVersion: AP_ENGINE_VERSION,
      };
    }

    const hasLead = normalizedLayers.some((l) => l.role === "lead");
    const layerCount = normalizedLayers.length;
    const leadAnalysis =
      normalizedLayers.find((l) => l.role === "lead")?.analysis || normalizedLayers[0].analysis;

    logAp("analysis", {
      jobId: input.jobId,
      layers: normalizedLayers.map((l) => ({
        role: l.role,
        section: l.section,
        startMs: l.startMs,
        durationMs: l.analysis.durationMs,
        rms: +l.analysis.rms.toFixed(4),
      })),
      beatRms: +beatA.rms.toFixed(4),
      beatDurationMs: beatA.durationMs,
    });

    // Decisions per layer
    let layerDecisions = normalizedLayers.map((l) =>
      decideLayer(
        {
          role: l.role,
          section: l.section,
          analysis: l.analysis,
          layerCount,
          hasLead,
        },
        input.genre,
        input.productionDirection
      )
    );

    let arrMix = decideArrangementMix(leadAnalysis, beatA, input.genre, layerCount);
    if (input.productionDirection) {
      const mg = applyDirectionToMixGains(
        arrMix.mix.vocalGainDb ?? 0,
        arrMix.mix.beatGainDb ?? 0,
        input.productionDirection
      );
      arrMix = {
        ...arrMix,
        mix: { ...arrMix.mix, vocalGainDb: mg.vocalGainDb, beatGainDb: mg.beatGainDb },
        notes: [...arrMix.notes, "production_direction_applied"],
      };
    }

    // ——— Transcription + alignment (optional ASR) → layer.lyrics ———
    // Parallel ASR (network-bound): same providers/timeouts, much lower wall-clock.
    await stage("analyzing", { sub: "transcription" });
    const layerLyrics: Array<Array<{ text: string; startMs: number; endMs: number; confidence?: number }> | null> = new Array(
      normalizedLayers.length
    ).fill(null);
    const asrDeadlineCut =
      input.deadlineAt != null && Date.now() > input.deadlineAt - 40_000;
    if (asrDeadlineCut) {
      logAp("transcription_budget", {
        jobId: input.jobId,
        at: 0,
        total: normalizedLayers.length,
        fullQuality: isFullQualityProduce(),
        skipped: "deadline",
      });
    } else {
      // ASR is expensive. Only lead needs lyrics for Producer Mind.
      // Stack/choir layers share the same words — transcribing all 10 was a main
      // reason jobs hit the 30m safety ceiling.
      const asrTargets: number[] = [];
      const hasLead = normalizedLayers.some((l) => l.role === "lead");
      for (let i = 0; i < normalizedLayers.length; i++) {
        const layer = normalizedLayers[i];
        const role = String(layer.role || "");
        let shouldAsr = role === "lead";
        if (!hasLead && asrTargets.length === 0 && (role === "double" || role.startsWith("harmony"))) {
          // Choir-only project: one ASR pass is enough for mind notes
          shouldAsr = true;
        }
        if (shouldAsr) asrTargets.push(i);
      }
      const asrConcurrency = Math.max(2, Math.min(4, typeof cpus === "function" ? cpus().length : 3));
      await mapPool(asrTargets, asrConcurrency, async (i) => {
        const layer = normalizedLayers[i];
        try {
          const tr = await transcribeVocalLayer(layer.pcm);
          const lyrics = toLayerLyrics(tr);
          layerLyrics[i] = lyrics.length ? lyrics : null;
          if (lyrics.length) {
            logAp("transcription", {
              jobId: input.jobId,
              layer: i,
              role: layer.role,
              phrases: lyrics.length,
              source: tr.source,
            });
          }
        } catch (e) {
          logAp("transcription_fail", {
            jobId: input.jobId,
            layer: i,
            error: e instanceof Error ? e.message : String(e),
          });
          layerLyrics[i] = null;
        }
        return null;
      });
    }

    // ——— Producer Mind: reason about intent, then DSP executes ———
        const lowRestore = normalizedLayers.some((l) => l.restoration.confidence === "low");
    if (lowRestore) {
      logAp("restoration_caution", {
        jobId: input.jobId,
        note: "Low-confidence restoration — Producer Mind will prefer restraint",
      });
    }

    const decisionMap: DecisionMap = buildDecisionMap(
      {
        genre: input.genre,
        beatDurationMs: beatA.durationMs,
        vocalRms: leadAnalysis.rms,
        beatRms: beatA.rms,
        layers: normalizedLayers.map((l, i) => ({
          role: l.role,
          section: l.section,
          startMs: l.startMs,
          durationMs: l.analysis.durationMs,
          lyrics: layerLyrics[i],
        })),
      },
      normalizedLayers.map((l, i) => ({
        role: l.role,
        section: l.section,
        startMs: l.startMs,
        pcm: l.pcm,
        lyrics: layerLyrics[i],
      }))
    );
    logAp("producer_mind", {
      jobId: input.jobId,
      sections: decisionMap.sections.length,
      phrases: decisionMap.phrases.length,
      summary: decisionMap.summary.slice(0, 8),
    });

    // ——— Pitch/timing phrase decisions → partial correction strengths ———
    const styleIntimate = decisionMap.song.restraintVsPolish < 0.42;
    const layerPitchPolicy: { pitchStrength: number; timingStrength: number; summary: string }[] =
      normalizedLayers.map((layer) => {
        const phrases = decisionMap.phrases.filter(
          (p) => p.role === layer.role && p.section === layer.section
        );
        const decisions = (phrases.length ? phrases : decisionMap.phrases.filter((p) => p.role === "lead")).map(
          (ph) =>
            decidePitchTimingForPhrase({
              phrase: ph,
              song: decisionMap.song,
              section: decisionMap.sections.find((s) => s.section === ph.section),
              styleIntimate,
            })
        );
        return aggregatePitchTiming(decisions);
      });
    logAp("pitch_timing_policy", {
      jobId: input.jobId,
      layers: layerPitchPolicy.map((p, i) => ({
        role: normalizedLayers[i]?.role,
        pitch: p.pitchStrength,
        timing: p.timingStrength,
        summary: p.summary,
      })),
    });

    // ——— Fullness layer: doubles / gated harmonies / sparse ad-libs from real vocal ———
    const keyEst = estimateKeyFromBeat(beatNorm.pcm);
    logAp("fullness_key", {
      jobId: input.jobId,
      ...keyEst,
    });
    let adlibBudget = 2;
    const generated: GeneratedLayer[] = [];
    const fullnessNotes: string[] = [];

    for (let i = 0; i < normalizedLayers.length; i++) {
      const layer = normalizedLayers[i];
      if (layer.role !== "lead") continue;
      const layerPhrases = decisionMap.phrases.filter(
        (p) => p.role === "lead" && p.section === layer.section
      );
      // Aggregate fullness: if any phrase wants doubles/harmony, apply to this take
      let wantDouble = false;
      let wantHarmony = false;
      let harmonyInterval: "major3rd" | "minor3rd" | "perfect5th" | "none" = "none";
      let harmConf: "high" | "medium" | "low" | "none" = "none";
      let wantAdlib = false;
      let phraseEndMs = layer.startMs + layer.analysis.durationMs;

      for (const ph of layerPhrases.length ? layerPhrases : decisionMap.phrases.filter((p) => p.role === "lead")) {
        const sec = decisionMap.sections.find((s) => s.section === ph.section);
        const fd = decideFullnessForPhrase({
          phrase: ph,
          song: decisionMap.song,
          section: sec,
          keyConfidence: keyEst.confidence,
          styleIntimate,
        });
        if (fd.doubles) wantDouble = true;
        if (fd.harmony.interval !== "none") {
          wantHarmony = true;
          harmonyInterval = fd.harmony.interval as typeof harmonyInterval;
          harmConf = fd.harmony.confidence;
        }
        if (fd.adlibs) {
          wantAdlib = true;
          phraseEndMs = ph.timeRangeMs[1];
        }
      }

      // Section fallback for chorus/hook without phrases
      if (!layerPhrases.length && (layer.section === "chorus" || layer.section === "pre_chorus")) {
        wantDouble = !styleIntimate;
        if (keyEst.confidence === "high" || keyEst.confidence === "medium") {
          wantHarmony = true;
          harmonyInterval = keyEst.confidence === "high" ? "major3rd" : "perfect5th";
          harmConf = keyEst.confidence;
        }
      }

      const fdAgg = {
        doubles: wantDouble,
        harmony: {
          interval: wantHarmony ? harmonyInterval : ("none" as const),
          confidence: wantHarmony ? harmConf : ("none" as const),
        },
        adlibs: wantAdlib && adlibBudget > 0,
        reasoning: "aggregated_lead",
      };

      const gens = generateFromDecision({
        leadPcm: layer.pcm,
        startMs: layer.startMs,
        section: layer.section,
        decision: fdAgg,
        minorMode: keyEst.mode === "minor",
        phraseEndMs,
        adlibBudgetLeft: adlibBudget,
      });
      for (const g of gens) {
        if (g.kind === "adlib") adlibBudget -= 1;
        generated.push(g);
        fullnessNotes.push(
          `fullness: ${g.kind} on ${layer.section} @${Math.round(g.startMs)}ms (${fdAgg.reasoning})`
        );
      }
    }

    logAp("fullness", {
      jobId: input.jobId,
      generated: generated.map((g) => g.kind),
      notes: fullnessNotes.slice(0, 12),
    });

    // Modulate per-layer DSP params from phrase/section instructions
    layerDecisions = layerDecisions.map((d, i) => {
      const layer = normalizedLayers[i];
      const inf = phraseInfluenceForLayer(decisionMap, layer.role, layer.section);
      const vocal = { ...d.vocal };
      vocal.reverbSend = Math.min(0.45, vocal.reverbSend * inf.reverbScale);
      vocal.compressor = {
        ...vocal.compressor,
        ratio: Math.max(1.5, vocal.compressor.ratio * inf.compressionScale),
      };
      if (inf.preserveBreath) {
        vocal.gateThresholdDb = Math.min(vocal.gateThresholdDb, -48);
      }
      vocal.deEsserAmount = Math.min(0.55, vocal.deEsserAmount * inf.deEssScale);
      vocal.gainDb += inf.faderDb * 0.35;
      if (lowRestore) {
        vocal.gateThresholdDb = Math.min(vocal.gateThresholdDb, -50);
        vocal.reverbSend = Math.min(vocal.reverbSend, vocal.reverbSend * 0.85);
        vocal.compressor = { ...vocal.compressor, ratio: Math.max(1.8, vocal.compressor.ratio * 0.9) };
      }
      return {
        ...d,
        vocal,
        notes: [
          ...d.notes,
          `mind:${inf.preserveBreath ? "preserve" : "standard"}`,
          ...(lowRestore ? ["restore:conservative"] : []),
        ],
      };
    });

    logAp("decision", {
      jobId: input.jobId,
      genre: arrMix.notes.find((n) => n.startsWith("genre:")),
      roles: layerDecisions.map((d) => d.role),
      notes: [...arrMix.notes, ...layerDecisions.flatMap((d) => d.notes), ...decisionMap.summary].slice(0, 24),
    });

    await stage("restoring");
    await stage("polishing");
    await stage("arranging");

    const renderStack = async () => {
      const placed: PcmStereo[] = [];
      let leadProcessed: PcmStereo | null = null;
      let restoredLead: PcmStereo | null = null;
      let leadPolishedRef: PcmStereo | null = null;
      const pitchQcAll: PitchQC[] = [];
      const performanceNotes: string[] = [];

      // Lead first so support layers can time-align to polished lead
      const order = normalizedLayers.map((_, i) => i);
      order.sort((a, b) => {
        const ra = normalizedLayers[a].role === "lead" ? 0 : 1;
        const rb = normalizedLayers[b].role === "lead" ? 0 : 1;
        return ra - rb;
      });

      const placedByIndex: (PcmStereo | null)[] = normalizedLayers.map(() => null);

      // Soft deadline so we stop BETWEEN layers (Promise.race cannot abort sync DSP mid-layer)
      const arrangeSoftDeadline =
        input.deadlineAt != null && Number.isFinite(input.deadlineAt)
          ? Number(input.deadlineAt)
          : Date.now() + 18 * 60_000;

      for (let oi = 0; oi < order.length; oi++) {
        const i = order[oi];
        const layer = normalizedLayers[i];
        const decision = layerDecisions[i];
        // Yield so worker heartbeats / arrange timeout can fire between sync DSP layers
        await yieldEventLoop();
        if (Date.now() > arrangeSoftDeadline) {
          throw new Error(
            `Arrangement timed out between layers (${oi}/${order.length}). Tap Produce again — progress is checkpointed.`
          );
        }
        // Climb 62→76% so UI is not frozen during long multi-layer arrange
        if (report) {
          const pct = 62 + Math.round(((oi + 1) / Math.max(1, order.length)) * 14);
          try {
            await stage("arranging", {
              layer: oi + 1,
              of: order.length,
              role: layer.role,
              progressHint: pct,
            });
          } catch {
            /* non-fatal */
          }
        }
        const detailed = processAndPlaceLayerDetailed(beatNorm.pcm, {
          pcm: layer.pcm,
          startMs: layer.startMs,
          decision,
          genre: input.genre,
          leadReference: leadPolishedRef,
          bpm: beatA?.bpm ?? null,
          correctionStrengthBias: layerPitchPolicy[i]?.pitchStrength,
          timingTightnessBias: layerPitchPolicy[i]?.timingStrength,
        });
        placedByIndex[i] = detailed.placed;
        if (detailed.polished) pitchQcAll.push(detailed.polished.qc);

        const pq = detailed.performanceQc;
        if (pq?.mouth?.applied) {
          performanceNotes.push(
            `mouth_l${i}:p=${pq.mouth.plosiveEvents},c=${pq.mouth.clickEvents},b=${pq.mouth.breathEvents}`
          );
        }
        if (pq?.ride?.applied) {
          performanceNotes.push(
            `ride_l${i}:ph=${pq.ride.phrases},boost=${pq.ride.maxBoostDb.toFixed(1)},cut=${pq.ride.maxCutDb.toFixed(1)}`
          );
        }
        if (pq?.deess?.applied) {
          performanceNotes.push(
            `deess_l${i}:sib=${pq.deess.sibilanceRatio.toFixed(2)},duck=${pq.deess.meanDuck.toFixed(2)}`
          );
        }
        if (pq?.room?.applied) {
          performanceNotes.push(
            `room_l${i}:red=${pq.room.reductionDb.toFixed(1)}dB,gate=${pq.room.gatedRatio.toFixed(2)}`
          );
        }

        if (layer.role === "lead" || (!hasLead && i === 0)) {
          restoredLead = detailed.restored;
          leadProcessed = detailed.processed;
          leadPolishedRef = detailed.polished?.applied
            ? detailed.polished.pcm
            : detailed.restored;
        }
      }

      for (let i = 0; i < placedByIndex.length; i++) {
        placed.push(placedByIndex[i]!);
      }

      // Producer Mind: phrase/section fader rides on placed timeline
      for (let pi = 0; pi < placed.length; pi++) {
        placed[pi] = applyPhraseFaderRides(placed[pi], decisionMap, normalizedLayers[pi]?.role);
      }

      // Creative FX on lead-aligned phrases (sparse, stylistic)
      {
        const leadIdx = normalizedLayers.findIndex((l) => l.role === "lead");
        if (leadIdx >= 0 && placed[leadIdx]) {
          const fxed = applyCreativeFxToPlacedVocal({
            placed: placed[leadIdx],
            phrases: decisionMap.phrases.filter((p) => p.role === "lead"),
            bpm: beatA?.bpm ?? null,
          });
          placed[leadIdx] = fxed.pcm;
          if (fxed.notes.length) {
            logAp("creative_fx", { jobId: input.jobId, notes: fxed.notes.slice(0, 12) });
          }
        }
      }

      // Fullness stacks (doubles/harmonies/ad-libs) — place on timeline, lighter processing
      for (const g of generated) {
        const gPcm = cloneStereo(g.pcm);
        applyGainStereo(gPcm, dbToGain(g.gainDb));
        const placedG = placeOnTimeline(gPcm, beatNorm.pcm, g.startMs).vocal;
        placed.push(placedG);
      }

      // Cross-section vocal consistency — match lead active RMS across the song
      try {
        await stage("arranging", {
          progressHint: 77,
          sub: "level_match",
          layer: order.length,
          of: order.length,
        });
      } catch {
        /* */
      }
      await yieldEventLoop();
      const rolesForMatch = normalizedLayers.map((l) => l.role);
      const matched = matchVocalLevelsAcrossSong(placed, rolesForMatch);
      placed.length = 0;
      placed.push(...matched.layers);
      if (matched.notes.length) performanceNotes.push(...matched.notes);

      // Leave the 76% plateau — report mixing BEFORE heavy bus/glue (was silent → UI stuck)
      await report?.("mixing");
      await stage("mixing", { progressHint: 80, sub: "vocal_bus" });
      await yieldEventLoop();
      let vocalBus = sumVocalBus(placed);
      await yieldEventLoop();
      vocalBus = processVocalBus(vocalBus, { glue: 0.5, density: 0.32 });
      await stage("mixing", { progressHint: 84, sub: "blend" });
      await yieldEventLoop();
      const stemsOut: { vocal?: PcmStereo; beat?: PcmStereo } = {};
      const mix = mixVocalAndBeat(vocalBus, beatNorm.pcm, arrMix.mix, stemsOut);
      await report?.("mastering");
      await stage("mastering", { progressHint: 88 });
      const master = await masterMixWithReference(mix, arrMix.master, {
        genre: input.genre,
        mood: null,
        vocalSit: "forward",
        platform: "both",
      });
      return {
        mix,
        master,
        vocalStem: stemsOut.vocal ?? null,
        beatStem: stemsOut.beat ?? null,
        processedVocal: leadProcessed || placed[0],
        restoredVocal: restoredLead || placed[0],
        pitchQcAll,
        performanceNotes: [...performanceNotes, ...restoreNotes, ...fullnessNotes, ...layerPitchPolicy.map((p) => p.summary), ...decisionMap.summary.map((s) => `mind:${s}`)],
      };
    };

    await stage("arranging");
    let rendered = await renderStack();
    // Soft peak safety before QC so phone mixes rarely hard-fail on CLIPPING
    const { safetyLimitMaster } = await import("./qc/checks");
    rendered = {
      ...rendered,
      master: safetyLimitMaster(rendered.master, -1),
    };
    await stage("quality_check");
    const qcStems = () => ({ vocal: rendered.vocalStem, beat: rendered.beatStem });
    let qc = runQc(rendered.master, rendered.mix, qcStems());
    let retryCount = 0;
    const maxQcRetries = isFullQualityProduce() ? 2 : 1;
    /** Background production-run log: one entry per render attempt (never shown to artists). */
    const qcAttempts: QcAttemptLog[] = [];
    const snapshotSettings = () => ({
      vocalGainDb: round1(arrMix.mix.vocalGainDb),
      beatGainDb: round1(arrMix.mix.beatGainDb),
      targetLufs: round1(arrMix.master.targetLufs),
      makeupDb: round1(arrMix.master.makeupDb),
      limiterCeilingDb: round1(arrMix.master.limiterCeilingDb),
      leadGainDb: round1(layerDecisions.find((d) => d.role === "lead")?.vocal.gainDb ?? 0),
    });
    qcAttempts.push({ attempt: 0, ...qcSummary(qc), settings: snapshotSettings(), applied: [] });

    while (shouldRetry(qc, retryCount, maxQcRetries)) {
      retryCount += 1;
      const codes = retryCodes(qc);
      logAp("qc_retry", { jobId: input.jobId, codes, warnings: qc.warnings, metrics: qc.metrics });
      const adjusted = adjustDecisionForRetry(
        {
          genre: "ap",
          vocal: layerDecisions[0].vocal,
          mix: arrMix.mix,
          master: arrMix.master,
          notes: arrMix.notes,
        },
        codes
      );
      const applied = adjusted.notes.filter((n) => n.startsWith("retry_") && !arrMix.notes.includes(n));
      arrMix = {
        mix: adjusted.mix,
        master: adjusted.master,
        notes: [...arrMix.notes, ...applied, `retry${retryCount}`],
      };
      // Lead layer gain also follows the stem-measured vocal balance.
      if (codes.includes("VOCAL_TOO_QUIET") || codes.includes("VOCAL_TOO_LOUD")) {
        const delta = codes.includes("VOCAL_TOO_QUIET") ? 1.5 : -1.5;
        layerDecisions = layerDecisions.map((d) =>
          d.role === "lead" ? { ...d, vocal: { ...d.vocal, gainDb: d.vocal.gainDb + delta } } : d
        );
        applied.push(delta > 0 ? "retry_lead_up" : "retry_lead_down");
      }
      await stage("mixing", { retry: retryCount });
      await stage("mastering", { retry: retryCount });
      rendered = await renderStack();
      rendered = {
        ...rendered,
        master: safetyLimitMaster(rendered.master, -1),
      };
      await stage("quality_check", { retry: retryCount });
      qc = runQc(rendered.master, rendered.mix, qcStems());
      qcAttempts.push({ attempt: retryCount, ...qcSummary(qc), settings: snapshotSettings(), applied });
    }
    logAp("qc_attempts", { jobId: input.jobId, attempts: qcAttempts });

    // Style profile: always score + log in the background when a profile exists for this genre.
    // Refinement (re-render) only when AP_PROFILE_REFINE is on, until blind listening confirms it helps.
    let profileLog: Record<string, unknown> | null = null;
    try {
      const profile = loadStyleProfile(input.genre);
      if (profile && qc.passed) {
        const scoreNow = (): ProfileScore =>
          scoreAgainstProfile(
            measureStyleFeatures(rendered.master, { vocal: rendered.vocalStem, beat: rendered.beatStem }),
            profile
          );
        let score = scoreNow();
        const rounds: Record<string, unknown>[] = [{ round: 0, distance: score.distance, deviations: score.deviations }];
        if (profileRefineEnabled() && score.distance > 0) {
          let best = { rendered, qc, score, arrMix };
          for (let round = 1; round <= 3 && best.score.distance > 0; round++) {
            const r = refineFromProfile(best.arrMix, best.score);
            if (!r.applied.length) break;
            arrMix = { mix: r.mix, master: r.master, notes: [...best.arrMix.notes, `profile_round${round}`] };
            await stage("mixing", { refine: round });
            rendered = await renderStack();
            rendered = { ...rendered, master: safetyLimitMaster(rendered.master, -1) };
            const qcR = runQc(rendered.master, rendered.mix, qcStems());
            score = scoreNow();
            const keep =
              qcR.passed &&
              score.distance < best.score.distance &&
              (qcR.radioReady || !best.qc.radioReady);
            rounds.push({ round, applied: r.applied, distance: score.distance, radioReady: Boolean(qcR.radioReady), kept: keep });
            if (keep) best = { rendered, qc: qcR, score, arrMix };
            else break; // a round that doesn't help ends the loop
          }
          // Always ship the best-scoring safe version
          rendered = best.rendered;
          qc = best.qc;
          score = best.score;
          arrMix = best.arrMix;
        }
        profileLog = { profileId: profile.id, sources: profile.sources, refine: profileRefineEnabled(), finalDistance: score.distance, rounds };
        logAp("style_profile", { jobId: input.jobId, ...profileLog });
      }
    } catch (e) {
      logAp("style_profile_error", { jobId: input.jobId, error: e instanceof Error ? e.message : String(e) });
    }

    // Fatal QC still fails the job. Soft level issues remain warnings (commercial polish
    // is pursued via retries above when full-quality / worker path).
    if (!qc.passed) {
      logAp("qc_failed_fatal", {
        jobId: input.jobId,
        issues: qc.issues,
        warnings: qc.warnings,
        metrics: qc.metrics,
      });
      return {
        ok: false,
        stage: "quality_check",
        error: "Production quality check failed",
        detail: qc.issues.join(",") || qc.warnings.join(","),
        engineVersion: AP_ENGINE_VERSION,
      };
    }
    if (qc.warnings.length) {
      logAp("qc_passed_with_warnings", {
        jobId: input.jobId,
        warnings: qc.warnings,
        metrics: qc.metrics,
      });
    }

    // Translation QC: phone / mono / quiet — auto presence lift if vocal disappears
    let translationLog: Record<string, unknown> | null = null;
    try {
      const tr = runTranslationQc(rendered.master);
      logAp("translation_qc", {
        jobId: input.jobId,
        monoOk: tr.monoOk,
        phoneOk: tr.phoneOk,
        quietOk: tr.quietOk,
        warnings: tr.warnings,
        presenceBoostDb: tr.presenceBoostDb,
      });
      if (tr.presenceBoostDb > 0.3) {
        rendered = {
          ...rendered,
          master: applyTranslationFix(rendered.master, tr.presenceBoostDb),
        };
        const after = runTranslationQc(rendered.master);
        translationLog = {
          monoOk: after.monoOk,
          phoneOk: after.phoneOk,
          quietOk: after.quietOk,
          warnings: after.warnings,
          boostDb: round1(tr.presenceBoostDb),
          before: { monoOk: tr.monoOk, phoneOk: tr.phoneOk, quietOk: tr.quietOk },
        };
        logAp("translation_fix", { jobId: input.jobId, boostDb: tr.presenceBoostDb, after: translationLog });
      } else {
        translationLog = {
          monoOk: tr.monoOk,
          phoneOk: tr.phoneOk,
          quietOk: tr.quietOk,
          warnings: tr.warnings,
          boostDb: 0,
        };
      }
    } catch (e) {
      logAp("translation_qc_error", {
        jobId: input.jobId,
        error: e instanceof Error ? e.message : String(e),
      });
    }

    // WAV is the quality master. Encode all WAVs first; MP3 is optional preview
    // and must not block the full-quality path if ffmpeg is slow/missing.
    const masterWav = exportWav(rendered.master);
    const mixWav = exportWav(rendered.mix);
    const processedVocalWav = exportWav(rendered.processedVocal);
    const restoredVocalWav = exportWav(rendered.restoredVocal);
    let masterMp3: Buffer | null = null;
    try {
      masterMp3 = await Promise.race([
        exportMp3(rendered.master),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 45_000)),
      ]);
    } catch {
      masterMp3 = null;
    }

    const durationMs = Date.now() - t0;
    const analysis = combineAnalysis(leadAnalysis, beatA);
    const decision: ProductionDecision = {
      genre: arrMix.notes.find((n) => n.startsWith("genre:"))?.slice(6) || "rnb",
      vocal: layerDecisions.find((d) => d.role === "lead")?.vocal || layerDecisions[0].vocal,
      mix: arrMix.mix,
      master: arrMix.master,
      notes: [
        ...arrMix.notes,
        ...layerDecisions.flatMap((d) => d.notes),
        `roles:${layerDecisions.map((d) => d.role).join("+")}`,
      ],
    };

    const pitchSummary = (rendered.pitchQcAll || []).map((p) => ({
      corrected: p.notesCorrected,
      maxCents: Math.round(p.maxCorrectionCents),
      fallback: p.usedFallback,
      artifactRisk: Number(p.artifactRisk.toFixed(2)),
    }));

    logAp("completed", {
      jobId: input.jobId,
      durationMs,
      layerCount,
      roles: layerDecisions.map((d) => d.role),
      masterBytes: masterWav.length,
      mp3: Boolean(masterMp3),
      retryCount,
      pitch: pitchSummary,
      performance: rendered.performanceNotes || [],
      notes: [
        ...decision.notes,
        ...pitchSummary.map(
          (p, i) =>
            `pitch_layer${i}:corr=${p.corrected},maxCents=${p.maxCents},fallback=${p.fallback}`
        ),
        ...(rendered.performanceNotes || []),
      ].slice(0, 40),
    });

    await stage("completed");
    return {
      ok: true,
      masterWav,
      masterMp3,
      mixWav,
      processedVocalWav,
      restoredVocalWav,
      decision,
      analysis,
      qc,
      retryCount,
      productionLog: {
        attempts: qcAttempts,
        finalRadioReady: Boolean(qc.radioReady),
        finalWarnings: qc.warnings,
        translation: translationLog,
        styleProfile: profileLog,
        durationMs,
      },
      durationMs,
      engineVersion: AP_ENGINE_VERSION,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logAp("failed", { jobId: input.jobId, error: msg });
    return {
      ok: false,
      stage: "failed",
      // Include real exception so jobs.error is actionable (was swallowing detail)
      error: msg ? `Production engine failed: ${msg}` : "Production engine failed",
      detail: msg,
      engineVersion: AP_ENGINE_VERSION,
    };
  }
}

/** Phase 1 single-vocal entry — delegates to arrangement with one layer. */
export async function runApProduction(
  input: ApProduceInput,
  report?: StageReporter
): Promise<ApProduceResult | ApProduceFailure> {
  return runApArrangement(
    {
      jobId: input.jobId,
      projectId: input.projectId,
      userId: input.userId,
      beatBuffer: input.beatBuffer,
      beatPathHint: input.beatPathHint,
      genre: input.genre,
      vocals: [
        {
          buffer: input.vocalBuffer,
          pathHint: input.vocalPathHint,
          taskType: "lead",
          startMs: input.vocalStartMs ?? 0,
        },
      ],
    },
    report
  );
}


/** One render attempt in the background production-run log. */
type QcAttemptLog = {
  attempt: number;
  lufs: number | null;
  truePeakDbtp: number | null;
  vocalToBeatLu: number | null;
  clippedSamples: number;
  radioReady: boolean;
  codes: string[];
  settings: Record<string, number>;
  applied: string[];
};

function round1(n: number | null | undefined): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

function qcSummary(qc: QcResult) {
  const m = qc.metrics || ({} as QcResult["metrics"]);
  return {
    lufs: typeof m.lufs === "number" && Number.isFinite(m.lufs) ? round1(m.lufs) : null,
    truePeakDbtp: typeof m.truePeakDbtp === "number" && Number.isFinite(m.truePeakDbtp) ? round1(m.truePeakDbtp) : null,
    vocalToBeatLu: typeof m.vocalToBeatLu === "number" ? m.vocalToBeatLu : null,
    clippedSamples: m.clippedSamples ?? 0,
    radioReady: Boolean(qc.radioReady),
    codes: [...(qc.issues || []), ...(qc.adjust || [])],
  };
}
