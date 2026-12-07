/**
 * AP production worker — owns long-running PRODUCE_SONG work.
 * Not exposed over HTTP. Polls Supabase jobs and runs the full AP pipeline
 * without Vercel function time limits.
 *
 * Start: npm run worker
 * Deploy: Docker Compose `worker` service (see docs/VPS_STAGING.md)
 *
 * Env:
 *   PRODUCE_WORKER=1          (set automatically below)
 *   PRODUCE_FULL_QUALITY=1    full ASR + QC retries
 *   WORKER_TICK_MS            per-tick budget (default 20m)
 *   PRODUCE_JOB_MAX_MS        runaway ceiling (default 90m)
 *   WORKER_POLL_MS            idle poll interval
 */
process.env.PRODUCE_WORKER = "1";
// Full-quality engine is the default. Speed comes from parallel ASR/restore +
// event-loop yields inside runApArrangement — not from demoting to fast mix.
// Fast path is disabled in code — always full-quality engine.
process.env.PRODUCE_FULL_QUALITY = "1";
process.env.PRODUCE_FAST = "0";
process.env.PRODUCE_EXECUTION = process.env.PRODUCE_EXECUTION || "worker";

import {
  claimNextProduceJobDetailed,
  reapAbandonedProduceJobs,
  heartbeatProduceJob,
} from "../lib/audio/claim-produce-job";
import { getServiceRoleKeyDiagnostics, getSupabaseEnvDiagnostics } from "../lib/supabase/env";
import { tickProduceJob } from "../lib/audio/pipeline";
import { createServiceClient } from "../lib/supabase/service";
import { getSupabaseUrl, getSupabaseServiceRoleKey } from "../lib/supabase/env";
import {
  produceWorkerTickBudgetMs,
  produceJobHardCeilingMs,
} from "../lib/produce/execution-mode";

const POLL_MS = Number(process.env.WORKER_POLL_MS || 2500);
const TICK_MS = produceWorkerTickBudgetMs();
const JOB_CEILING_MS = produceJobHardCeilingMs();
const WORKER_ID =
  process.env.WORKER_ID ||
  `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

function log(event: string, extra?: Record<string, unknown>) {
  const line = {
    ts: new Date().toISOString(),
    component: "ap-worker",
    worker_id: WORKER_ID,
    event,
    ...extra,
  };
  console.log(JSON.stringify(line));
}

/** Job this worker is currently running (for graceful shutdown hand-back). */
let currentJobId: string | null = null;

/**
 * After the worker stops a job (ceiling / max rounds), put the project back where the
 * artist left it so a reload doesn't land on a "producing" screen with nothing running.
 */
async function restoreProjectAfterStop(jobId: string): Promise<void> {
  try {
    const supabase = createServiceClient();
    const { data: job } = await supabase.from("jobs").select("project_id").eq("id", jobId).maybeSingle();
    const projectId = job?.project_id as string | undefined;
    if (!projectId) return;
    const { data: live } = await supabase
      .from("jobs")
      .select("id")
      .eq("project_id", projectId)
      .eq("type", "PRODUCE_SONG")
      .in("status", ["queued", "processing"])
      .limit(1);
    if (live && live.length) return;
    const { count: masters } = await supabase
      .from("audio_versions")
      .select("id", { count: "exact", head: true })
      .eq("project_id", projectId)
      .eq("kind", "master");
    await supabase
      .from("projects")
      .update({ status: (masters || 0) > 0 ? "complete" : "recording" })
      .eq("id", projectId);
  } catch (err) {
    log("PROJECT_RESTORE_ERROR", { jobId, error: err instanceof Error ? err.message : String(err) });
  }
}

async function processJob(jobId: string): Promise<void> {
  currentJobId = jobId;
  try {
    await processJobInner(jobId);
  } finally {
    currentJobId = null;
  }
}

async function processJobInner(jobId: string): Promise<void> {
  log("JOB_CLAIMED", { jobId, tickMs: TICK_MS, jobCeilingMs: JOB_CEILING_MS });
  const supabase = createServiceClient();
  const maxRounds = Number(process.env.WORKER_MAX_ROUNDS || 60);
  const jobStarted = Date.now();

  // Wall clock from first attempt (survives worker restarts / reclaims)
  const { data: jobMeta } = await supabase
    .from("jobs")
    .select("created_at, started_at, output_data")
    .eq("id", jobId)
    .maybeSingle();
  const outMeta =
    jobMeta?.output_data && typeof jobMeta.output_data === "object"
      ? (jobMeta.output_data as Record<string, unknown>)
      : {};
  const cpMeta =
    outMeta.ap_checkpoint && typeof outMeta.ap_checkpoint === "object"
      ? (outMeta.ap_checkpoint as Record<string, unknown>)
      : {};
  const wallOriginCandidates = [
    typeof cpMeta.wallStartedAt === "string" ? Date.parse(cpMeta.wallStartedAt) : 0,
    jobMeta?.started_at ? Date.parse(String(jobMeta.started_at)) : 0,
    jobMeta?.created_at ? Date.parse(String(jobMeta.created_at)) : 0,
  ].filter((n) => n > 0);
  const wallOrigin = wallOriginCandidates.length ? Math.min(...wallOriginCandidates) : jobStarted;

  for (let round = 0; round < maxRounds; round++) {
    const wallAge = Date.now() - wallOrigin;
    if (wallAge > JOB_CEILING_MS || Date.now() - jobStarted > JOB_CEILING_MS) {
      log("JOB_HARD_CEILING", {
        jobId,
        elapsedMs: Date.now() - jobStarted,
        wallAgeMs: Date.now() - wallOrigin,
        ceilingMs: JOB_CEILING_MS,
      });
      await supabase
        .from("jobs")
        .update({
          status: "failed",
          stage: "failed",
          progress: 100,
          error: `Produce exceeded safety ceiling (${Math.round(JOB_CEILING_MS / 60000)} min). Tap Produce again — your recordings are safe.`,
          completed_at: new Date().toISOString(),
        })
        .eq("id", jobId)
        .in("status", ["queued", "processing"]);
      await restoreProjectAfterStop(jobId);
      return;
    }

    // Warn at 80% of ceiling
    const elapsed = Date.now() - jobStarted;
    if (elapsed > JOB_CEILING_MS * 0.8) {
      log("JOB_NEAR_CEILING", { jobId, elapsedMs: elapsed, ceilingMs: JOB_CEILING_MS });
    }

    await heartbeatProduceJob(jobId, WORKER_ID);
    log("JOB_TICK", { jobId, round, elapsedMs: elapsed });

    // Keep lock fresh during long ticks so the reaper never kills a live job
    const hbTimer = setInterval(() => {
      void heartbeatProduceJob(jobId, WORKER_ID).catch(() => undefined);
    }, 60_000);
    try {
      await tickProduceJob(jobId, { maxWorkMs: TICK_MS });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log("JOB_TICK_ERROR", { jobId, round, error: message });
    } finally {
      clearInterval(hbTimer);
    }

    const { data: job } = await supabase
      .from("jobs")
      .select("id, status, stage, error")
      .eq("id", jobId)
      .maybeSingle();

    if (!job) {
      log("JOB_MISSING", { jobId });
      return;
    }

    if (job.status === "complete") {
      log("JOB_COMPLETE", { jobId, stage: job.stage, elapsedMs: Date.now() - jobStarted });
      return;
    }
    if (job.status === "failed") {
      log("JOB_FAILED", { jobId, stage: job.stage, error: job.error });
      return;
    }

    log("CHECKPOINT", { jobId, stage: job.stage, status: job.status });
    await sleep(500);
  }

  log("JOB_MAX_ROUNDS", { jobId, maxRounds });
  await supabase
    .from("jobs")
    .update({
      status: "failed",
      stage: "failed",
      progress: 100,
      error: `Produce stopped after ${maxRounds} worker rounds without finishing. Tap Produce again — your recordings are safe.`,
      completed_at: new Date().toISOString(),
    })
    .eq("id", jobId)
    .in("status", ["queued", "processing"]);
  await restoreProjectAfterStop(jobId);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function loop() {
  if (!getSupabaseUrl() || !getSupabaseServiceRoleKey()) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for the produce worker");
  }
  log("WORKER_STARTED", {
    pollMs: POLL_MS,
    tickMs: TICK_MS,
    jobCeilingMs: JOB_CEILING_MS,
    fullQuality: process.env.PRODUCE_FULL_QUALITY,
  });

  for (;;) {
    try {
      const reaped = await reapAbandonedProduceJobs(WORKER_ID).catch(() => 0);
      if (reaped > 0) log("REAPED_ABANDONED", { count: reaped });

      const claim = await claimNextProduceJobDetailed(WORKER_ID);
      log("CLAIM_QUERY_RESULT", {
        matchCount: claim.queuedMatchCount,
        staleProcessingCount: claim.staleProcessingCount,
        claimed: Boolean(claim.job),
        claimedJobId: claim.job?.id ?? null,
        queryError: claim.queryError,
      });
      if (claim.queryError) {
        log("CLAIM_QUERY_ERROR", { error: claim.queryError });
      }
      if (claim.job) {
        await processJob(claim.job.id);
      } else {
        await sleep(POLL_MS);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log("WORKER_LOOP_ERROR", { error: message });
      await sleep(Math.min(POLL_MS * 2, 10000));
    }
  }
}

/**
 * On shutdown (deploy / restart), hand the running job back to the queue instead of leaving it
 * "processing" until the stale lock expires (~25 min of a frozen progress bar for the artist).
 * ap_checkpoint stays in output_data, so the next worker resumes from the last checkpoint.
 */
let shuttingDown = false;
async function shutdown(signal: "SIGTERM" | "SIGINT") {
  if (shuttingDown) return;
  shuttingDown = true;
  log(signal === "SIGTERM" ? "WORKER_SIGTERM" : "WORKER_SIGINT", { currentJobId });
  const jobId = currentJobId;
  if (jobId) {
    try {
      const supabase = createServiceClient();
      const requeue = supabase
        .from("jobs")
        .update({ status: "queued", stage: "queued" })
        .eq("id", jobId)
        .eq("status", "processing")
        .then(() => undefined);
      await Promise.race([requeue, sleep(4000)]);
      log("JOB_REQUEUED_ON_SHUTDOWN", { jobId });
    } catch (err) {
      log("JOB_REQUEUE_ERROR", { jobId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

loop().catch((err) => {
  log("WORKER_FATAL", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
