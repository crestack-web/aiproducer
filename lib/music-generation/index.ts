export * from "./types";
export * from "./provider";
export {
  enqueueMusicGeneration,
  tickMusicGenerationJob,
  getMusicGenerationJob,
  reapStaleMusicJobs,
  createMusicGenerationPlan,
  getMusicGenerationMode,
  getMusicProvider,
  publicErrorMessage,
  sanitizeClientErrorMessage,
  MusicGenerationError,
} from "./service";
export {
  getBeatGenQuota,
  assertBeatGenAllowed,
  recordSongDownloadForBeatUnlock,
  isPaidBeatSubscriber,
  estimateBeatCostUsd,
  elevenLabsMusicUsdPerMin,
  countSuccessfulBeatGensForProject,
  FREE_BEAT_GEN_COUNT,
  FREE_MAX_DURATION_SEC,
  FREE_DURATION_OPTIONS_SEC,
  MAX_BEAT_GENS_PER_SONG,
  DEFAULT_FULL_BEAT_SEC,
} from "./beat-quota";
export type { BeatQuotaSnapshot } from "./beat-quota";
export { ReplicateMusicProvider } from "./replicate-provider";
export { ElevenLabsMusicProvider, buildElevenLabsCompositionPlan } from "./elevenlabs-provider";
export { MockMusicProvider } from "./mock-provider";
export {
  LyriaMusicProvider,
  hasOpenRouterKey,
  openRouterApiKey,
  buildLyriaPrompt,
  LYRIA_DEFAULT_MODEL,
} from "./lyria-provider";

export { MurekaMusicProvider, murekaSubmitAroundVocal, murekaSubmitAddInstrument } from "./mureka-provider";
export { isMurekaConfigured } from "./mureka-client";
export { buildInstrumentalPrompt, buildAddInstrumentPrompt } from "./producer-spec";
